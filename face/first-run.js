'use strict';
/**
 * First-run additive layer — boot chrome + greeting chip bridge.
 * Face owns #greeting H1, Talk/Pricing rail, .greeting-starters.
 * Does not touch sheets.js / Stripe / the onboarding.js boot card.
 */
(function () {
  const HISTORY_KEY = 'juwel.face.conversations.v1';

  const $ = (sel, root) => (root || document).querySelector(sel);
  // Funnel channel — app.js exposes window.juwelEmit (posthog → juwelAnalytics
  // → console). Fallback keeps the event honest if load order ever shifts.
  const emit = (name, props) => {
    try {
      if (typeof window.juwelEmit === 'function') { window.juwelEmit(name, props); return; }
      window.posthog?.capture?.(name, Object.assign({ surface: 'chief_of_life_face' }, props || {}));
    } catch {}
  };
  const greeting = $('#greeting');
  if (!greeting || greeting.querySelector('.first-run')) return;

  /* ── Boot chrome — greeting + light chrome, Face-honest.
     Design: the Greeting and light Chrome frames of the time.
     face≠OS: the pill is a plain status dot. */
  function mountBootChrome() {
    if (document.documentElement.dataset.faceBoot === '1') return;
    document.documentElement.dataset.faceBoot = '1';

    // Boot greeting — "Good evening." shape; the local face knows no name, so time-of-day only.
    const h1 = greeting.querySelector('h1');
    if (h1 && h1.firstChild && h1.firstChild.nodeType === Node.TEXT_NODE) {
      const hour = new Date().getHours();
      const hello = hour < 5 ? 'Up late' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
      h1.firstChild.textContent = hello + '.';
      if (!greeting.querySelector('.boot-sub')) {
        const sub = document.createElement('p');
        sub.className = 'boot-sub';
        sub.textContent = 'Start anywhere.';
        h1.after(sub);
      }
    }

    // Chrome-light cluster — connection status dot (Online/Offline tooltip,
    // driven by app.js renderConnection) + clock, centred in the topbar.
    const header = document.querySelector('.header');
    if (header && !header.querySelector('.face-boot-chrome')) {
      const cluster = document.createElement('div');
      cluster.className = 'face-boot-chrome';
      const pill = document.createElement('span');
      pill.className = 'face-boot-pill';
      pill.dataset.online = 'false';
      pill.title = 'Offline';
      pill.setAttribute('aria-label', 'Offline');
      // Words, not a colored dot: "Online"/"Offline" text is the honest state
      // (a bare green bubble only reads as decoration). app.js renderConnection
      // keeps the text in step with the real session.
      const status = document.createElement('span');
      status.className = 'face-boot-label';
      status.textContent = 'Offline';
      pill.append(status);
      const clock = document.createElement('time');
      clock.className = 'face-boot-clock';
      clock.setAttribute('aria-label', 'Current time');
      const tick = () => {
        const d = new Date();
        clock.dateTime = d.toISOString();
        clock.textContent = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
      };
      tick();
      setInterval(tick, 30000);
      cluster.append(pill, clock);
      const nav = header.querySelector('.header-actions');
      header.insertBefore(cluster, nav || null);
    }
  }
  mountBootChrome();

  function emptyHistory() {
    try {
      const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
      if (!Array.isArray(raw) || raw.length === 0) return true;
      return !raw.some((c) => c && Array.isArray(c.messages) && c.messages.length);
    } catch {
      return true;
    }
  }

  if (!emptyHistory()) return;

  // Bridge Face-owned greeting chips (do not create chips; only wire if present).
  greeting.addEventListener('click', (event) => {
    const t = event.target;
    if (!(t instanceof HTMLElement)) return;
    if (t.matches('[data-focus-composer]')) {
      emit('first_run_click', { action: 'focus-composer' });
      const message = document.querySelector('#message');
      if (message) message.focus();
      return;
    }
    const starter = t.closest('[data-starter]');
    if (starter) {
      const text = starter.getAttribute('data-starter') || starter.textContent;
      emit('first_run_click', { action: 'starter', chip: String(text).slice(0, 60) });
      const message = document.querySelector('#message');
      const composer = document.querySelector('#composer');
      if (!message) return;
      message.value = text;
      message.dispatchEvent(new Event('input', { bubbles: true }));
      message.focus();
      requestAnimationFrame(() => {
        const sendBtn = document.querySelector('#send');
        if (composer && sendBtn && !sendBtn.disabled) composer.requestSubmit();
      });
    }
  });

  emit('first_run_impression');
})();
