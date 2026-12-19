'use strict';

/**
 * Chief of Life sheets — Log in · Upgrade · Settings · People · Skills · Memory · Apps.
 * Local browser preferences. Apps sheet shows honest not-connected empties.
 */
(function () {
  const STORAGE_KEY = 'juwel.face-sheets.v1';
  const SKILLS = Object.freeze([
    Object.freeze({
      id: 'writing',
      name: 'Clear writing',
      description: 'Helps write clear, direct drafts.',
      prompt: 'Help me write clearly. Preserve my meaning, ask about missing context, and give me a draft to review.',
    }),
    Object.freeze({
      id: 'planning',
      name: 'Thoughtful planning',
      description: 'Helps plan practical next steps.',
      prompt: 'Help me make a practical plan. Separate known facts, assumptions, dependencies, and decisions I need to make.',
    }),
    Object.freeze({
      id: 'review',
      name: 'Careful review',
      description: 'Helps check assumptions.',
      prompt: 'Review this critically: unsupported claims, missing evidence, concrete improvements. Flag what is not checked.',
    }),
  ]);

  const $ = (sel) => document.querySelector(sel);
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };

  function initial() {
    return {
      version: 1,
      settings: { memoryEnabled: false },
      people: [],
      memory: [],
      skills: SKILLS.map(({ id }) => ({ id, installed: false, enabled: false })),
    };
  }

  function safeText(value, label, max) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
      throw new Error(`${label} must contain 1–${max} characters.`);
    }
    const text = value.trim();
    if (/(?:-----BEGIN .*PRIVATE KEY-----|\b(?:sk|ghp|gho|xox[baprs])[-_][A-Za-z0-9_-]{16,}|\b(?:password|api[_ -]?key|access[_ -]?token|client[_ -]?secret)\s*[:=]\s*\S+)/i.test(text)) {
      throw new Error('Do not store passwords, tokens, or private keys here.');
    }
    return text;
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return initial();
      const saved = JSON.parse(raw);
      if (!saved || saved.version !== 1) return initial();
      const base = initial();
      if (saved.settings && typeof saved.settings.memoryEnabled === 'boolean') {
        base.settings.memoryEnabled = saved.settings.memoryEnabled;
      }
      if (Array.isArray(saved.people)) {
        base.people = saved.people
          .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
          .slice(0, 100)
          .map((p) => ({
            id: p.id,
            name: String(p.name).slice(0, 120),
            role: typeof p.role === 'string' ? p.role.slice(0, 120) : '',
            createdAt: typeof p.createdAt === 'string' ? p.createdAt : new Date().toISOString(),
          }));
      }
      if (Array.isArray(saved.memory)) {
        base.memory = saved.memory
          .filter((m) => m && typeof m.id === 'string' && typeof m.text === 'string')
          .slice(0, 100)
          .map((m) => ({
            id: m.id,
            text: String(m.text).slice(0, 1000),
            createdAt: typeof m.createdAt === 'string' ? m.createdAt : new Date().toISOString(),
          }));
      }
      if (Array.isArray(saved.skills)) {
        for (const skill of base.skills) {
          const match = saved.skills.find((s) => s && s.id === skill.id);
          if (match) {
            skill.installed = !!match.installed;
            skill.enabled = !!match.enabled && skill.installed;
          }
        }
      }
      return base;
    } catch {
      storageDegraded = true;
      return initial();
    }
  }

  function saveState(state) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      return true;
    } catch {
      return false;
    }
  }

  function newId(prefix) {
    return `${prefix}_${crypto.randomUUID()}`;
  }

  let storageDegraded = false;
  let state = loadState();
  let selected = null;
  let opener = null;
  let mutating = false;
  const sheet = $('#assistant-sheet');
  const body = $('#sheet-body');
  const heading = $('#sheet-heading');
  const status = $('#sheet-status');
  const titles = {
    upgrade: 'Upgrade',
    settings: 'Settings',
    people: 'People',
    skills: 'Skills',
    memory: 'Memory',
    apps: 'Apps',
  };

  function announce(text) {
    status.textContent = text || '';
  }

  function note(text) {
    return el('p', text, 'sheet-note');
  }

  function button(label, handler, secondary) {
    const b = el('button', label, 'sheet-button' + (secondary ? ' secondary' : ''));
    b.type = 'button';
    b.addEventListener('click', handler);
    return b;
  }

  function row(title, description, actions) {
    const r = el('div', undefined, 'sheet-row');
    const copy = el('div', undefined, 'row-copy');
    copy.append(el('strong', title));
    if (description) copy.append(el('p', description));
    const acts = el('div', undefined, 'row-actions');
    for (const action of actions || []) acts.append(action);
    r.append(copy, acts);
    return r;
  }

  function field(label, name, opts) {
    const options = opts || {};
    const wrap = el('label', label);
    const input = el(options.multiline ? 'textarea' : 'input');
    input.name = name;
    input.id = 'face-' + name;
    if (!options.multiline) input.type = options.type || 'text';
    if (options.required !== false) input.required = true;
    input.maxLength = options.maxLength || 160;
    if (options.placeholder) input.placeholder = options.placeholder;
    if (options.multiline) input.rows = 2;
    wrap.append(input);
    return { label: wrap, input };
  }

  function empty(title, description) {
    const d = el('div', undefined, 'empty-state');
    d.append(el('h3', title), el('p', description));
    return d;
  }

  function compose(text) {
    closeSheet();
    const input = $('#message');
    input.value = (input.value.trim() ? input.value + '\n\n' : '') + text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
  }

  function mutate(fn, message) {
    if (mutating) return false;
    mutating = true;
    const active = selected;
    try {
      fn();
      if (!saveState(state)) {
        render();
        announce('Could not save in this browser. Changes may not persist.');
        return false;
      }
      render();
      if (selected === active && sheet && !sheet.hidden) {
        announce(message);
        heading.focus({ preventScroll: true });
      }
      return true;
    } catch (error) {
      render();
      announce(error.message || 'Could not save this change.');
      return false;
    } finally {
      mutating = false;
    }
  }

  function openSheet(key, from) {
    if (!titles[key] || !sheet) return;
    if (sheet.hidden) opener = from || document.activeElement;
    selected = key;
    sheet.classList.remove('sheet-closing');
    sheet.hidden = false;
    document.body.classList.add('sheet-open');
    render();
    body.scrollTop = 0;
    if (storageDegraded) {
      storageDegraded = false;
      announce('Saved preferences couldn’t be read; starting fresh in this browser.');
    }
    heading.focus({ preventScroll: true });
    document.querySelectorAll('[data-sheet]').forEach((b) => {
      b.setAttribute('aria-expanded', String(b.dataset.sheet === key));
    });
  }

  function closeSheet() {
    if (!sheet || sheet.hidden) return;
    selected = null;
    document.body.classList.remove('sheet-open');
    document.querySelectorAll('[data-sheet]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
    status.textContent = '';
    const target = opener && opener.isConnected ? opener : $('#message');
    if (target) target.focus({ preventScroll: true });
    // Play the exit transition, then hide — reduced motion hides instantly.
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) { sheet.hidden = true; return; }
    sheet.classList.add('sheet-closing');
    setTimeout(() => {
      sheet.classList.remove('sheet-closing');
      if (selected === null) sheet.hidden = true;
    }, 180);
  }

  function settingsView() {
    const account = window.JuwelAccount;
    if (account && account.name) {
      body.append(
        el('h3', 'Account'),
        row(`Signed in as ${account.name}`, account.plan === 'pro' ? 'Pro plan.' : 'Free plan.', [
          // GET /api/auth?action=logout clears juwel_session and 302s to / —
          // plain navigation keeps this sheet network-free.
          button('Log out', () => {
            window.location.assign('/api/auth?action=logout');
          }, true),
        ])
      );
    }
    body.append(
      note('A few controls for this conversation. Preferences stay in this browser.'),
      el('h3', 'Sheets'),
      row('People', 'Names and context you keep for the conversation.', [
        button('Open', () => openSheet('people'), true),
      ]),
      row('Skills', 'Helpers for drafting and planning.', [
        button('Open', () => openSheet('skills'), true),
      ]),
      row('Memory', (window.JuwelAccount && window.JuwelAccount.name)
        ? 'While episodic memory is on, messages are recorded automatically. Delete all wipes notes on all surfaces.'
        : 'Sign in to keep episodic memory on your account. Guests are not remembered on the server.', [
        button('Open', () => openSheet('memory'), true),
      ]),
      row('Apps', 'Gmail, Calendar, and GitHub connections.', [
        button('Open', () => openSheet('apps'), true),
      ]),
      el('h3', 'About'),
      row(
        'This device only',
        'This is Chief of Life chat on this device. No accounts are connected here, and JUWEL cannot take external actions for you from this page.',
        [
          button('Details', () => {
            const dialog = $('#about-dialog');
            if (dialog && typeof dialog.showModal === 'function') dialog.showModal();
          }, true),
        ]
      )
    );
    body.append(el('h3', 'Memory'));
    if (window.JuwelAccount && window.JuwelAccount.name) {
      body.append(note('While episodic memory is on, Juwel records your messages automatically. Cloudflare Workers AI processes that text into embeddings. Delete all wipes notes on all surfaces.'));
      const label = el('label', undefined, 'check-row');
      const input = el('input');
      input.type = 'checkbox';
      input.checked = false;
      input.disabled = true;
      label.append(input, el('span', 'Remember facts from my chats'));
      body.append(label, button('View memory', () => openSheet('memory'), true));
      const stamp = selected;
      let pending = false;
      memoryApi('GET').then((r) => {
        if (pending || selected !== stamp || selected !== 'settings') return;
        if (!r.ok || !r.data) {
          input.disabled = true;
          announce('Episodic memory is off right now.');
          return;
        }
        input.checked = r.data.memory_on === true;
        input.disabled = r.data.notice_in_force !== true || r.data.accepted !== true;
        if (r.data.notice_in_force !== true) {
          body.append(note('Episodic memory stays off until the privacy notice is in force.'));
        } else if (r.data.accepted !== true) {
          body.append(note('Accept the privacy notice to turn episodic memory on.'));
        }
      });
      input.addEventListener('change', () => {
        if (selected !== stamp) return;
        const want = input.checked;
        pending = true;
        memoryApi('POST', { memory_on: want }).then((res) => {
          pending = false;
          if (selected !== stamp || selected !== 'settings') return;
          if (!res.ok || !res.data) {
            input.checked = !want;
            announce('Memory setting did not change. Try again.');
            return;
          }
          input.checked = res.data.memory_on === true;
          announce(res.data.memory_on ? 'Memory on.' : 'Memory off. Nothing new will be saved or recalled.');
        });
      });
    } else {
      body.append(
        note('Sign in to let Juwel remember facts from your chats. Guests are not remembered.'),
        button('View memory', () => openSheet('memory'), true)
      );
    }
  }

  function faceAuth() {
    const account = window.JuwelAccount;
    const csrf = window.JuwelFaceCsrf;
    return {
      signedIn: !!(account && account.name && typeof csrf === 'string' && csrf),
      csrf: typeof csrf === 'string' ? csrf : '',
    };
  }

  function memoryApi(method, payload) {
    const auth = faceAuth();
    if (!auth.signedIn) return Promise.resolve({ ok: false, status: 401, data: null });
    const opts = {
      method,
      credentials: 'same-origin',
      headers: { Accept: 'application/json', 'X-CSRF-Token': auth.csrf },
    };
    if (payload !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(payload);
    }
    return fetch('/api/face-memory', opts).then(async (res) => {
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      return { ok: res.ok, status: res.status, data };
    }).catch(() => ({ ok: false, status: 0, data: null }));
  }

  function peopleView() {
    body.append(
      note('Keep the people you work with close to the conversation. These are local notes; adding someone does not invite or contact them.')
    );
    if (!state.people.length) {
      body.append(empty('Who are you working with?', 'Add a name and a little context. No address book is connected.'));
    }
    state.people.forEach((person) => {
      const snapshot = { name: person.name, role: person.role };
      body.append(
        row(person.name, person.role || 'Saved on this browser', [
          button(
            'Use in chat',
            () => compose('Context: I’m working with ' + person.name + (person.role ? ' (' + person.role + ')' : '') + '.'),
            true
          ),
          button(
            'Remove',
            () => {
              if (
                mutate(() => {
                  state.people = state.people.filter((p) => p.id !== person.id);
                }, 'Removed from this browser.')
              ) {
                const undo = button(
                  'Undo removal',
                  () => {
                    mutate(() => {
                      state.people.push({
                        id: newId('person'),
                        name: snapshot.name,
                        role: snapshot.role || '',
                        createdAt: new Date().toISOString(),
                      });
                    }, 'Person restored.');
                  },
                  true
                );
                status.append(' ', undo);
              }
            },
            true
          ),
        ])
      );
    });
    const form = el('form', undefined, 'sheet-form');
    const name = field('Name', 'person-name', { maxLength: 80 });
    const role = field('Context (optional)', 'person-role', {
      required: false,
      maxLength: 120,
      placeholder: 'Designer, teammate, family',
    });
    form.append(name.label, role.label);
    const submit = button('Add person', () => {});
    submit.type = 'submit';
    form.append(submit);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      mutate(() => {
        if (state.people.length >= 100) throw new Error('People list is full.');
        state.people.push({
          id: newId('person'),
          name: safeText(name.input.value, 'Name', 80),
          role: role.input.value.trim() ? safeText(role.input.value, 'Role', 120) : '',
          createdAt: new Date().toISOString(),
        });
      }, 'Person saved locally. Nobody was contacted.');
    });
    body.append(form);
  }

  function skillsView() {
    body.append(
      note('Small prompts that shape a reply. Install one, turn it on, then choose “Use” to add it to your draft. Nothing runs on its own.')
    );
    for (const skill of SKILLS) {
      const saved = state.skills.find((s) => s.id === skill.id);
      const actions = [];
      if (!saved?.installed) {
        actions.push(
          button('Install', () => {
            mutate(() => {
              saved.installed = true;
            }, skill.name + ' installed.');
          })
        );
      } else {
        actions.push(
          button(
            saved.enabled ? 'Disable' : 'Enable',
            () => {
              mutate(() => {
                saved.enabled = !saved.enabled;
              }, saved.enabled ? 'Skill disabled.' : 'Skill enabled.');
            },
            true
          )
        );
        if (saved.enabled) {
          actions.push(button('Use', () => compose(skill.prompt)));
        }
      }
      body.append(row(skill.name, skill.description, actions));
    }
    body.append(note('These prompts shape a reply. They don’t connect a calendar, send messages, or run code.'));
  }

  function serverMemoryView() {
    body.append(note('Facts Juwel kept from your chats. Deleting one line has no undo. Delete all wipes notes on all surfaces.'));
    const list = el('div');
    body.append(list);
    const stamp = selected;
    function draw(data) {
      list.replaceChildren();
      if (!data || !Array.isArray(data.items) || !data.items.length) {
        list.append(empty('Nothing remembered yet', 'Facts from your chats show up here after Juwel keeps one.'));
        return;
      }
      data.items.forEach((item) => {
        const text = typeof item.text === 'string' && item.text ? item.text : 'Saved fact';
        list.append(row(text, 'Saved to your account. Deleting this line has no undo.', [
          button('Delete', () => {
            memoryApi('DELETE', { episode_id: item.episode_id }).then((res) => {
              if (selected !== stamp) return;
              if (!res.ok) {
                announce('That line is still there. Try again.');
                return;
              }
              announce('Memory deleted.');
              memoryApi('GET').then((again) => { if (selected === stamp && again.ok) draw(again.data); });
            });
          }, true),
        ]));
      });
    }
    memoryApi('GET').then((res) => {
      if (selected !== stamp) return;
      if (!res.ok || !res.data) {
        list.append(note('Episodic memory is off right now.'));
        return;
      }
      if (res.data.notice_in_force !== true) body.append(note('Episodic memory stays off until the privacy notice is in force.'));
      draw(res.data);
    });
    body.append(button('Delete all', () => {
      memoryApi('DELETE', { all: true }).then((res) => {
        if (selected !== stamp) return;
        if (!res.ok) {
          announce('Memories are still there. Try again.');
          return;
        }
        announce('All memories deleted.');
        memoryApi('GET').then((again) => { if (selected === stamp && again.ok) draw(again.data); });
      });
    }, true));
  }

  function memoryView() {
    if (window.JuwelAccount && window.JuwelAccount.name) {
      serverMemoryView();
      return;
    }
    body.append(note('Only what you ask to keep. Stored in this browser, with no account sync. Guests are not remembered on the server.'));
    body.append(
      row(
        state.settings.memoryEnabled ? 'Saving is on' : 'Saving is off',
        state.settings.memoryEnabled ? 'You choose each memory.' : 'Turn saving on to keep a note.',
        [
          button(
            state.settings.memoryEnabled ? 'Pause saving' : 'Enable saving',
            () => {
              mutate(() => {
                state.settings.memoryEnabled = !state.settings.memoryEnabled;
              }, state.settings.memoryEnabled ? 'New memories paused.' : 'Memory on.');
            },
            true
          ),
        ]
      )
    );
    if (!state.memory.length) {
      body.append(empty('Nothing remembered yet', 'Add a preference or useful context. Chat history is not automatically added.'));
    }
    state.memory.forEach((item) => {
      const snapshot = item.text;
      body.append(
        row(item.text, 'Saved locally', [
          button('Use in chat', () => compose('Please use this context: ' + item.text), true),
          button(
            'Forget',
            () => {
              if (
                mutate(() => {
                  state.memory = state.memory.filter((m) => m.id !== item.id);
                }, 'Memory removed.')
              ) {
                status.append(
                  ' ',
                  button(
                    'Undo forget',
                    () => {
                      mutate(() => {
                        state.memory.push({
                          id: newId('memory'),
                          text: snapshot,
                          createdAt: new Date().toISOString(),
                        });
                      }, 'Memory restored.');
                    },
                    true
                  )
                );
              }
            },
            true
          ),
        ])
      );
    });
    if (state.settings.memoryEnabled) {
      const form = el('form', undefined, 'sheet-form');
      const text = field('What should I remember?', 'memory-text', {
        multiline: true,
        maxLength: 1000,
        placeholder: 'I prefer concise answers.',
      });
      const submit = button('Remember this', () => {});
      submit.type = 'submit';
      form.append(text.label, submit);
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        mutate(() => {
          if (!state.settings.memoryEnabled) throw new Error('Turn on memory saving first.');
          if (state.memory.length >= 100) throw new Error('Memory is full.');
          state.memory.push({
            id: newId('memory'),
            text: safeText(text.input.value, 'Memory', 1000),
            createdAt: new Date().toISOString(),
          });
        }, 'Remembered on this browser; it hasn’t been sent anywhere.');
      });
      body.append(form);
    }
  }


  function trackCheckout(eventName, props) {
    const payload = Object.assign({ surface: 'face_upgrade_sheet' }, props || {});
    try {
      if (window.posthog && typeof window.posthog.capture === 'function') {
        window.posthog.capture(eventName, payload);
      }
      if (window.juwelAnalytics && typeof window.juwelAnalytics.track === 'function') {
        window.juwelAnalytics.track(eventName, payload);
      }
    } catch { /* analytics must never block checkout */ }
  }


  const APPS_KEY = 'juwel.face-apps.v1';
  /* One click: Upgrade → Checkout, Manage → Portal, return → Face. Never /pricing. */
  const FACE_RETURN = '/';
  const CHECKOUT_MONTHLY = '/api/checkout?plan=pro_monthly&return=%2F';
  const CHECKOUT_YEARLY = '/api/checkout?plan=pro_yearly&return=%2F';
  const PORTAL_ACTION = '/api/billing-portal?return=%2F';

  function checkoutForm(action, label, className) {
    const form = document.createElement('form');
    form.method = 'post';
    form.action = action;
    form.style.display = 'inline';
    form.style.margin = '0';
    const btn = document.createElement('button');
    btn.type = 'submit';
    btn.className = className || 'sheet-button';
    btn.textContent = label;
    form.appendChild(btn);
    return form;
  }

  const PROVIDERS = Object.freeze([
    Object.freeze({
      id: 'gmail',
      row: 'Mail',
      label: 'Gmail',
      description: 'Triage and draft with you.',
      scopes: ['gmail.readonly', 'gmail.compose', 'userinfo.email'],
    }),
    Object.freeze({
      id: 'gcal',
      row: 'Calendar',
      label: 'Google Calendar',
      description: 'Plan the week with you.',
      scopes: ['calendar.events', 'calendar.readonly'],
    }),
    Object.freeze({
      id: 'github',
      row: 'Code',
      label: 'GitHub',
      description: 'Keep your code beside the conversation.',
      scopes: ['repo', 'read:user'],
    }),
  ]);

  /* V5: friendly access lines — never raw OAuth scope strings in user-facing copy. */
  const PROVIDER_ACCESS = Object.freeze({
    gmail: 'read your mail, draft messages, see your email address',
    gcal: 'see and manage your events',
    github: 'see your repos and profile',
  });

  function trackEvent(event, props) {
    const payload = Object.assign({ claim: 'LOCAL' }, props || {});
    try {
      if (window.posthog && typeof window.posthog.capture === 'function') {
        window.posthog.capture(event, payload);
        return;
      }
      if (window.juwelAnalytics && typeof window.juwelAnalytics.track === 'function') {
        window.juwelAnalytics.track(event, payload);
        return;
      }
      console.info('[juwel:analytics]', event, payload);
    } catch {
      /* analytics must never block checkout */
    }
  }

  function loadApps() {
    try {
      const raw = localStorage.getItem(APPS_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function saveApps(map) {
    try {
      localStorage.setItem(APPS_KEY, JSON.stringify(map));
      return true;
    } catch {
      return false;
    }
  }

  function providerStatus(id) {
    if (window.JuwelAppsConnect && typeof window.JuwelAppsConnect.legacyStatus === 'function') {
      return window.JuwelAppsConnect.legacyStatus(id);
    }
    const entry = loadApps()[id];
    if (!entry || typeof entry !== 'object') return { status: 'disconnected' };
    // Law: a stored "connected" is honored only with a verified grant record.
    const status = entry.status === 'connected' && entry.grant && entry.grant.verified === true ? 'connected' : 'disconnected';
    return {
      status,
      connectedAt: typeof entry.connectedAt === 'string' ? entry.connectedAt : null,
    };
  }

  function formatWhen(iso) {
    try {
      return new Date(iso).toLocaleString();
    } catch {
      return iso;
    }
  }

  let expandedProvider = null;

  function connectFlowPanel(provider) {
    if (window.JuwelAppsConnect && typeof window.JuwelAppsConnect.flowPanel === 'function') {
      return window.JuwelAppsConnect.flowPanel(provider, {
        el, note, button, announce,
        rerender: render,
        collapse: () => { expandedProvider = null; render(); },
      });
    }
    // Honest fallback — the connect module is absent. Never fabricate a grant.
    const panel = el('div', undefined, 'connect-flow');
    panel.dataset.provider = provider.id;
    panel.append(el('h4', 'Connect ' + provider.label));
    panel.append(el('span', 'Not available yet', 'connect-badge'));
    panel.append(note('Connection isn’t available yet. ' + provider.label + ' sign-in is not set up on this server.'));
    panel.append(el('p', 'It can: ' + (PROVIDER_ACCESS[provider.id] || provider.scopes.join(', ')), 'connect-state'));
    panel.append(button('Close', () => { expandedProvider = null; render(); }, true));
    return panel;
  }

  function appsView() {
    body.append(
      note(
        'Connect apps when you want them beside the conversation. Nothing connects until sign-in works on this server; a check reports the result. Status stays on this device.'
      )
    );
    for (const provider of PROVIDERS) {
      const st = providerStatus(provider.id);
      const pill = el('span', st.status, 'status-pill');
      pill.dataset.status = st.status;
      const titleWrap = el('div', undefined, 'row-copy');
      const title = el('strong', provider.row + ' · ' + provider.label);
      title.append(pill);
      titleWrap.append(title);
      let desc =
        st.status === 'connected'
          ? 'Connected' + (st.connectedAt ? ' · ' + formatWhen(st.connectedAt) : '') + '.'
          : st.status === 'connecting'
            ? 'Checking the connection path…'
            : st.status === 'unavailable'
              ? 'Connection isn’t available yet. ' + provider.description
              : 'Not connected. ' + provider.description;
      titleWrap.append(el('p', desc));
      const actions = el('div', undefined, 'row-actions');
      if (st.status === 'connected') {
        actions.append(
          button(
            'Disconnect',
            () => {
              if (window.JuwelAppsConnect) window.JuwelAppsConnect.disconnect(provider.id);
              else { const map = loadApps(); delete map[provider.id]; saveApps(map); }
              expandedProvider = null;
              announce(provider.label + ' disconnected.');
              render();
            },
            true
          )
        );
      } else if (st.status === 'connecting') {
        actions.append(button('Checking…', () => {}, true));
      } else {
        actions.append(
          button(expandedProvider === provider.id ? 'Hide' : st.status === 'unavailable' ? 'Review' : 'Connect', () => {
            expandedProvider = expandedProvider === provider.id ? null : provider.id;
            render();
          })
        );
      }
      const r = el('div', undefined, 'sheet-row');
      r.dataset.app = provider.id;
      r.append(titleWrap, actions);
      body.append(r);
      if (expandedProvider === provider.id && st.status !== 'connected') {
        body.append(connectFlowPanel(provider));
      }
    }
    body.append(
      row('How JUWEL asks first', 'Before a message or call would leave this device, JUWEL asks you first. This is an example of that ask.', [
        button('See an example', () => {
          if (window.JuwelConsent && typeof window.JuwelConsent.demo === 'function') {
            window.JuwelConsent.demo();
          }
        }, true),
      ])
    );
    body.append(note('Nothing is connected yet. Until sign-in works on this server, a check reports “isn’t available yet”.'));
  }

  const SESSION_ID_RE = /^cs_(test|live)_[A-Za-z0-9_]{6,120}$/;
  let upgradePoll = 0;
  let lastUpgradeStatus = null;

  function returnDecision(checkout, status) {
    const decide = window.JuwelUpgradeReturn && window.JuwelUpgradeReturn.decide;
    if (typeof decide === 'function') {
      return decide({ checkout: checkout, status: status, account: window.JuwelAccount || null });
    }
    return { banner: 'idle', message: '', showResume: false, showStart: true, showPortal: false };
  }

  function applyOfferChrome(decision) {
    const homeStart = document.querySelector('#pro-upgrade form[action*="/api/checkout"]');
    const homePortal = document.getElementById('home-portal-form');
    const composerUpgrade = document.querySelector('.composer-upgrade-form');
    if (homeStart) {
      homeStart.hidden = !decision.showStart;
      homeStart.style.display = decision.showStart ? 'inline' : 'none';
    }
    if (homePortal) {
      homePortal.hidden = !decision.showPortal;
      homePortal.style.display = decision.showPortal ? 'inline' : 'none';
    }
    if (composerUpgrade) {
      composerUpgrade.hidden = !decision.showStart;
      composerUpgrade.style.display = decision.showStart ? 'inline' : 'none';
    }
  }

  function paintUpgrade(decision) {
    applyOfferChrome(decision);
    if (decision.message) {
      const banner = el('div', undefined, 'checkout-banner');
      banner.dataset.kind = decision.banner;
      banner.append(el('p', decision.message));
      if (decision.showResume) {
        const resume = el('div', undefined, 'row-actions');
        const resumeForm = checkoutForm(CHECKOUT_MONTHLY, 'Resume Pro Checkout', 'sheet-button');
        resumeForm.addEventListener('submit', () => {
          trackEvent('checkout_started', { plan: 'pro_monthly', price: 20, claim: 'LOCAL', href: CHECKOUT_MONTHLY, trial: 'none', surface: 'face_upgrade_sheet' });
          trackEvent('launch_pro_monthly', { plan: 'pro_monthly', price: 20, claim: 'LOCAL', href: CHECKOUT_MONTHLY });
        });
        resume.append(resumeForm);
        banner.append(resume);
      }
      body.append(banner);
    }
    body.append(
      note(decision.showPortal
        ? 'Manage billing in Customer Portal. You return here when done.'
        : 'One tap starts Stripe Checkout. Monthly Pro is $20/mo, or $200/yr. You return here when done.'),
      el('h3', 'Pro'),
      row(
        'Free vs Pro',
        'Free: limited replies this session. Pro: expanded use, $20/mo or $200/year.',
        []
      )
    );
    if (decision.showStart) {
      const proMonth = checkoutForm(CHECKOUT_MONTHLY, 'Start Pro · $20/mo', 'sheet-button');
      proMonth.addEventListener('submit', () => {
        trackEvent('checkout_started', { plan: 'pro_monthly', price: 20, claim: 'LOCAL', href: CHECKOUT_MONTHLY, trial: 'none' });
        trackEvent('launch_pro_monthly', { plan: 'pro_monthly', price: 20, claim: 'LOCAL', href: CHECKOUT_MONTHLY });
      });
      body.append(proMonth);
      const proYear = checkoutForm(CHECKOUT_YEARLY, 'Start Pro · $200 / year', 'sheet-button secondary');
      proYear.addEventListener('submit', () => {
        trackEvent('checkout_started', { plan: 'pro_yearly', price: 200, claim: 'LOCAL', href: CHECKOUT_YEARLY, trial: 'none' });
        trackEvent('launch_pro_yearly', { plan: 'pro_yearly', price: 200, claim: 'LOCAL', href: CHECKOUT_YEARLY });
      });
      body.append(proYear);
    }
    if (decision.showPortal) {
      body.append(checkoutForm(PORTAL_ACTION, 'Manage billing · Customer Portal', 'sheet-button secondary'));
    }
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function pollCheckout(sessionId) {
    let last = { paid: false, pending: true, state: 'pending' };
    for (let i = 0; i < 6; i++) {
      try {
        const r = await fetch('/api/checkout?session_id=' + encodeURIComponent(sessionId), {
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
        });
        const data = await r.json();
        if (data && typeof data === 'object') last = data;
        if (data && data.paid === true) return data;
        if (!(data && data.pending === true)) return data || last;
      } catch { /* keep the confirming state and try again */ }
      if (i < 5) await delay(1500);
    }
    return last;
  }

  function upgradeView() {
    const token = ++upgradePoll;
    const params = new URLSearchParams(location.search);
    const checkout = params.get('checkout');
    const sessionId = params.get('session_id') || '';
    const needsPoll = checkout === 'success' && SESSION_ID_RE.test(sessionId);
    const initial = needsPoll && !(window.JuwelAccount && window.JuwelAccount.plan === 'pro')
      ? { paid: false, pending: true, state: 'pending' }
      : null;
    lastUpgradeStatus = initial;
    paintUpgrade(returnDecision(checkout, initial));
    if (!needsPoll) return;
    pollCheckout(sessionId).then((status) => {
      if (token !== upgradePoll || selected !== 'upgrade') return;
      lastUpgradeStatus = status;
      body.replaceChildren();
      paintUpgrade(returnDecision(checkout, status));
    });
  }

  window.JuwelSyncUpgradeChrome = function () {
    const params = new URLSearchParams(location.search);
    const checkout = params.get('checkout');
    const sessionId = params.get('session_id') || '';
    const needsPoll = checkout === 'success' && SESSION_ID_RE.test(sessionId);
    const status = lastUpgradeStatus != null
      ? lastUpgradeStatus
      : (needsPoll && !(window.JuwelAccount && window.JuwelAccount.plan === 'pro')
        ? { paid: false, pending: true, state: 'pending' }
        : null);
    const decision = returnDecision(checkout, status);
    applyOfferChrome(decision);
    if (selected === 'upgrade' && body) {
      body.replaceChildren();
      paintUpgrade(decision);
    }
  };


  /* ── HITL consent — local stub. Frosted paper, exactly two verbs, honest label.
     Design: the Consent frame of the time.
     Two verbs, frosted paper; it never gates money.
     Approve is ink, never topaz. Both answers land in a local decision log — never a real gate. */
  const CONSENT_KEY = 'juwel.face-consent.v1';
  let consentOpen = false;
  let consentOpener = null;

  function consentLog(entry) {
    try {
      const list = JSON.parse(localStorage.getItem(CONSENT_KEY) || '[]');
      list.unshift(Object.assign({ at: new Date().toISOString() }, entry));
      localStorage.setItem(CONSENT_KEY, JSON.stringify(list.slice(0, 20)));
    } catch {}
  }

  function consentAnnounce(text) {
    const live = document.querySelector('#announcement');
    if (live) live.textContent = text;
  }

  function consentAsk(opts) {
    if (consentOpen) return false;
    const options = Object.assign(
      {
        title: 'Send this text to Sam?',
        quote: 'Running 10 minutes late; see you soon.',
        facts: [
          ['to', 'Sam'],
          ['sends', '1 text'],
          ['from', 'your name'],
          ['if you do nothing', 'it is not sent'],
        ],
        actLabel: 'Approve and send',
        kind: 'text',
      },
      opts || {}
    );
    consentOpen = true;
    consentOpener = document.activeElement;
    if (sheet && !sheet.hidden) closeSheet();

    const scrim = el('div', undefined, 'consent-scrim');
    const card = el('div', undefined, 'consent-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'consent-title');

    const head = el('div', undefined, 'consent-head');
    head.append(el('p', 'JUWEL is asking', 'consent-asking'), el('p', 'waiting on you', 'consent-waiting'));
    const irid = el('div', undefined, 'consent-irid');
    irid.setAttribute('aria-hidden', 'true');
    const bodyWrap = el('div', undefined, 'consent-body');
    const title = el('h2', options.title, '');
    title.id = 'consent-title';
    title.tabIndex = -1;
    const quote = el('div', undefined, 'consent-quote');
    quote.append(el('p', options.quote));
    const facts = el('dl', undefined, 'consent-facts');
    for (const [k, v] of options.facts) {
      const rowEl = el('div', undefined, 'consent-fact');
      rowEl.append(el('dt', k), el('dd', v));
      facts.append(rowEl);
    }
    const actions = el('div', undefined, 'consent-actions');
    const approve = el('button', options.actLabel, 'consent-approve');
    approve.type = 'button';
    const deny = el('button', 'Not now', 'consent-deny');
    deny.type = 'button';
    actions.append(approve, deny);
    const foot = el('p', 'No ' + (options.kind === 'call' ? 'call is placed' : 'message leaves this device') + '. Every act waits for you.', 'consent-foot');

    bodyWrap.append(title, quote, facts, actions, foot);
    card.append(head, irid, bodyWrap);
    scrim.append(card);
    document.body.append(scrim);
    document.body.classList.add('consent-open');
    title.focus({ preventScroll: true });

    function finish(decision) {
      consentLog({ title: options.title, act: options.actLabel, decision });
      scrim.remove();
      document.body.classList.remove('consent-open');
      consentOpen = false;
      document.removeEventListener('keydown', onKey, true);
      const back = consentOpener && consentOpener.isConnected ? consentOpener : document.querySelector('#message');
      if (back) back.focus({ preventScroll: true });
    }

    function showOutcome() {
      // Decision made — honest stub outcome, one close control (the ask itself had exactly two verbs).
      consentLog({ title: options.title, act: options.actLabel, decision: 'approved' });
      bodyWrap.replaceChildren();
      title.textContent = 'Marked approved.';
      const outcome = el(
        'p',
        'Nothing was ' + (options.kind === 'call' ? 'called' : 'sent') + '. ' +
          (options.kind === 'call' ? 'Calling' : 'Sending') +
          ' is not connected on this server; this was an example of the ask.',
        'consent-outcome'
      );
      const done = el('button', 'Done', 'consent-deny consent-done');
      done.type = 'button';
      bodyWrap.append(title, outcome, done);
      done.addEventListener('click', () => {
        scrim.remove();
        document.body.classList.remove('consent-open');
        consentOpen = false;
        document.removeEventListener('keydown', onKey, true);
        const back = consentOpener && consentOpener.isConnected ? consentOpener : document.querySelector('#message');
        if (back) back.focus({ preventScroll: true });
      });
      done.focus({ preventScroll: true });
      consentAnnounce('Marked approved. Nothing was ' + (options.kind === 'call' ? 'called' : 'sent') + '.');
    }

    approve.addEventListener('click', showOutcome);
    deny.addEventListener('click', () => {
      finish('not now');
      consentAnnounce('Nothing was ' + (options.kind === 'call' ? 'called' : 'sent') + '.');
    });
    scrim.addEventListener('click', (event) => {
      if (event.target === scrim) {
        finish('not now');
        consentAnnounce('Nothing was ' + (options.kind === 'call' ? 'called' : 'sent') + '.');
      }
    });
    function onKey(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        finish('not now');
        consentAnnounce('Nothing was ' + (options.kind === 'call' ? 'called' : 'sent') + '.');
      }
    }
    document.addEventListener('keydown', onKey, true);
    return true;
  }

  function consentFromText(text) {
    const m = String(text || '')
      .trim()
      .match(/^(?:please\s+)?(?:can you\s+|could you\s+)?(text|message|email|mail|call|phone|ring)\s+(?:to\s+)?([A-Za-z][A-Za-z'’\-]{1,30})\b[\s,:\-–—]*(.*)$/i);
    if (!m) return null;
    const verb = m[1].toLowerCase();
    const name = m[2].charAt(0).toUpperCase() + m[2].slice(1);
    const kind = /call|phone|ring/.test(verb) ? 'call' : /mail|email/.test(verb) ? 'email' : 'text';
    const draft = (m[3] || '').replace(/^(that|saying)\s+/i, '').trim();
    if (kind === 'call') {
      return {
        title: 'Call ' + name + '?',
        quote: draft || 'A quick call, under five minutes.',
        facts: [
          ['to', name],
          ['places', '1 call'],
          ['from', 'your name'],
          ['if you do nothing', 'no call happens'],
        ],
        actLabel: 'Approve and call',
        kind: 'call',
      };
    }
    return {
      title: 'Send this ' + kind + ' to ' + name + '?',
      quote: draft || 'On my way; details to follow.',
      facts: [
        ['to', name],
        ['sends', '1 ' + kind],
        ['from', 'your name'],
        ['if you do nothing', 'it is not sent'],
      ],
      actLabel: 'Approve and send',
      kind: 'text',
    };
  }

  // Where an irreversible-ish action would need consent: the composer itself.
  // Capture phase — observe only, never block the conversation.
  const composerEl = document.querySelector('#composer');
  if (composerEl) {
    composerEl.addEventListener(
      'submit',
      () => {
        const ta = document.querySelector('#message');
        const ask = consentFromText(ta ? ta.value : '');
        if (ask) consentAsk(ask);
      },
      true
    );
  }

  window.JuwelConsent = {
    ask: consentAsk,
    demo: () => consentAsk({}),
    isOpen: () => consentOpen,
    log: () => {
      try {
        return JSON.parse(localStorage.getItem(CONSENT_KEY) || '[]');
      } catch {
        return [];
      }
    },
  };

  function render() {
    if (!selected || !body || !heading) return;
    const restoreFocus = body.contains(document.activeElement);
    heading.textContent = titles[selected];
    body.replaceChildren();
    status.textContent = '';
    if (selected === 'upgrade') upgradeView();
    else if (selected === 'settings') settingsView();
    else if (selected === 'people') peopleView();
    else if (selected === 'skills') skillsView();
    else if (selected === 'memory') memoryView();
    else if (selected === 'apps') appsView();
    if (restoreFocus) heading.focus({ preventScroll: true });
  }

  document.querySelectorAll('[data-sheet]').forEach((b) => {
    b.addEventListener('click', () => {
      if (selected === b.dataset.sheet) closeSheet();
      else openSheet(b.dataset.sheet, b);
    });
  });
  const closeBtn = $('#sheet-close');
  if (closeBtn) closeBtn.addEventListener('click', closeSheet);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && sheet && !sheet.hidden) {
      const history = $('#history-dialog');
      const about = $('#about-dialog');
      if ((history && history.open) || (about && about.open)) return;
      event.preventDefault();
      closeSheet();
    }
  });
  // Touch has no Escape — a tap outside the open sheet dismisses it.
  // [data-sheet] triggers are excluded so a tap can retarget straight into
  // another sheet; a consent scrim on top owns its own dismissal.
  document.addEventListener('pointerdown', (event) => {
    if (!sheet || sheet.hidden) return;
    if (document.querySelector('.consent-scrim')) return;
    const target = event.target;
    if (!target || typeof target.closest !== 'function') return;
    if (target.closest('#assistant-sheet') || target.closest('[data-sheet]')) return;
    closeSheet();
  });
})();
