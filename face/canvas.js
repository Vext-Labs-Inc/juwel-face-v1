(() => {
  const STORAGE = 'juwel.face-canvas.v1';
  const TYPES = ['doc', 'code', 'board'];
  const TYPE_LABEL = { doc: 'Doc', code: 'Code', board: 'Board' };
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const uid = () => `a_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const now = () => new Date().toISOString();
  const SAMPLE = {
    title: "Tonight's list",
    bullets: [
      'Pick tomorrow’s top three',
      'Draft the reply to Sam',
      'Block thirty minutes for the gym',
    ],
  };
  // Funnel channel — app.js exposes window.juwelEmit; honest real-action events only.
  const emit = (name, props) => {
    try {
      if (typeof window.juwelEmit === 'function') { window.juwelEmit(name, props); return; }
      window.posthog?.capture?.(name, Object.assign({ surface: 'chief_of_life_face' }, props || {}));
    } catch {}
  };
  const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let state = { artifacts: [], activeId: null };
  let saveTimer = null;
  let statusTimer = null;
  let loadError = null;
  let persistFailed = false;

  function load() {
    let raw = null;
    try {
      raw = localStorage.getItem(STORAGE);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.artifacts)) return;
      state.artifacts = parsed.artifacts.filter((a) => a && TYPES.includes(a.type) && typeof a.id === 'string');
      state.activeId = state.artifacts.some((a) => a.id === parsed.activeId)
        ? parsed.activeId
        : (state.artifacts[0]?.id || null);
    } catch (_) {
      // Honest: the saved canvas could not be read — say so; never fake a first run.
      loadError = raw ? 'unreadable' : 'unavailable';
    }
  }

  function setStatus(text) {
    const el = $('#canvas-status');
    if (!el) return;
    el.textContent = text || '';
    clearTimeout(statusTimer);
    if (text === 'Saved') {
      statusTimer = setTimeout(() => { if (el.textContent === 'Saved') el.textContent = ''; }, 1600);
    }
  }

  function persist(flash = 'Saved') {
    try {
      localStorage.setItem(STORAGE, JSON.stringify(state));
      persistFailed = false;
      setStatus(flash);
    } catch (_) {
      persistFailed = true;
      const err = $('#canvas-error');
      if (err) { err.hidden = false; err.textContent = 'Canvas can’t save in this browser. Work stays only while this page is open.'; }
      setStatus('Not saved');
    }
  }

  function scheduleSave() {
    setStatus('Saving…');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => persist('Saved'), 280);
  }

  function active() {
    return state.artifacts.find((a) => a.id === state.activeId) || null;
  }

  function parseBoard(body) {
    if (!body) return [];
    try {
      const v = JSON.parse(body);
      return Array.isArray(v) ? v : [];
    } catch (_) {
      return [{ id: uid(), title: 'Card', body: String(body) }];
    }
  }

  function seedFromChat() {
    const ta = $('#message');
    if (ta && typeof ta.selectionStart === 'number' && ta.selectionStart !== ta.selectionEnd) {
      const sel = ta.value.slice(ta.selectionStart, ta.selectionEnd).trim();
      if (sel) return { title: sel.slice(0, 48), body: sel };
    }
    const bubbles = $$('.message-user .message-content, .message.message-user .message-content, [data-role="user"] .message-content');
    const last = bubbles.map((n) => n.textContent.trim()).filter(Boolean).at(-1);
    if (last) return { title: last.slice(0, 48), body: last };
    return null;
  }

  function createArtifact(type, opts) {
    if (!TYPES.includes(type)) return null;
    const options = opts && typeof opts === 'object' ? opts : {};
    const fromChat = (!options.title && !options.body && type === 'doc') ? seedFromChat() : null;
    const art = {
      id: uid(),
      type,
      title: options.title || fromChat?.title || (type === 'doc' ? 'Untitled doc' : type === 'code' ? 'untitled' : 'Board'),
      body: type === 'board'
        ? (options.body || JSON.stringify([{ id: uid(), title: 'First card', body: fromChat?.body || '' }]))
        : (options.body != null ? options.body : (fromChat?.body || (type === 'code' ? '// start here\n' : ''))),
      updatedAt: now(),
    };
    state.artifacts.unshift(art);
    state.activeId = art.id;
    persist('Created');
    emit('artifact_created', { type, source: options.source || 'manual' });
    if (options.open !== false) openCanvas(options.source || 'manual');
    render();
    return art;
  }

  function isOpen() {
    return document.body.classList.contains('canvas-open');
  }

  // Below 768px the canvas mounts as .sheet (fixed overlay over chat — the
  // conversation keeps its full width behind it); at >=768px it mounts as
  // .split (flex side-by-side). canvas.css ships both modes; this applies them.
  // Short landscape windows (<500px tall, phone-class width) also get the
  // sheet — a split column there pushes the action bar below the fold.
  function canvasIsSheet() {
    const w = (typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth)
      || (document.documentElement && document.documentElement.clientWidth)
      || 1024;
    const h = (typeof window !== 'undefined' && typeof window.innerHeight === 'number' && window.innerHeight)
      || (document.documentElement && document.documentElement.clientHeight)
      || 1024;
    return w < 768 || (w < 1024 && h < 500);
  }

  function syncCanvasMode() {
    const root = $('#artifact-canvas');
    if (!root) return;
    if (canvasIsSheet()) {
      root.classList.add('sheet');
      root.classList.remove('split');
    } else {
      root.classList.add('split');
      root.classList.remove('sheet');
    }
  }

  function openCanvas(source) {
    const wasOpen = isOpen();
    document.body.classList.add('canvas-open');
    $$('[data-canvas-toggle]').forEach((b) => {
      b.setAttribute('aria-pressed', 'true');
      b.setAttribute('aria-expanded', 'true');
    });
    const root = $('#artifact-canvas');
    if (root) root.hidden = false;
    syncCanvasMode();
    if (!state.activeId && state.artifacts[0]) state.activeId = state.artifacts[0].id;
    render();
    // Honest: only a real closed→open transition counts as an open.
    if (!wasOpen) emit('canvas_opened', { source: source || 'manual' });
  }

  function closeCanvas() {
    document.body.classList.remove('canvas-open');
    $$('[data-canvas-toggle]').forEach((b) => {
      b.setAttribute('aria-pressed', 'false');
      b.setAttribute('aria-expanded', 'false');
    });
    const root = $('#artifact-canvas');
    if (root) root.hidden = true;
    const menu = $('#canvas-new-menu');
    if (menu) menu.hidden = true;
    $('[data-canvas-new]')?.setAttribute('aria-expanded', 'false');
  }

  function toggleCanvas() {
    if (isOpen()) closeCanvas();
    else openCanvas('toggle');
  }

  function useInChat() {
    const art = active();
    const ta = document.getElementById('message') || $('#message');
    if (!art || !ta) {
      setStatus('Nothing to send');
      return false;
    }
    let block = '';
    if (art.type === 'code') {
      block = '```\n' + (art.body || '') + '\n```';
    } else if (art.type === 'board') {
      const cards = parseBoard(art.body);
      block = ['# ' + art.title, ...cards.map((c, i) => `${i + 1}. **${c.title || 'Card'}**: ${c.body || ''}`)].join('\n');
    } else {
      block = art.title ? `# ${art.title}\n\n${art.body || ''}` : (art.body || '');
    }
    if (!block.trim()) {
      setStatus('Nothing here yet');
      return false;
    }
    const start = typeof ta.selectionStart === 'number' ? ta.selectionStart : ta.value.length;
    const end = typeof ta.selectionEnd === 'number' ? ta.selectionEnd : ta.value.length;
    const before = ta.value.slice(0, start);
    const after = ta.value.slice(end);
    const padL = before && !before.endsWith('\n') ? '\n\n' : '';
    const padR = after && !after.startsWith('\n') ? '\n' : '';
    const next = before + padL + block + padR + after;
    ta.value = next;
    try {
      ta.setSelectionRange(next.length, next.length);
    } catch (_) {}
    ta.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: block }));
    ta.dispatchEvent(new Event('change', { bubbles: true }));
    ta.focus();
    setStatus('Sent to chat');
    return true;
  }

  function renderListOnly() {
    const list = $('#canvas-artifact-list');
    if (!list) return;
    list.innerHTML = '';
    for (const art of state.artifacts) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      if (art.id === state.activeId) btn.setAttribute('aria-current', 'true');
      btn.innerHTML = `${escapeHtml(art.title || 'Untitled')}<span class="canvas-artifact-type">${TYPE_LABEL[art.type]}</span>`;
      btn.addEventListener('click', () => {
        state.activeId = art.id;
        persist('Saved');
        render();
      });
      li.append(btn);
      list.append(li);
    }
  }

  function renderBoard(art) {
    const board = $('#canvas-board');
    const body = $('#canvas-body');
    if (body) body.hidden = true;
    if (!board) return;
    board.hidden = false;
    const cards = parseBoard(art.body);
    board.innerHTML = '';
    for (const card of cards) {
      const wrap = document.createElement('div');
      wrap.className = 'canvas-board-card';
      const tin = document.createElement('input');
      tin.type = 'text';
      tin.setAttribute('aria-label', 'Card title');
      tin.value = card.title || '';
      const ta = document.createElement('textarea');
      ta.rows = 2;
      ta.setAttribute('aria-label', 'Card body');
      ta.value = card.body || '';
      const sync = () => {
        card.title = tin.value;
        card.body = ta.value;
        art.body = JSON.stringify(cards);
        art.updatedAt = now();
        scheduleSave();
      };
      tin.addEventListener('input', sync);
      ta.addEventListener('input', sync);
      const actions = document.createElement('div');
      actions.className = 'canvas-board-actions';
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'canvas-btn secondary';
      rm.textContent = 'Remove';
      rm.addEventListener('click', () => {
        const next = cards.filter((c) => c.id !== card.id);
        art.body = JSON.stringify(next);
        art.updatedAt = now();
        persist('Saved');
        renderBoard(art);
      });
      actions.append(rm);
      wrap.append(tin, ta, actions);
      board.append(wrap);
    }
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'canvas-btn secondary';
    add.textContent = 'Add card';
    add.addEventListener('click', () => {
      cards.push({ id: uid(), title: 'New card', body: '' });
      art.body = JSON.stringify(cards);
      art.updatedAt = now();
      persist('Saved');
      renderBoard(art);
    });
    board.append(add);
  }

  function bindEditor(art) {
    const title = $('#canvas-title-input');
    const body = $('#canvas-body');
    const editor = $('#canvas-editor');
    if (editor) editor.dataset.artifactType = art.type;
    if (title) {
      title.value = art.title || '';
      title.oninput = () => {
        art.title = title.value;
        art.updatedAt = now();
        scheduleSave();
        renderListOnly();
      };
    }
    if (art.type === 'board') {
      renderBoard(art);
      return;
    }
    const board = $('#canvas-board');
    if (board) board.hidden = true;
    if (body) {
      body.hidden = false;
      body.value = art.body || '';
      body.oninput = () => {
        art.body = body.value;
        art.updatedAt = now();
        scheduleSave();
      };
    }
  }

  function render() {
    const empty = $('#canvas-empty');
    const stage = $('#canvas-stage');
    const err = $('#canvas-error');
    if (err) {
      const show = loadError || persistFailed;
      err.hidden = !show;
      if (loadError === 'unreadable') err.textContent = 'Your saved canvas couldn’t be read, so this is a fresh canvas. Nothing was sent anywhere.';
      else if (show) err.textContent = 'Canvas can’t save in this browser. Work stays only while this page is open.';
    }
    const art = active();
    $$('.canvas-type-tab').forEach((tab) => {
      tab.setAttribute('aria-selected', art && tab.dataset.type === art.type ? 'true' : 'false');
    });
    renderListOnly();
    const useBtn = $('[data-canvas-use]');
    if (!art) {
      if (empty) empty.hidden = false;
      if (stage) stage.hidden = true;
      if (useBtn) useBtn.disabled = true;
      return;
    }
    if (empty) empty.hidden = true;
    if (stage) stage.hidden = false;
    if (useBtn) useBtn.disabled = false;
    const meta = $('#canvas-meta');
    if (meta) meta.textContent = `${TYPE_LABEL[art.type]} · this device`;
    bindEditor(art);
  }

  function init() {
    load();
    const root = $('#artifact-canvas');
    if (!root) return;
    root.hidden = !isOpen();
    syncCanvasMode();
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', syncCanvasMode);
    }
    $$('[data-canvas-toggle]').forEach((b) => b.addEventListener('click', toggleCanvas));

    const newBtn = $('[data-canvas-new]');
    const menu = $('#canvas-new-menu');
    const syncMenuExpanded = () => { if (newBtn && menu) newBtn.setAttribute('aria-expanded', String(!menu.hidden)); };
    if (newBtn && menu) {
      newBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        menu.hidden = !menu.hidden;
        syncMenuExpanded();
      });
      menu.querySelectorAll('[data-create-type]').forEach((b) => {
        b.addEventListener('click', () => {
          menu.hidden = true;
          syncMenuExpanded();
          createArtifact(b.dataset.createType);
        });
      });
    }

    $$('[data-create-type]').forEach((b) => {
      if (b.closest('#canvas-new-menu')) return;
      b.addEventListener('click', () => createArtifact(b.dataset.createType));
    });

    $('[data-canvas-use]')?.addEventListener('click', useInChat);
    $('[data-canvas-close]')?.addEventListener('click', closeCanvas);
    // The first-run sample note lives in the canvas empty state — one link,
    // never a card inside the message stream.
    $('[data-sample-note]')?.addEventListener('click', () => {
      createArtifact('doc', {
        title: SAMPLE.title,
        body: SAMPLE.bullets.map((b) => '- ' + b).join('\n'),
        source: 'first-run',
      });
      emit('first_run_click', { action: 'open-sample' });
      window.dispatchEvent(new CustomEvent('juwel:first-run-interacted', { detail: { action: 'open-sample' } }));
    });
    $('#canvas-close')?.addEventListener('click', closeCanvas);

    $$('.canvas-type-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        const art = active();
        if (art && art.type === tab.dataset.type) return;
        createArtifact(tab.dataset.type);
      });
    });

    document.addEventListener('click', (e) => {
      if (!menu || menu.hidden) return;
      if (!e.target.closest('#canvas-new-menu') && !e.target.closest('[data-canvas-new]')) { menu.hidden = true; syncMenuExpanded(); }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !isOpen()) return;
      const sheet = $('#assistant-sheet');
      if (sheet && !sheet.hidden) return;
      closeCanvas();
    });

    window.JuwelCanvas = {
      open: openCanvas,
      close: closeCanvas,
      toggle: toggleCanvas,
      create: createArtifact,
      useInChat,
      getState: () => JSON.parse(JSON.stringify(state)),
      storageKey: STORAGE,
    };
    render();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
