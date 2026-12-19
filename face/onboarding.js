'use strict';
/* First-run boot — one card over the empty shell. "Start" fades the shell
   in and drops focus in the composer; "Sign in" opens the login sheet.
   Shown once (juwel.face-onboarded.v1; the R0 flag counts as seen).
   ?onboarding=1 forces the card for QA; a ?checkout= return burns the flag.
   Design: the Welcome frame of the time. */
(function () {
  const FLAG = 'juwel.face-onboarded.v1';
  const LEGACY_FLAG = 'juwel.face-onboard.v1';
  let params;
  try { params = new URLSearchParams(location.search); } catch { params = new URLSearchParams(); }

  const emit = (name, props) => {
    try {
      if (typeof window.juwelEmit === 'function') { window.juwelEmit(name, props); return; }
      window.posthog?.capture?.(name, Object.assign({ surface: 'chief_of_life_face' }, props || {}));
    } catch {}
  };
  const burn = (via) => {
    try {
      localStorage.setItem(FLAG, JSON.stringify({ at: new Date().toISOString(), v: 1, via }));
      localStorage.removeItem(LEGACY_FLAG);
    } catch {}
  };

  if (['cancel', 'success'].includes(params.get('checkout'))) { burn('checkout'); return; }
  const forced = params.get('onboarding') === '1';
  const seen = (() => {
    try { return localStorage.getItem(FLAG) || localStorage.getItem(LEGACY_FLAG); } catch { return 'x'; }
  })();
  if (seen && !forced) return;

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const overlay = el('div', 'onboarding-overlay');
  overlay.id = 'onboarding-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'onboarding-title');

  const title = el('h2', 'onboarding-title', 'Meet JUWEL.');
  title.id = 'onboarding-title';
  const points = el('ul', 'onboarding-points');
  for (const line of [
    'Plan your day, draft messages, think things through',
    'Voice or text, on any device',
    'Your first 3 replies are free',
  ]) points.append(el('li', '', line));

  const start = el('button', 'sheet-button onboarding-door', 'Start');
  start.type = 'button';
  start.setAttribute('data-onboard', 'start');
  const signin = el('button', 'sheet-button secondary onboarding-door', 'Sign in');
  signin.type = 'button';
  signin.setAttribute('data-onboard', 'signin');
  const actions = el('div', 'onboarding-actions');
  actions.append(start, signin);

  const card = el('div', 'onboarding-card');
  card.append(
    el('p', 'onboarding-kicker', 'Welcome'),
    title,
    el('p', 'onboarding-sub', 'Your Chief of Life. Ask for anything in plain words.'),
    points,
    el('div', 'onboarding-rule'),
    actions,
    el('p', 'onboarding-fine', 'Nothing leaves this device until you ask.')
  );
  overlay.append(card);

  // The scrim's backdrop-filter frosts whatever it covers, so its top edge is
  // pinned to the header bottom — the wordmark stays crisp and hit-testable.
  // inert scopes to the regions below the header for the same reason.
  const header = document.querySelector('.header');
  const inertParts = ['.main', '.composer-area', '.skip-link']
    .map(sel => document.querySelector(sel)).filter(Boolean);
  document.body.classList.add('face-booting');
  for (const part of inertParts) part.setAttribute('inert', '');
  const pinBelowHeader = () => {
    if (header) overlay.style.top = `${header.getBoundingClientRect().bottom}px`;
  };
  pinBelowHeader();
  window.addEventListener('resize', pinBelowHeader);
  document.body.append(overlay);
  emit('first_run_shown');
  start.focus({ preventScroll: true });

  function release() {
    overlay.remove();
    window.removeEventListener('resize', pinBelowHeader);
    document.body.classList.remove('face-booting');
    for (const part of inertParts) part.removeAttribute('inert');
  }
  function finish(via) {
    burn(via);
    release();
    emit('first_run_start', { via });
    const msg = document.querySelector('#message');
    if (msg) msg.focus({ preventScroll: true });
  }
  function toSignIn() {
    burn('signin');
    emit('first_run_signin');
    window.location.assign('/signin?next=%2F');
  }

  overlay.addEventListener('click', (event) => {
    const t = event.target;
    const door = t && typeof t.closest === 'function' ? t.closest('[data-onboard]') : null;
    const action = door ? door.getAttribute('data-onboard') : null;
    if (action === 'start') finish('start');
    else if (action === 'signin') toSignIn();
    else if (t === overlay) finish('scrim');
  });
  // Focus stays inside the card while it is up.
  overlay.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    event.preventDefault();
    const doors = [start, signin];
    const i = doors.indexOf(document.activeElement);
    const next = event.shiftKey ? (i <= 0 ? doors.length - 1 : i - 1) : (i === doors.length - 1 ? 0 : i + 1);
    doors[next].focus();
  });
  document.addEventListener('keydown', function onKey(event) {
    if (!overlay.isConnected) { document.removeEventListener('keydown', onKey); return; }
    if (event.key === 'Escape') { event.preventDefault(); finish('escape'); }
  });
})();
