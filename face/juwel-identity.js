'use strict';
/**
 * JUWEL / Identity mount — brand motion.
 * Replaces <img … juwel-mark.svg> with animated identity (body + diamond).
 * Working: set document.documentElement.dataset.juwelWork = '1' or
 *   JuwelIdentity.setWorking(true) while a reply is in flight.
 */
(function () {
  const INTRO_KEY = 'juwel.face.identityIntro.v1';
  const SYMBOL = `
<svg viewBox="0 0 64.6274 80" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">
  <g class="juwel-identity__body">
    <path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M36.8731 24.5477C35.3626 25.979 35.329 28.3742 36.7993 29.8471L40.276 33.33C41.7224 34.7791 41.717 37.1273 40.2639 38.5696L35.0484 43.7462C33.6256 45.1586 31.3365 45.1806 29.8866 43.7959L24.4072 38.5616C22.9092 37.1309 22.8779 34.749 24.3376 33.2791L27.7706 29.8226C29.2251 28.3581 29.2002 25.9863 27.7108 24.5571C26.0594 22.9725 24.404 21.3914 22.7536 19.8204L15.4891 12.9196C13.7732 11.2926 12.0808 9.6877 10.4253 8.1131C8.4898 6.2724 5.2974 7.0163 4.3824 9.5257L0.224 20.9307C-0.2626 22.2649 0.0571 23.7607 1.0513 24.7749C7.112 30.9574 13.1989 36.9208 16.5175 40.1709C17.4642 41.0983 18.2446 41.8451 18.7167 42.2931L18.7672 42.3411C18.9709 42.5356 18.9751 42.8594 18.7767 43.059L16.7873 45.0605C13.8216 48.0449 10.2846 51.6244 6.7698 55.2237C5.7777 56.2396 5.4579 57.7348 5.9444 59.0691L10.103 70.4742C11.0179 72.9837 14.2103 73.7275 16.1459 71.887C17.8014 70.3126 19.4938 68.7083 21.2096 67.0829C24.0179 64.4176 26.8906 61.6909 29.7737 58.9388C31.2071 57.5707 33.4634 57.5705 34.897 58.9384C37.5731 61.492 40.2403 64.0242 42.8538 66.5022L43.4631 67.0829C45.1807 68.7091 46.8738 70.314 48.53 71.8888C50.4652 73.7291 53.6563 72.9849 54.5709 70.4758L58.727 59.0733C59.2141 57.737 58.8919 56.2396 57.8984 55.2219L52.1005 49.2828C50.7507 47.9059 49.4529 46.5872 48.2414 45.3607C46.7908 43.8924 46.7968 41.5116 48.2571 40.0529C51.514 36.8001 57.3038 30.9974 63.4896 24.7801C64.5017 23.763 64.8342 22.2521 64.343 20.9042L60.195 9.5242C59.2805 7.0152 56.0894 6.2709 54.1542 8.1113C52.498 9.6864 50.8051 11.292 49.0873 12.9196L42.7598 18.9292L37.5739 23.8838L36.8731 24.5477Z"/>
  </g>
  <g class="juwel-identity__diamond">
    <path fill="currentColor" d="M0 0Z"/>
  </g>
</svg>`;

  function shouldIntro() {
    try {
      if (sessionStorage.getItem(INTRO_KEY)) return false;
      sessionStorage.setItem(INTRO_KEY, '1');
      return true;
    } catch {
      return true;
    }
  }

  function mount(img) {
    if (!(img instanceof HTMLImageElement)) return null;
    if (img.dataset.juwelIdentityMounted === '1') return img.closest('.juwel-identity');
    const wrap = document.createElement('span');
    wrap.className = 'juwel-identity';
    wrap.setAttribute('data-state', 'idle');
    wrap.setAttribute('role', 'img');
    wrap.setAttribute('aria-label', img.alt || 'JUWEL');
    if (shouldIntro() && (img.closest('#greeting') || img.closest('.wordmark') || img.closest('.brand'))) {
      wrap.setAttribute('data-intro', '1');
      wrap.addEventListener('animationend', () => wrap.removeAttribute('data-intro'), { once: true });
    }
    wrap.innerHTML = SYMBOL;
    const w = img.getAttribute('width');
    const h = img.getAttribute('height');
    // CSP style-src 'self' blocks inline style writes — carry size via data attr; juwel-identity.css maps known sizes.
    if (w) wrap.dataset.jiSize = String(Math.max(Number(h) || Number(w), Number(w)));
    img.replaceWith(wrap);
    img.dataset.juwelIdentityMounted = '1';
    return wrap;
  }

  function mountAll(root) {
    const scope = root || document;
    scope.querySelectorAll('img[src*="juwel-mark"], img[src*="juwel-symbol"], img[src*="juwel-identity"]').forEach(mount);
  }

  let working = false;
  function setWorking(on) {
    on = !!on;
    if (on === working) return;
    working = on;
    const state = on ? 'working' : 'idle';
    document.querySelectorAll('.juwel-identity').forEach((el) => {
      if (el.getAttribute('data-state') !== state) el.setAttribute('data-state', state);
    });
    const flag = on ? '1' : '0';
    if (document.documentElement.dataset.juwelWork !== flag) document.documentElement.dataset.juwelWork = flag;
  }

  // Observe conversation pending → working spin
  function watchPending() {
    const conv = document.querySelector('#conversation');
    if (!conv) return;
    let queued = false;
    const sync = () => {
      queued = false;
      const busy = !!conv.querySelector('.stream-cursor, [data-pending], .pending');
      setWorking(busy);
    };
    const queueSync = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(sync);
    };
    new MutationObserver(queueSync).observe(conv, { childList: true, subtree: true });
    // Also hook send button / fetch if app exposes request state via disabled send as stop
    const send = document.querySelector('#send');
    if (send) {
      new MutationObserver(() => {
        const stopping = send.getAttribute('aria-label')?.toLowerCase().includes('stop');
        if (stopping) setWorking(true);
      }).observe(send, { attributes: true, attributeFilter: ['aria-label', 'disabled'] });
    }
  }

  function boot() {
    mountAll();
    watchPending();
    // Re-mount when conversation re-renders assistant avatars
    const conv = document.querySelector('#conversation');
    if (conv) {
      new MutationObserver(() => mountAll(conv)).observe(conv, { childList: true, subtree: true });
    }
  }

  window.JuwelIdentity = { mount, mountAll, setWorking };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
