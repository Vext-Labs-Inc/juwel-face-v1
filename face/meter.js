/* Turn meter + upgrade gate — Chief of Life
 * Product rule: 3 free replies per session, then an honest upgrade surface.
 * Reads meter state handed down by app.js (server counts per face_session);
 * never counts client-side, never fakes a charge, never claims unlock.
 * One-tap Checkout returns to the Face.
 */
(function () {
  'use strict';

  const UPGRADE = Object.freeze({
    pro: Object.freeze({
      plan: 'pro',
      name: 'Pro',
      price: '$20',
      cycle: '/ month',
      note: '$20/mo — or $200/yr. Stripe Checkout + Customer Portal.',
      cta: 'Start Pro · $20/mo',
      href: '/api/checkout?plan=pro_monthly&return=%2F',
      amount: 20,
    }),
  });

  let last = null;      // last meter state from the server { turnsUsed, remaining, gated, freeTurns }
  let counter = null;   // element under the composer (p when counting, button when gated)
  let gate = null;      // <dialog> upgrade surface
  let mounted = false;
  let paid = false;     // account plan is pro/founding — meter UI stays hidden

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function emit(name, props) {
    const payload = Object.assign({ surface: 'face_turn_meter' }, props || {});
    try { window.posthog?.capture?.(name, payload); } catch {}
    try { window.juwelAnalytics?.track?.(name, payload); } catch {}
  }

  /* ---------- counter ---------- */

  function counterText(state) {
    if (state.gated) return 'Free replies used · Upgrade';
    return `${state.remaining} of ${state.freeTurns} free replies left`;
  }

  function renderCounter() {
    if (!mounted || !last) return;
    const host = document.querySelector('.composer-underneath');
    if (!host) return;
    if (paid) {
      if (counter) counter.hidden = true;
      return;
    }
    const wantButton = !!last.gated;
    if (counter && (counter.tagName === 'BUTTON') !== wantButton) {
      counter.remove();
      counter = null;
    }
    if (!counter) {
      counter = el(wantButton ? 'button' : 'p', 'turn-meter');
      counter.id = 'turn-meter';
      if (wantButton) {
        counter.type = 'button';
        counter.addEventListener('click', () => openGate());
      }
      host.insertBefore(counter, host.firstChild);
    }
    counter.hidden = false;
    counter.replaceChildren();
    if (wantButton) {
      counter.append(el('span', 'turn-meter-dot'), document.createTextNode(counterText(last)));
      counter.setAttribute('aria-label', 'Free replies used. Open upgrade options.');
    } else {
      counter.textContent = counterText(last);
      counter.removeAttribute('aria-label');
    }
  }

  /* ---------- gate sheet ---------- */

  function planLink(plan) {
    /* One click: the gate CTA POSTs Checkout and returns to the Face. No /pricing. */
    const form = el('form', 'gate-plan gate-plan-primary');
    form.method = 'post';
    form.action = plan.href;
    const btn = el('button', 'gate-plan-submit');
    btn.type = 'submit';
    btn.append(el('span', 'gate-plan-name', plan.name));
    const price = el('span', 'gate-plan-price');
    price.append(document.createTextNode(plan.price), el('span', 'gate-plan-cycle', ' ' + plan.cycle));
    btn.append(price, el('span', 'gate-plan-note', plan.note), el('span', 'gate-plan-cta', plan.cta + ' →'));
    form.appendChild(btn);
    form.addEventListener('submit', () => {
      emit('checkout_started', { plan: plan.plan, price: plan.amount, href: plan.href });
    });
    return form;
  }

  function buildGate() {
    gate = el('dialog', 'turn-gate');
    gate.id = 'turn-gate';
    gate.setAttribute('aria-labelledby', 'turn-gate-title');
    const card = el('div', 'gate-card');
    card.append(el('p', 'gate-eyebrow', 'Chief of Life'));
    card.append(el('h2', 'gate-title', 'Your free replies are used'));
    card.querySelector('h2').id = 'turn-gate-title';
    card.append(
      el(
        'p',
        'gate-lede',
        'Upgrade to keep the conversation going. One tap opens Stripe Checkout; you return here.'
      )
    );
    const plans = el('div', 'gate-plans');
    plans.append(planLink(UPGRADE.pro));
    card.append(plans);
    card.append(
      el(
        'p',
        'gate-fine',
        'Already on a plan? Sign in and it applies here.'
      )
    );
    const actions = el('div', 'gate-actions');
    const later = el('button', 'gate-later', 'Not now');
    later.type = 'button';
    later.addEventListener('click', () => gate.close());
    actions.append(later);
    card.append(actions);
    gate.append(card);
    gate.addEventListener('click', (event) => {
      if (event.target !== gate) return;
      const bounds = card.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) {
        gate.close();
      }
    });
    document.body.appendChild(gate);
  }

  function setPaid(v) {
    paid = !!v;
    if (paid && gate && gate.open) gate.close();
    if (counter) counter.hidden = paid;
    if (!paid) renderCounter();
  }

  function openGate() {
    if (!mounted || !gate || paid) return;
    const freeTurns = last?.freeTurns ?? 3;
    gate.querySelector('#turn-gate-title').textContent = `Your ${freeTurns} free replies are used`;
    if (!gate.open) gate.showModal();
    emit('paywall_gate_shown', { turnsUsed: last?.turnsUsed ?? freeTurns, freeTurns });
  }

  /* ---------- public API ---------- */

  // Accepts the server meter object ({ turnsUsed, remaining, gated, freeTurns })
  // or a full gate refusal body ({ ..., meter: {...} }). Invalid input is ignored.
  function update(state) {
    const meter = state && typeof state === 'object' && state.meter && typeof state.meter === 'object' ? state.meter : state;
    if (!meter || typeof meter !== 'object') return last;
    const turnsUsed = Number(meter.turnsUsed);
    const freeTurns = Number(meter.freeTurns) || 3;
    if (!Number.isFinite(turnsUsed) || turnsUsed < 0) return last;
    last = {
      turnsUsed,
      remaining: Number.isFinite(Number(meter.remaining)) ? Math.max(0, Number(meter.remaining)) : Math.max(0, freeTurns - turnsUsed),
      gated: meter.gated === true || turnsUsed >= freeTurns,
      freeTurns,
    };
    renderCounter();
    return last;
  }

  function mount() {
    if (mounted) return;
    mounted = true;
    if (!document.getElementById('turn-gate')) buildGate();
    renderCounter();
  }

  window.JuwelMeter = Object.freeze({
    update,
    mount,
    setPaid,
    gate: openGate,
    state: () => last,
    plans: UPGRADE,
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
