'use strict';

/**
 * JUWEL Face — Apps connect (honest state machine).
 *
 * Rule: honest empty → real OAuth / MCP consent →
 * measured round-trip. No implied-connected fakes.
 *
 * States per app:
 *   not_connected — nothing claimed. Button: "Connect".
 *   connecting    — a real connect attempt is in flight (in-memory only, never
 *                   persisted — a stored "connecting" is stale and self-heals).
 *   connected     — ONLY when a verified grant record exists
 *                   (entry.grant.verified === true + grant.id + grant.scopes).
 *                   No code path writes "connected" without that evidence.
 *   unavailable   — honest outcome of an attempt when the sign-in path does not
 *                   exist yet. Persisted as lastAttempt evidence, never as a
 *                   claimed status.
 *
 * No OAuth routes are included with this release, so every attempt resolves
 * to `unavailable` and `connected` is unreachable.
 *
 * Public contract (window.JuwelAppsConnect) consumed by sheets.js.
 */
(function () {
  const STORAGE_KEY = 'juwel.face-apps.v1'; // shared with sheets.js (APPS_KEY)
  const ATTEMPT_TIMEOUT_MS = 4000;

  const STATES = Object.freeze({
    NOT_CONNECTED: 'not_connected',
    CONNECTING: 'connecting',
    CONNECTED: 'connected',
    UNAVAILABLE: 'unavailable',
  });

  /**
   * Known provider metadata — used as fallback when the caller does not supply
   * a provider object and for enumerate() labelling. Not a claim of wiring.
   */
  const CATALOG = Object.freeze({
    gmail: Object.freeze({ row: 'Mail', label: 'Gmail', scopes: ['gmail.readonly', 'gmail.compose', 'userinfo.email'] }),
    gcal: Object.freeze({ row: 'Calendar', label: 'Google Calendar', scopes: ['calendar.events', 'calendar.readonly'] }),
    github: Object.freeze({ row: 'IDE', label: 'GitHub', scopes: ['repo', 'read:user'] }),
  });
  const FRIENDLY_ACCESS = Object.freeze({
    gmail: 'read your mail, draft messages, see your email address',
    gcal: 'see and manage your events',
    github: 'see your repos and profile',
  });

  const REASON_TEXT = Object.freeze({
    oauth_not_wired: 'The sign-in path for this app has not been built on this server yet.',
    no_fetch: 'This browser cannot run the connection check.',
    network: 'The connection check could not reach the server for this page.',
    timeout: 'The connection check timed out before the server answered.',
    bad_response: 'The connection check returned an unreadable answer.',
    no_authorize_url: 'The sign-in endpoint answered without an authorization link.',
    verify_failed: 'A grant was returned but could not be verified, so nothing was connected.',
    oauth_denied: 'Authorization was declined or failed on the provider side.',
    pending_expired: 'A previous sign-in attempt did not complete. Nothing was connected.',
  });

  const live = new Map(); // appId -> { promise, controller, cancelled, timedOut, timer }

  // --- environment helpers (browser-first, headless-test tolerant) ----------

  const loc = () => (typeof location !== 'undefined' ? location : { search: '', href: '' });
  const doc = () => (typeof document !== 'undefined' ? document : null);
  const doFetch = () => {
    if (typeof window !== 'undefined' && typeof window.fetch === 'function') return window.fetch.bind(window);
    if (typeof fetch === 'function') return fetch;
    return null;
  };
  const store = {
    get(key) {
      try { return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null; } catch { return null; }
    },
    set(key, value) {
      try {
        if (typeof localStorage === 'undefined') return false;
        localStorage.setItem(key, value);
        return true;
      } catch { return false; }
    },
  };

  function track(name, props) {
    const payload = Object.assign({ claim: 'LOCAL', surface: 'face_apps_connect' }, props || {});
    try {
      if (typeof window !== 'undefined' && window.posthog && typeof window.posthog.capture === 'function') {
        window.posthog.capture(name, payload);
        return;
      }
      if (typeof window !== 'undefined' && window.juwelAnalytics && typeof window.juwelAnalytics.track === 'function') {
        window.juwelAnalytics.track(name, payload);
        return;
      }
      if (typeof console !== 'undefined') console.info('[juwel:analytics]', name, payload);
    } catch {
      /* analytics never block a connect path */
    }
  }

  // --- storage ---------------------------------------------------------------

  function loadMap() {
    try {
      const raw = store.get(STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  function saveMap(map) {
    return store.set(STORAGE_KEY, JSON.stringify(map));
  }

  /**
   * A real grant is the only thing that can back a `connected` claim.
   * Shape written by verifyGrant(): { id, scopes: [], verified: true, at }.
   */
  function hasVerifiedGrant(entry) {
    const g = entry && entry.grant;
    return !!(
      g &&
      g.verified === true &&
      typeof g.id === 'string' &&
      g.id.length > 0 &&
      Array.isArray(g.scopes)
    );
  }

  /**
   * Pure derivation of honest state from a stored entry.
   * Returns { state, stale?, reason?, since?, grant? } — `stale` marks stored
   * claims that must be repaired (fake connected, orphaned connecting).
   */
  function derive(entry) {
    if (!entry || typeof entry !== 'object') return { state: STATES.NOT_CONNECTED };
    if (entry.status === 'connected') {
      if (hasVerifiedGrant(entry)) {
        return {
          state: STATES.CONNECTED,
          grant: entry.grant,
          since: typeof entry.connectedAt === 'string' ? entry.connectedAt : entry.grant.at || null,
        };
      }
      // Fake connected (e.g. the retired LOCAL stub) — never honored.
      return { state: STATES.NOT_CONNECTED, stale: 'unverified_connected_claim' };
    }
    if (entry.status === 'connecting') {
      // `connecting` is in-memory only now; a stored one can never resume.
      return { state: STATES.NOT_CONNECTED, stale: 'orphaned_connecting_claim' };
    }
    if (entry.lastAttempt && entry.lastAttempt.result === 'unavailable') {
      return {
        state: STATES.UNAVAILABLE,
        reason: typeof entry.lastAttempt.reason === 'string' ? entry.lastAttempt.reason : 'oauth_not_wired',
        since: typeof entry.lastAttempt.at === 'string' ? entry.lastAttempt.at : null,
      };
    }
    return { state: STATES.NOT_CONNECTED };
  }

  /**
   * Rewrite a stored entry so it no longer carries a dishonest status claim.
   * Preserves lastAttempt history + any verified grant (there is none if we
   * got here, but the guard is cheap).
   */
  function repairEntry(appId, staleKind) {
    const map = loadMap();
    const entry = map[appId];
    if (!entry || typeof entry !== 'object') return false;
    const cleaned = {};
    if (entry.lastAttempt && typeof entry.lastAttempt === 'object') cleaned.lastAttempt = entry.lastAttempt;
    if (entry.pending && typeof entry.pending === 'object') cleaned.pending = entry.pending;
    if (hasVerifiedGrant(entry)) {
      cleaned.status = 'connected';
      cleaned.grant = entry.grant;
      if (typeof entry.connectedAt === 'string') cleaned.connectedAt = entry.connectedAt;
    } else {
      cleaned.status = 'not_connected';
    }
    cleaned.repaired = { from: staleKind, at: new Date().toISOString() };
    map[appId] = cleaned;
    const ok = saveMap(map);
    track('apps_connect_repaired', { app: appId, from: staleKind });
    return ok;
  }

  function getState(appId) {
    if (live.has(appId)) return { state: STATES.CONNECTING, since: new Date(live.get(appId).startedAt).toISOString() };
    const entry = loadMap()[appId];
    const result = derive(entry);
    if (result.stale) {
      repairEntry(appId, result.stale);
      return { state: result.state, staleCleared: result.stale };
    }
    return result;
  }

  function isConnected(appId) {
    return getState(appId).state === STATES.CONNECTED;
  }

  /**
   * sheets.js compatibility adapter — maps honest states onto the legacy
   * status vocabulary the row renderer understands.
   */
  function legacyStatus(appId) {
    const s = getState(appId);
    const status =
      s.state === STATES.CONNECTED ? 'connected'
      : s.state === STATES.CONNECTING ? 'connecting'
      : s.state === STATES.UNAVAILABLE ? 'unavailable'
      : 'disconnected';
    return { status, connectedAt: s.since || null, reason: s.reason || null };
  }

  // --- attempts ---------------------------------------------------------------

  function recordAttempt(appId, attempt) {
    const map = loadMap();
    const prior = map[appId] && typeof map[appId] === 'object' ? map[appId] : {};
    const next = { status: 'not_connected' };
    if (prior.pending) next.pending = prior.pending;
    if (hasVerifiedGrant(prior)) {
      // Defense in depth: an attempt must never erase a real grant.
      next.status = 'connected';
      next.grant = prior.grant;
      if (typeof prior.connectedAt === 'string') next.connectedAt = prior.connectedAt;
    }
    next.lastAttempt = Object.assign({ at: new Date().toISOString() }, attempt);
    map[appId] = next;
    saveMap(map);
  }

  /**
   * Probe the OAuth start endpoint. Same-origin, GET, short timeout.
   * Returns { authorizeUrl?, state? } on a real path, or { reason } honestly.
   */
  async function probeStart(appId, attempt) {
    const fetchImpl = doFetch();
    if (!fetchImpl) return { reason: 'no_fetch' };
    try {
      const res = await fetchImpl('/api/apps/' + encodeURIComponent(appId) + '/oauth/start', {
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
        signal: attempt.controller.signal,
      });
      if (res.status === 404 || res.status === 405 || res.status === 501) return { reason: 'oauth_not_wired' };
      if (!res.ok) return { reason: 'http_' + res.status };
      let data;
      try { data = await res.json(); } catch { return { reason: 'bad_response' }; }
      if (data && typeof data.authorize_url === 'string') {
        try {
          if (new URL(data.authorize_url).protocol === 'https:') {
            return { authorizeUrl: data.authorize_url, oauthState: typeof data.state === 'string' ? data.state : null };
          }
        } catch { /* fall through */ }
        return { reason: 'bad_response' };
      }
      return { reason: 'no_authorize_url' };
    } catch (error) {
      if (attempt.cancelled) return { cancelled: true };
      if (attempt.timedOut || (error && error.name === 'AbortError')) return { reason: 'timeout' };
      return { reason: 'network' };
    }
  }

  /**
   * Begin a connect attempt. `connecting` lives only in `live` (memory) —
   * storage only ever receives terminal, honest outcomes.
   * Resolves: { state, reason?, cancelled?, redirect? }.
   */
  function beginConnect(provider, opts) {
    const appId = typeof provider === 'string' ? provider : provider && provider.id;
    if (!appId) return Promise.resolve({ state: STATES.UNAVAILABLE, reason: 'bad_response' });
    if (live.has(appId)) return live.get(appId).promise;
    const current = getState(appId);
    if (current.state === STATES.CONNECTED) {
      return Promise.resolve({ state: STATES.CONNECTED, grant: current.grant, already: true });
    }

    const attempt = { controller: new AbortController(), cancelled: false, timedOut: false, startedAt: Date.now() };
    attempt.timer = setTimeout(() => {
      attempt.timedOut = true;
      attempt.controller.abort();
    }, ATTEMPT_TIMEOUT_MS);

    const promise = (async () => {
      track('apps_connect_attempt', { app: appId });
      try {
        const probe = await probeStart(appId, attempt);
        if (probe.cancelled) return { state: STATES.NOT_CONNECTED, cancelled: true };
        if (probe.authorizeUrl) {
          // Real path (unreachable today — no endpoint answers with a URL):
          // persist a pending marker (NOT a claim) and navigate to consent.
          const map = loadMap();
          const prior = map[appId] && typeof map[appId] === 'object' ? map[appId] : {};
          map[appId] = Object.assign({}, prior, {
            status: 'not_connected',
            pending: { at: new Date().toISOString(), oauthState: probe.oauthState },
          });
          saveMap(map);
          track('apps_connect_redirect', { app: appId });
          const navigate = !opts || opts.navigate !== false;
          if (navigate && typeof window !== 'undefined' && window.location) {
            window.location.assign(probe.authorizeUrl);
          }
          return { state: STATES.CONNECTING, redirect: true };
        }
        const reason = probe.reason || 'oauth_not_wired';
        recordAttempt(appId, { result: 'unavailable', reason });
        track('apps_connect_unavailable', { app: appId, reason });
        return { state: STATES.UNAVAILABLE, reason };
      } finally {
        clearTimeout(attempt.timer);
        live.delete(appId);
      }
    })();

    attempt.promise = promise;
    live.set(appId, attempt);
    return promise;
  }

  function cancelConnect(appId) {
    const attempt = live.get(appId);
    if (!attempt) return false;
    attempt.cancelled = true;
    attempt.controller.abort();
    return true;
  }

  /**
   * Verify a returned grant with the server. Only a verified grant may write
   * `connected`. Today the endpoint 404s -> returns null -> caller records
   * `unavailable`. Unreachable in practice until OAuth ships.
   */
  async function verifyGrant(appId) {
    const fetchImpl = doFetch();
    if (!fetchImpl) return null;
    try {
      const res = await fetchImpl('/api/apps/' + encodeURIComponent(appId) + '/grant', {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
      });
      if (!res.ok) return null;
      const data = await res.json();
      const g = data && data.grant;
      if (g && g.verified === true && typeof g.id === 'string' && Array.isArray(g.scopes)) {
        const map = loadMap();
        map[appId] = {
          status: 'connected',
          connectedAt: typeof g.at === 'string' ? g.at : new Date().toISOString(),
          grant: { id: g.id, scopes: g.scopes.slice(0, 40), verified: true, at: typeof g.at === 'string' ? g.at : new Date().toISOString() },
        };
        saveMap(map);
        track('apps_connected', { app: appId });
        return map[appId].grant;
      }
      return null;
    } catch {
      return null;
    }
  }

  function disconnect(appId) {
    const attempt = live.get(appId);
    if (attempt) { attempt.cancelled = true; attempt.controller.abort(); }
    const map = loadMap();
    const wasConnected = !!(map[appId] && map[appId].status === 'connected' && hasVerifiedGrant(map[appId]));
    delete map[appId];
    saveMap(map);
    // Best-effort server revoke for the future; failure is fine — the local
    // claim is gone either way and the grant record is server-side.
    const fetchImpl = doFetch();
    if (fetchImpl && wasConnected) {
      try {
        fetchImpl('/api/apps/' + encodeURIComponent(appId) + '/revoke', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
      } catch { /* revoke is best-effort */ }
    }
    if (wasConnected) track('apps_disconnected', { app: appId });
    return { disconnected: wasConnected };
  }

  /**
   * Handle an OAuth return landing (future contract):
   *   ?app_connect=<id>&grant=<grantId>&state=<oauthState>
   *   ?app_connect=<id>&error=<reason>
   * Verifies with the server before claiming anything, then strips the params.
   * No endpoint exists today, so this can only ever resolve `unavailable`.
   */
  async function handleReturn() {
    let params;
    try { params = new URLSearchParams(loc().search); } catch { return null; }
    const appId = params.get('app_connect');
    if (!appId) return null;
    const errorParam = params.get('error');
    const grantId = params.get('grant');
    const clean = () => {
      try {
        if (typeof history !== 'undefined' && history.replaceState) {
          const url = new URL(loc().href);
          ['app_connect', 'grant', 'state', 'error'].forEach((k) => url.searchParams.delete(k));
          history.replaceState(null, '', url.pathname + (url.search || '') + (url.hash || ''));
        }
      } catch { /* cosmetic only */ }
    };
    if (errorParam) {
      recordAttempt(appId, { result: 'unavailable', reason: 'oauth_denied' });
      clean();
      return { state: STATES.UNAVAILABLE, reason: 'oauth_denied' };
    }
    if (!grantId) { clean(); return null; }
    const grant = await verifyGrant(appId);
    clean();
    if (grant) return { state: STATES.CONNECTED, grant };
    recordAttempt(appId, { result: 'unavailable', reason: 'verify_failed' });
    return { state: STATES.UNAVAILABLE, reason: 'verify_failed' };
  }

  // --- enumeration -------------------------------------------------------------

  function safeQSA(root, sel) {
    try { return Array.prototype.slice.call(root.querySelectorAll(sel)); } catch { return []; }
  }

  /**
   * Enumerate every connect row/button rendered in the Apps sheet.
   * Rows carry data-app; the expanded flow carries data-provider.
   * Returns an inventory with stored-vs-derived honesty per row.
   */
  function enumerate(root) {
    const base = root || doc();
    const map = loadMap();
    const rows = [];
    if (!base) return { rows, providers: Object.keys(CATALOG), staleClaims: [] };
    for (const row of safeQSA(base, '.sheet-row[data-app]')) {
      const appId = row.dataset && row.dataset.app;
      if (!appId) continue;
      const pill = safeQSA(row, '.status-pill')[0] || null;
      const stored = map[appId] && typeof map[appId] === 'object' ? map[appId] : null;
      const derived = derive(stored);
      rows.push({
        app: appId,
        kind: 'row',
        pill: pill ? (pill.dataset && pill.dataset.status) || pill.textContent : null,
        buttons: safeQSA(row, 'button, a').map((b) => (b.textContent || '').trim()).filter(Boolean),
        storedStatus: stored && typeof stored.status === 'string' ? stored.status : null,
        storedHasGrant: hasVerifiedGrant(stored),
        derived: live.has(appId) ? STATES.CONNECTING : derived.state,
        mismatch: !!(stored && stored.status === 'connected' && derived.state !== STATES.CONNECTED),
      });
    }
    for (const panel of safeQSA(base, '.connect-flow[data-provider]')) {
      const appId = panel.dataset && panel.dataset.provider;
      rows.push({
        app: appId || null,
        kind: 'flow',
        buttons: safeQSA(panel, 'button, a').map((b) => (b.textContent || '').trim()).filter(Boolean),
      });
    }
    const staleClaims = rows.filter((r) => r.mismatch).map((r) => r.app);
    const known = new Set(Object.keys(CATALOG));
    rows.forEach((r) => r.app && known.add(r.app));
    Object.keys(map).forEach((id) => known.add(id));
    return { rows, providers: Array.from(known), staleClaims };
  }

  // --- rendering ----------------------------------------------------------------

  function h(tag, text, cls) {
    const node = doc().createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }

  function helpers(ctx) {
    const c = ctx || {};
    return {
      el: c.el || h,
      note: c.note || ((text) => h('p', text, 'sheet-note')),
      button: c.button || ((label, handler, secondary) => {
        const b = h('button', label, 'sheet-button' + (secondary ? ' secondary' : ''));
        b.type = 'button';
        b.addEventListener('click', handler);
        return b;
      }),
      announce: c.announce || (() => {}),
      rerender: c.rerender || (() => {}),
      collapse: c.collapse || c.rerender || (() => {}),
    };
  }

  function providerOf(provider) {
    if (typeof provider === 'string') {
      const known = CATALOG[provider];
      return { id: provider, row: (known && known.row) || 'App', label: (known && known.label) || provider, scopes: (known && known.scopes) || [] };
    }
    const known = provider && CATALOG[provider.id];
    return {
      id: provider && provider.id,
      row: (provider && provider.row) || (known && known.row) || 'App',
      label: (provider && provider.label) || (known && known.label) || (provider && provider.id) || 'app',
      scopes: (provider && provider.scopes) || (known && known.scopes) || [],
    };
  }

  function reasonText(reason) {
    if (!reason) return REASON_TEXT.oauth_not_wired;
    if (REASON_TEXT[reason]) return REASON_TEXT[reason];
    if (/^http_\d+$/.test(reason)) return 'The sign-in endpoint answered with an error (status ' + reason.slice(5) + ').';
    return 'The connection path is not available.';
  }

  function runAttempt(provider, H) {
    H.announce('Checking the connection path for ' + provider.label + '…');
    H.rerender();
    Promise.resolve(beginConnect(provider.id)).then((result) => {
      if (result.state === STATES.CONNECTED) {
        H.announce(provider.label + ' connected.');
      } else if (result.cancelled) {
        H.announce('Connection check cancelled. ' + provider.label + ' was not connected.');
      } else if (result.redirect) {
        H.announce('Opening ' + provider.label + ' sign-in…');
      } else {
        H.announce('Connection isn’t available yet for ' + provider.label + '. Nothing was connected.');
      }
      H.rerender();
    });
  }

  /**
   * Build the connect-flow panel for an expanded app row — honest per state.
   * sheets.js delegates here via the patch spec; ctx carries its DOM helpers.
   */
  function flowPanel(providerArg, ctx) {
    const provider = providerOf(providerArg);
    const H = helpers(ctx);
    const s = getState(provider.id);
    const panel = H.el('div', undefined, 'connect-flow');
    panel.dataset.provider = provider.id;
    panel.dataset.connectState = s.state;

    if (s.state === STATES.CONNECTED) {
      panel.append(H.el('span', 'CONNECTED', 'connect-badge'));
      panel.append(H.el('h4', provider.label + ' is connected'));
      const grant = s.grant || {};
      panel.append(H.el('p', 'Verified' + (s.since ? ' · ' + s.since : '') + '. Access: ' + (grant.scopes || []).join(', '), 'connect-state'));
      const acts = H.el('div', undefined, 'connect-actions');
      acts.append(
        H.button('Disconnect ' + provider.label, () => {
          disconnect(provider.id);
          H.announce(provider.label + ' disconnected.');
          H.rerender();
        }, true)
      );
      panel.append(acts);
      return panel;
    }

    panel.append(H.el('span', 'Not available yet', 'connect-badge'));
    panel.append(H.el('h4', 'Connect ' + provider.label));

    if (s.state === STATES.CONNECTING) {
      const progress = H.el('p', 'Checking the connection path for ' + provider.label + '…', 'connect-progress');
      progress.setAttribute('role', 'status');
      panel.append(progress);
      const acts = H.el('div', undefined, 'connect-actions');
      acts.append(
        H.button('Cancel', () => {
          cancelConnect(provider.id);
          H.rerender();
        }, true)
      );
      panel.append(acts);
      return panel;
    }

    if (s.state === STATES.UNAVAILABLE) {
      const result = H.el('div', undefined, 'connect-result');
      result.dataset.result = 'unavailable';
      result.append(H.el('strong', 'Connection isn’t available yet.'));
      result.append(H.el('p', reasonText(s.reason)));
      result.append(H.el('p', 'Nothing was connected. ' + provider.label + ' is still separate from this chat.'));
      panel.append(result);
      const acts = H.el('div', undefined, 'connect-actions');
      acts.append(
        H.button('Try again', () => runAttempt(provider, H)),
        H.button('Close', () => H.collapse(), true)
      );
      panel.append(acts);
      return panel;
    }

    // not_connected — honest empty with the real path spelled out.
    panel.append(
      H.note(
        provider.label + ' sign-in isn’t wired yet. Checking reports what this server supports.'
      )
    );
    const steps = doc() ? doc().createElement('ol') : H.el('ol');
    for (const text of [
      'You review the scopes ' + provider.label + ' would request',
      'You authorize on ' + provider.label + '’s own sign-in page',
      'The grant is verified before anything reads or writes',
    ]) {
      const li = doc() ? doc().createElement('li') : H.el('li');
      li.textContent = text;
      steps.append(li);
    }
    panel.append(steps);
    if (FRIENDLY_ACCESS[provider.id] || provider.scopes.length) {
      panel.append(H.el('p', 'It can: ' + (FRIENDLY_ACCESS[provider.id] || 'see your account basics'), 'connect-state'));
    }
    const acts = H.el('div', undefined, 'connect-actions');
    acts.append(
      H.button('Check connection', () => runAttempt(provider, H)),
      H.button('Close', () => H.collapse(), true)
    );
    panel.append(acts);
    return panel;
  }

  /**
   * Row-level action button per honest state — for callers that delegate the
   * whole action decision (the patch keeps sheets.js' own buttons; this is
   * provided for future owners and headless checks).
   */
  function actionButton(providerArg, ctx) {
    const provider = providerOf(providerArg);
    const H = helpers(ctx);
    const s = getState(provider.id);
    if (s.state === STATES.CONNECTED) {
      return H.button('Disconnect', () => {
        disconnect(provider.id);
        H.announce(provider.label + ' disconnected.');
        H.rerender();
      }, true);
    }
    if (s.state === STATES.CONNECTING) {
      const b = H.button('Checking…', () => {}, true);
      b.disabled = true;
      return b;
    }
    return H.button(s.state === STATES.UNAVAILABLE ? 'Review' : 'Connect', () => runAttempt(provider, H));
  }

  /**
   * Full row description — pill + copy + action label per state.
   */
  function describe(appId) {
    const s = getState(appId);
    const pill = { text: s.state.replace('_', ' '), status: s.state };
    const actionLabel =
      s.state === STATES.CONNECTED ? 'Disconnect'
      : s.state === STATES.CONNECTING ? 'Checking…'
      : s.state === STATES.UNAVAILABLE ? 'Review'
      : 'Connect';
    return { state: s.state, pill, actionLabel, reason: s.reason || null, since: s.since || null, grant: s.grant || null };
  }

  // --- public API -----------------------------------------------------------------

  const api = {
    STATES,
    CATALOG,
    storageKey: STORAGE_KEY,
    getState,
    isConnected,
    legacyStatus,
    describe,
    beginConnect,
    cancelConnect,
    disconnect,
    verifyGrant,
    handleReturn,
    enumerate,
    flowPanel,
    actionButton,
    repairAll() {
      const map = loadMap();
      const repaired = [];
      for (const id of Object.keys(map)) {
        if (derive(map[id]).stale) { repairEntry(id, derive(map[id]).stale); repaired.push(id); }
      }
      return repaired;
    },
    reasonText,
    _derive: derive, // exposed for headless tests
    _hasVerifiedGrant: hasVerifiedGrant,
  };

  if (typeof window !== 'undefined') window.JuwelAppsConnect = api;
  if (typeof globalThis !== 'undefined' && typeof window === 'undefined') globalThis.JuwelAppsConnect = api;

  // Repair dishonest leftovers at load and handle a (future) OAuth return.
  try { api.repairAll(); } catch { /* never block boot */ }
  try {
    const settled = handleReturn();
    if (settled && typeof settled.then === 'function') settled.catch(() => {});
  } catch { /* never block boot */ }
})();
