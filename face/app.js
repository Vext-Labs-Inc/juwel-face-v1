'use strict';

// Telemetry: the original page loaded a third-party analytics snippet here.
// It is removed from this release; the later window.posthog?.capture?.() calls
// are no-ops when no analytics library is present.

const $ = (selector) => document.querySelector(selector);
const HISTORY_KEY = 'juwel.face.conversations.v1';
const CURRENT_KEY = 'juwel.face.current.v1';
const state = { session: null, chats: [], current: null, request: null, storageAvailable: true, note: null, lastRequest: null, firstReplyEmitted: false, serverSessions: null, renderedChat: undefined, renderedCount: 0 };
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
};
const id = () => crypto.randomUUID();
const currentChat = () => state.chats.find((chat) => chat.id === state.current);
const announce = (text) => { $('#announcement').textContent = text; };

function validMessage(message) {
  return message && ['user', 'assistant'].includes(message.role) && typeof message.content === 'string' && message.content.length > 0 && message.content.length <= 50000;
}
function deliveryLabel(delivery) {
  if (delivery === 'sending') return 'Sending';
  if (delivery === 'delivered') return 'Delivered';
  if (delivery === 'failed') return 'Failed';
  return '';
}
/* Delivery is in-memory only. Every localStorage write drops it, and load
   keeps role + content so a reload cannot revive a stale Sending.
   gem is the public label from the wire. Persist and render share one
   allowlist. Anything else, including a slug, is dropped on save and load. */
const GEM_LABEL = /^[A-Za-z][A-Za-z0-9 ._-]{0,31}$/;
function persistableGem(value) {
  if (typeof value !== 'string' || value.length === 0 || value === 'unreported') return '';
  if (!GEM_LABEL.test(value)) return '';
  return value;
}
function gemFromWire(source) {
  if (!source || typeof source !== 'object') return '';
  const served = source.model_served;
  if (typeof served === 'string' && served.length > 0 && served !== 'unreported') return persistableGem(served);
  return persistableGem(source.model_requested);
}
function assistantTurn(content, gem) {
  const message = { role: 'assistant', content, at: Date.now() };
  const safe = persistableGem(gem);
  if (safe) message.gem = safe;
  return message;
}
function storedMessage(message) {
  const record = { role: message.role, content: message.content };
  const gem = persistableGem(message.gem);
  if (gem) record.gem = gem;
  if (Number.isFinite(message.at)) record.at = message.at;
  return record;
}
function stripDelivery(value) {
  if (Array.isArray(value)) return value.map(stripDelivery);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) {
      if (key === 'delivery') continue;
      if (key === 'gem') {
        const gem = persistableGem(value.gem);
        if (gem) out.gem = gem;
        continue;
      }
      if (key === 'at' && !Number.isFinite(value[key])) continue;
      out[key] = stripDelivery(value[key]);
    }
    return out;
  }
  return value;
}
function userTurn(chat, request) {
  if (!chat) return null;
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    const message = chat.messages[i];
    if (message.role !== 'user') continue;
    if (request && request.draft != null && message.content !== request.draft) continue;
    return message;
  }
  return null;
}
function setDelivery(message, delivery) {
  if (!message || message.role !== 'user') return;
  if (message.delivery === 'delivered' && delivery !== 'delivered') return;
  message.delivery = delivery;
}
function clearDelivery(message) {
  if (message) delete message.delivery;
}
/* Failed only when nothing arrived: no SSE frame and no HTTP 200.
   A 200 that is not a valid reply clears the row instead of stamping Failed.
   Stop and the watchdog do not use this. They treat a frame or HTTP 200 as accepted. */
function closeDelivery(chat, request) {
  if (request && request.sawFrame) return;
  const message = userTurn(chat, request);
  if (request && request.httpStatus === 200) clearDelivery(message);
  else setDelivery(message, 'failed');
}
function returnDraft(chat, request) {
  if (!request || request.draft == null) return;
  const last = chat.messages.at(-1);
  if (last?.role === 'user' && last.content === request.draft) {
    chat.messages.pop();
    chat.updated = Date.now();
    saveHistory();
  }
  if (!$('#message').value.trim()) {
    $('#message').value = request.draft;
    resizeComposer();
  }
}
const PLACEHOLDER_REPLY = 'I couldn’t get a reply just now. Your message is ready to try again.';
const turnKeys = new WeakMap();
function turnAccepted(request) {
  return !!(request && (request.sawFrame || request.httpStatus === 200));
}
function isLastUser(messages, message) {
  if (!messages || !message) return false;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== 'user') continue;
    return messages[i] === message;
  }
  return false;
}
function bindTurnKey(message, key) {
  if (message && key) turnKeys.set(message, key);
}
function ensureRegenerate(chat, request) {
  if (!chat || request?.sawText) return;
  if (chat.messages.at(-1)?.role === 'assistant') return;
  chat.messages.push({ role: 'assistant', content: PLACEHOLDER_REPLY, at: Date.now() });
  chat.updated = Date.now();
  saveHistory();
}
function quietNote(request, text) {
  const note = { text, retry: !request.sawFrame };
  if (request.httpStatus === 200) note.retry = false;
  return note;
}
function loadHistory() {
  try {
    const saved = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    if (Array.isArray(saved)) state.chats = saved.filter((chat) => chat && typeof chat.id === 'string' && Array.isArray(chat.messages) && chat.messages.every(validMessage)).map((chat) => ({ id: chat.id, messages: chat.messages.map(storedMessage), updated: Number(chat.updated) || 0 }));
    const selected = localStorage.getItem(CURRENT_KEY);
    if (state.chats.some((chat) => chat.id === selected)) state.current = selected;
  } catch { storageUnavailable(); }
}
function storageUnavailable() {
  state.storageAvailable = false;
  $('#storage-notice').textContent = 'History can’t be saved in this browser; keep this page open to keep this conversation.';
  $('#storage-notice').hidden = false;
  $('#storage-detail').textContent = 'Browser storage is unavailable, so conversations in this page end when it is closed or reloaded.';
  $('#storage-detail').hidden = false;
}
function saveHistory() {
  if (!state.storageAvailable) return;
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(stripDelivery(state.chats)));
    if (state.current) localStorage.setItem(CURRENT_KEY, state.current);
    else localStorage.removeItem(CURRENT_KEY);
  } catch { storageUnavailable(); }
}
function setCurrent(chatId) {
  state.current = chatId;
  state.note = null;
  state.lastRequest = null;
  saveHistory();
  renderConversation();
}
function newConversation() {
  stopRequest(false);
  setCurrent(null);
  $('#message').value = '';
  resizeComposer();
  $('#history-dialog').close();
  $('#message').focus();
  window.scrollTo({ top: 0, behavior: 'auto' });
  announce('New conversation.');
}
function updateSendButton() {
  const busy = !!state.request;
  const send = $('#send');
  send.disabled = !busy && (!$('#message').value.trim() || !state.session);
  // Pending → the button visibly becomes a Stop control (square icon + "Stop"
  // label + pill style), so aborting a reply is intentional, never accidental.
  send.classList.toggle('is-stop', busy);
  send.setAttribute('aria-label', busy ? 'Stop response' : 'Send message');
  $('#send-icon').toggleAttribute('hidden', busy);
  $('#stop-icon').toggleAttribute('hidden', !busy);
  $('#send-label')?.toggleAttribute('hidden', !busy);
}
function resizeComposer() {
  const input = $('#message');
  input.style.height = 'auto';
  // Auto-grow to 8 lines, then the textarea scrolls internally.
  const line = parseFloat(getComputedStyle(input).lineHeight) || 22;
  const pad = parseFloat(getComputedStyle(input).paddingTop) + parseFloat(getComputedStyle(input).paddingBottom) || 0;
  input.style.height = `${Math.min(input.scrollHeight, line * 8 + pad)}px`;
  updateSendButton();
}
const SVG_NS = 'http://www.w3.org/2000/svg';
function actionIcon(paths) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}
const COPY_ICON = ['M9 9h11v11H9z', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'];
const RETRY_ICON = ['M3 12a9 9 0 1 0 3-6.7L3 8', 'M3 3v5h5'];
const SPEAK_ICON = ['M11 5 6 9H2v6h4l5 4V5z', 'M15.54 8.46a5 5 0 0 1 0 7.07'];
const SPEAK_UNAVAILABLE = 'Voice is not available in this build.';

function timeText(at) {
  return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
function siblingTime(bubble) {
  const scope = bubble.parentElement;
  if (!scope) return null;
  return [...scope.children].find((node) => node.classList && node.classList.contains('message-time')) || null;
}
/* A numeric `at` toggles one time line from `control`. User text is the
   control. An assistant reply uses a separate button so a markdown link
   is never nested inside role=button. History without `at` stays plain. */
function bindBubbleTime(control, bubble, message) {
  bubble.classList.add('ph-no-capture');
  control.classList.add('ph-no-capture');
  if (!Number.isFinite(message.at)) return;
  if (control.tagName !== 'BUTTON') {
    control.tabIndex = 0;
    control.setAttribute('role', 'button');
  }
  control.setAttribute('aria-expanded', 'false');
  let keyed = false;
  const apply = () => {
    const open = control.getAttribute('aria-expanded') === 'true';
    const existing = siblingTime(bubble);
    if (open) {
      if (existing) existing.remove();
      control.setAttribute('aria-expanded', 'false');
      return;
    }
    if (existing) existing.remove();
    const line = el('p', 'message-time ph-no-capture', timeText(message.at));
    bubble.parentElement.insertBefore(line, bubble.nextSibling);
    control.setAttribute('aria-expanded', 'true');
  };
  control.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    keyed = true;
    apply();
  });
  control.addEventListener('click', (event) => {
    if (keyed) { keyed = false; return; }
    if (event.target !== control && event.target.closest && event.target.closest('a, button')) return;
    apply();
  });
}
function assistantTimeControl(main, content, message) {
  content.classList.add('ph-no-capture');
  if (!Number.isFinite(message.at)) return;
  const toggle = el('button', 'message-time-toggle', 'Time');
  toggle.type = 'button';
  toggle.setAttribute('aria-label', 'Show the time');
  main.append(toggle);
  bindBubbleTime(toggle, content, message);
}

function copyText(text, button) {
  try {
    const done = () => {
      button.classList.add('copied');
      setTimeout(() => button.classList.remove('copied'), 1400);
    };
    const write = navigator.clipboard?.writeText?.(text);
    if (write) write.then(done, () => {});
  } catch {}
}

/* Honest line above the composer when this build has no speak(). Playback
   status stays in voice.js. aria-pressed covers the speak() call only. */
function showSpeakUnavailable() {
  const column = document.querySelector('.composer-column');
  const composer = document.getElementById('composer');
  let line = document.getElementById('speak-status');
  if (!line && column && composer) {
    line = el('p', 'voice-status ph-no-capture');
    line.id = 'speak-status';
    line.setAttribute('role', 'status');
    column.insertBefore(line, composer);
  } else if (line) line.classList.add('ph-no-capture');
  if (line) {
    line.textContent = SPEAK_UNAVAILABLE;
    line.hidden = false;
  }
  announce(SPEAK_UNAVAILABLE);
}
function releaseSpeak(button) {
  button.dataset.speakPending = '0';
  button.disabled = false;
  button.setAttribute('aria-pressed', 'false');
}
function speakReply(button, content) {
  if (button.dataset.speakPending === '1') return;
  const speak = window.JuwelVoice && window.JuwelVoice.speak;
  if (typeof speak !== 'function') {
    showSpeakUnavailable();
    return;
  }
  const text = content ? content.textContent : '';
  button.dataset.speakPending = '1';
  button.setAttribute('aria-pressed', 'true');
  button.disabled = true;
  let pending;
  try {
    pending = speak(text);
  } catch {
    showSpeakUnavailable();
    releaseSpeak(button);
    return;
  }
  Promise.resolve(pending).then(() => releaseSpeak(button), () => releaseSpeak(button));
}
function speakButton(content) {
  const button = el('button', 'message-action ph-no-capture');
  button.type = 'button';
  button.setAttribute('aria-label', 'Speak reply');
  button.title = 'Speak';
  button.setAttribute('aria-pressed', 'false');
  button.append(actionIcon(SPEAK_ICON));
  button.addEventListener('click', () => speakReply(button, content));
  return button;
}

function assistantShell() {
  const article = el('article', 'message message-assistant');
  article.setAttribute('aria-label', 'JUWEL');
  const mark = el('img');
  mark.src = '/face/assets/juwel-mark.svg'; mark.alt = '';
  const main = el('div', 'message-main');
  const content = el('div', 'message-content');
  main.append(content);
  article.append(mark, main);
  return { article, content, main };
}
function gemChip(gem) {
  const label = persistableGem(gem);
  if (!label || label.toLowerCase() === 'juwel') return null;
  const chip = document.createElement('span');
  chip.className = 'message-gem ph-no-capture';
  chip.textContent = label;
  chip.setAttribute('aria-label', 'Answered by ' + label);
  return chip;
}

function renderAssistantContent(content, text) {
  content.replaceChildren();
  if (window.JuwelMarkdown) content.append(window.JuwelMarkdown.render(text));
  else content.textContent = text;
}

function renderConversation() {
  const chat = currentChat();
  const messages = chat?.messages || [];
  // Newly arrived messages get a one-shot enter transition; re-renders of the
  // same chat and history switches never replay it.
  const animateFrom = state.renderedChat === state.current ? state.renderedCount : messages.length;
  const conversation = $('#conversation');
  conversation.replaceChildren();
  $('#greeting').hidden = messages.length > 0;
  conversation.hidden = messages.length === 0;
  messages.forEach((message, index) => {
    const enter = index >= animateFrom ? ' message-enter' : '';
    const grouped = index > 0 && messages[index - 1].role === message.role ? ' message-grouped' : '';
    if (message.role === 'assistant') {
      const { article, content, main } = assistantShell();
      if (enter) article.classList.add('message-enter');
      if (grouped) article.classList.add('message-grouped');
      renderAssistantContent(content, message.content);
      assistantTimeControl(main, content, message);
      const chip = gemChip(message.gem);
      if (chip) main.append(chip);
      // Hover/focus-only affordances: Copy on every reply, Retry on the last.
      const actions = el('div', 'message-actions');
      const copy = el('button', 'message-action');
      copy.type = 'button';
      copy.setAttribute('aria-label', 'Copy reply');
      copy.title = 'Copy';
      copy.append(actionIcon(COPY_ICON));
      copy.addEventListener('click', () => copyText(message.content, copy));
      actions.append(copy);
      if (message.content.trim() && content.textContent.trim()) actions.append(speakButton(content));
      if (index === messages.length - 1 && !state.request) {
        const retry = el('button', 'message-action');
        retry.type = 'button';
        retry.setAttribute('aria-label', 'Retry reply');
        retry.title = 'Retry';
        retry.append(actionIcon(RETRY_ICON));
        retry.addEventListener('click', () => regenerateReply());
        actions.append(retry);
      }
      main.append(actions);
      conversation.append(article);
      return;
    }
    const article = el('article', `message message-${message.role}${enter}${grouped}`);
    article.setAttribute('aria-label', 'You');
    const bubble = el('div', 'message-content', message.content);
    article.append(bubble);
    bindBubbleTime(bubble, bubble, message);
    if (message.delivery) article.append(deliveryRow(message, messages));
    conversation.append(article);
  });
  state.renderedChat = state.current;
  state.renderedCount = messages.length;
  // A reply streaming into this chat keeps its live element across re-renders.
  if (state.request && state.request.chatId === state.current && state.request.streamEl) {
    conversation.append(state.request.streamEl);
  }
  const note = $('#request-note');
  note.replaceChildren();
  note.hidden = !state.note;
  if (state.note) {
    note.append(el('span', '', state.note.text));
    if (state.note.retry && !conversation.querySelector('.message-delivery-retry')) {
      const retry = el('button', 'retry-link', 'Try again');
      retry.type = 'button';
      retry.addEventListener('click', retryResponse);
      note.append(retry);
    }
  }
  updateSendButton();
}
function deliveryRetryButton(message) {
  const retry = el('button', 'message-delivery-retry', 'Retry');
  retry.type = 'button';
  retry.setAttribute('aria-label', 'Retry sending message');
  retry.disabled = !!state.request;
  retry.addEventListener('click', () => retryFailedDelivery(message));
  return retry;
}
function deliveryRow(message, messages) {
  const row = el('div', 'message-delivery');
  row.setAttribute('aria-live', 'polite');
  row.append(el('span', 'message-delivery-text', deliveryLabel(message.delivery)));
  if (message.delivery === 'failed' && isLastUser(messages, message)) row.append(deliveryRetryButton(message));
  return row;
}
function paintUserDelivery(message) {
  if (!message) return;
  const articles = document.querySelectorAll('#conversation .message-user');
  const article = articles[articles.length - 1];
  if (!article) return;
  const content = article.querySelector('.message-content');
  if (!content || content.textContent !== message.content) return;
  const row = article.querySelector('.message-delivery');
  if (!message.delivery) {
    if (row) row.remove();
    return;
  }
  if (!row) {
    article.append(deliveryRow(message, currentChat()?.messages));
    return;
  }
  const text = row.querySelector('.message-delivery-text');
  if (text) text.textContent = deliveryLabel(message.delivery);
  const button = row.querySelector('.message-delivery-retry');
  if (message.delivery === 'failed' && isLastUser(currentChat()?.messages, message)) {
    if (button) button.disabled = !!state.request;
    else row.append(deliveryRetryButton(message));
  } else if (button) button.remove();
}
function retryFailedDelivery(message) {
  if (!state.session || state.request || !message || message.delivery !== 'failed') return;
  const chat = currentChat();
  if (!chat || !chat.messages.includes(message) || !isLastUser(chat.messages, message)) return;
  const key = turnKeys.get(message);
  if (!key) return;
  requestResponse(chat, key);
}
// Account-backed history (P5): signed-in users read the server session list
// from GET /api/sessions; guests and any fetch failure keep the local list.
async function loadServerSessions() {
  if (!window.JuwelAccount) return null;
  try {
    const r = await fetch('/api/sessions', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!r.ok) return null;
    const d = await r.json();
    return d && Array.isArray(d.sessions) ? d.sessions : null;
  } catch { return null; }
}
async function resumeServerSession(sid) {
  try {
    const r = await fetch('/api/sessions?action=get&id=' + encodeURIComponent(sid), { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error('load failed');
    const d = await r.json();
    // role + content only. A server transcript has no client `at`, and one is never invented.
    const messages = (((d || {}).session || {}).messages || []).filter(validMessage).map((m) => ({ role: m.role, content: m.content }));
    if (!messages.length) throw new Error('empty transcript');
    const chatId = 'srv_' + sid;
    let chat = state.chats.find((c) => c.id === chatId);
    if (!chat) { chat = { id: chatId, server_id: sid, messages: [], updated: 0 }; state.chats.push(chat); }
    chat.messages = messages;
    chat.updated = Date.now();
    stopRequest(false);
    setCurrent(chatId);
    $('#history-dialog').close();
    $('#message').value = '';
    resizeComposer();
    $('#message').focus();
    scrollToLatest();
  } catch {
    announce('Couldn’t load that conversation.');
  }
}
function exportTranscript() {
  const chat = currentChat();
  if (!chat || !chat.messages.length) return;
  const lines = ['# JUWEL conversation', '', `Exported ${new Date().toISOString()}`, ''];
  for (const m of chat.messages) lines.push(m.role === 'user' ? '**You:**' : '**JUWEL:**', '', m.content, '');
  try {
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `juwel-conversation-${new Date().toISOString().slice(0, 10)}.md`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    announce('Conversation downloaded.');
  } catch { announce('Couldn’t download the conversation.'); }
}
function renderHistory() {
  const list = $('#history-list');
  list.replaceChildren();
  const exportBtn = $('#history-export');
  if (exportBtn) exportBtn.disabled = !(currentChat()?.messages.length);
  const footnote = $('#history-footnote');
  const server = window.JuwelAccount && Array.isArray(state.serverSessions) ? state.serverSessions : null;
  if (footnote) footnote.textContent = server ? 'Saved to your account.' : 'Saved in this browser.';
  // While the account list is in flight, skeleton rows hold the space — the
  // dialog never pops empty→full. A failed fetch clears the flag and the
  // local list renders instead (honest, never a spinner that lies).
  if (window.JuwelAccount && !server && state.serverSessionsPending) {
    for (let i = 0; i < 3; i++) {
      const row = el('div', 'history-skeleton');
      row.setAttribute('aria-hidden', 'true');
      row.append(el('span', 'skel-line'), el('span', 'skel-line'));
      list.append(row);
    }
    return;
  }
  if (server) {
    const sessions = server.filter((s) => s && typeof s.id === 'string');
    if (!sessions.length) list.append(el('p', 'history-empty', 'Your conversations will appear here.'));
    for (const s of sessions) {
      const button = el('button', 'history-item');
      button.type = 'button';
      if ('srv_' + s.id === state.current) button.setAttribute('aria-current', 'true');
      button.append(el('strong', '', String(s.title || 'Conversation').slice(0, 90)), el('span', '', String(s.preview || '').slice(0, 100)));
      button.addEventListener('click', () => resumeServerSession(s.id));
      list.append(button);
    }
    return;
  }
  const chats = [...state.chats].filter((chat) => chat.messages.length).sort((a, b) => b.updated - a.updated);
  if (!chats.length) list.append(el('p', 'history-empty', 'Your conversations will appear here.'));
  for (const chat of chats) {
    const first = chat.messages.find((message) => message.role === 'user')?.content || 'Conversation';
    const last = chat.messages.at(-1)?.content || '';
    const button = el('button', 'history-item');
    button.type = 'button';
    if (chat.id === state.current) button.setAttribute('aria-current', 'true');
    button.append(el('strong', '', first.replace(/\s+/g, ' ').slice(0, 90)), el('span', '', last.replace(/\s+/g, ' ').slice(0, 100)));
    button.addEventListener('click', () => {
      stopRequest(false);
      setCurrent(chat.id);
      $('#history-dialog').close();
      $('#message').value = '';
      resizeComposer();
      $('#message').focus();
      scrollToLatest();
    });
    list.append(button);
  }
}
function renderConnection() {
  const session = state.session;
  const preview = session?.mode === 'preview';
  const online = !!session;
  const label = online ? 'Online' : 'Offline';
  const pill = document.querySelector('.face-boot-pill');
  if (pill) {
    pill.dataset.online = String(online);
    pill.title = label;
    pill.setAttribute('aria-label', label);
    const status = pill.querySelector('.face-boot-label');
    if (status) status.textContent = label;
  }
  $('#connection-detail').textContent = !session ? 'The conversation connection is unavailable. Reconnect to try again.' : preview ? 'No language model is connected; replies are fixed examples of the conversation flow.' : 'Replies use an AI provider. No accounts are connected, and JUWEL cannot take actions for you here.';
  $('#provider-detail').hidden = !session?.provider_label;
  if (session?.provider_label) $('#provider-detail').textContent = preview ? `Connection: ${session.provider_label}.` : `Messages in this conversation are sent to the reply provider: ${session.provider_label}.`;
  $('#connection-retry').hidden = !!session;
  updateSendButton();
}
/* Face ↔ account bridge: face-session reports {plan, user} for a signed-in
   juwel_session. Pro/founding hides the meter pill and Upgrade; the account
   name replaces "Log in" and opens Settings (which carries Log out). */
function applyAccount(session) {
  const signedIn = !!(session && session.user && session.user.name);
  const pro = signedIn && session.plan === 'pro';
  window.JuwelAccount = signedIn ? { name: session.user.name, plan: session.plan } : null;
  window.JuwelFaceCsrf = session && typeof session.csrf_token === 'string' ? session.csrf_token : '';
  const loginBtn = document.getElementById('login-button');
  const accountBtn = document.getElementById('account-button');
  const upgradeBtn = document.getElementById('upgrade-button');
  if (loginBtn) loginBtn.hidden = signedIn;
  if (accountBtn) {
    accountBtn.hidden = !signedIn;
    if (signedIn) accountBtn.textContent = session.user.name;
  }
  if (upgradeBtn) upgradeBtn.hidden = pro;
  if (window.JuwelSyncUpgradeChrome) window.JuwelSyncUpgradeChrome();

  window.JuwelMeter?.setPaid?.(pro);
}
async function connect() {
  $('#connection-retry').disabled = true;
  try {
    const response = await fetch('/api/face-session', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error('Connection unavailable');
    const session = await response.json();
    if (!['connected', 'preview'].includes(session.mode) || typeof session.csrf_token !== 'string') throw new Error('Invalid session');
    state.session = session;
    window.JuwelMeter?.update(session.meter);
    applyAccount(session);
    // Prefetch the account session list so History opens ready when signed in.
    loadServerSessions().then((sessions) => { if (sessions) state.serverSessions = sessions; });
    if (state.note?.connection) { state.note = null; renderConversation(); }
  } catch {
    state.session = null;
    applyAccount(null);
    state.note = { text: 'The conversation couldn’t connect. Open About to reconnect.', connection: true };
    renderConversation();
  } finally {
    renderConnection();
    $('#connection-retry').disabled = false;
  }
}
function scrollToLatest() {
  requestAnimationFrame(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'auto' }));
}
function stopRequest(showNote = true) {
  if (!state.request) return;
  const request = state.request;
  clearTimeout(request.watchdog);
  const chat = state.chats.find((item) => item.id === request.chatId);
  // A frame or an HTTP 200 already accepted the turn: Delivered, and regenerate
  // is the only control. Otherwise Failed, and the bubble Retry is the only control.
  if (turnAccepted(request)) {
    setDelivery(userTurn(chat, request), 'delivered');
    if (!request.sawText) ensureRegenerate(chat, request);
  } else if (chat) setDelivery(userTurn(chat, request), 'failed');
  request.controller.abort();
  state.request = null;
  try { window.JuwelIdentity && JuwelIdentity.setWorking(false); } catch {}
  if (showNote) state.note = { text: 'Stopped waiting for the response.', retry: false };
  renderConversation();
  if (showNote) announce('Stopped waiting for the response.');
}
async function requestResponse(chat, requestId) {
  if (!state.session || state.request) return;
  const request = { controller: new AbortController(), chatId: chat.id, id: requestId, watchdog: null, t0: performance.now() };
  state.request = request;
  try { window.JuwelIdentity && JuwelIdentity.setWorking(true); } catch {}
  state.note = null;
  state.lastRequest = { chatId: chat.id, id: requestId };
  request.draft = chat.messages.at(-1)?.role === 'user' ? chat.messages.at(-1).content : null;
  const turn = userTurn(chat, request);
  bindTurnKey(turn, requestId);
  if (turn && turn.delivery !== 'delivered') setDelivery(turn, 'sending');
  renderConversation();
  // The assistant element lands immediately with a pulsing-dots indicator,
  // replaced by the first streamed token — the cold first-byte gap reads as
  // working, never hung.
  const pending = assistantShell();
  pending.article.classList.add('message-enter');
  const dots = el('span', 'pending-dots');
  dots.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 3; i++) dots.append(el('i'));
  pending.content.append(dots);
  request.pendingEl = pending;
  request.streamEl = pending.article;
  const conversationEl = $('#conversation');
  conversationEl.hidden = false;
  $('#greeting').hidden = true;
  conversationEl.append(pending.article);
  announce('JUWEL is replying.');
  scrollToLatest();
  // A reply that never lands must not hold the composer hostage:
  // abort the in-flight request, restore state, and say what happened.
  request.watchdog = setTimeout(() => {
    if (state.request !== request) return;
    state.request = null;
    request.controller.abort();
    try { window.JuwelIdentity && JuwelIdentity.setWorking(false); } catch {}
    if (turnAccepted(request)) {
      // Accepted and metered. Keep Delivered. Regenerate lives on the assistant
      // turn; never add a user Retry beside it.
      setDelivery(userTurn(chat, request), 'delivered');
      if (!request.sawText) ensureRegenerate(chat, request);
      state.note = null;
    } else {
      setDelivery(userTurn(chat, request), 'failed');
      state.lastRequest = null;
      state.note = { text: 'The response didn’t arrive. Your message is still here.', retry: false };
      announce('I couldn’t get a reply just now. Your message is ready to try again.');
    }
    renderConnection();
    renderConversation();
    scrollToLatest();
  }, 28000);
  try {
    const response = await fetch('/api/face-chat', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'X-CSRF-Token': state.session.csrf_token },
      body: JSON.stringify({ messages: chat.messages.map(({ role, content }) => ({ role, content })), idempotency_key: requestId, stream: true }),
      signal: request.controller.signal,
    });
    request.httpStatus = response.status;
    if ((response.headers.get('content-type') || '').includes('text/event-stream')) {
      await consumeStream(response, request, chat);
      return;
    }
    let result = {};
    try { result = await response.json(); } catch { result = {}; }
    // A 401 is never billed. Reconnect, keep the bubble, and let Retry send
    // the same turn once the session is back.
    if (response.status === 401) {
      if (state.request !== request) return;
      setDelivery(userTurn(chat, request), 'failed');
      state.session = null;
      connect();
      return;
    }
    const code = typeof result.error === 'string' ? result.error : (typeof result.code === 'string' ? result.code : '');
    const spoken = typeof result.message === 'string' && result.message.trim()
      ? result.message.trim()
      : (response.status === 409
        ? 'That send conflicted. Your message is still here.'
        : 'That message couldn’t be sent. Edit it and send again.');
    /* A 400 is an edit-and-return only for a refusal of the text itself.
       Protocol 400s (INPUT_INVALID, MODEL_UNKNOWN, …) fall through. */
    if (response.status === 400 && ['PROMPT_INJECTION_SUSPECTED', 'MESSAGE_INVALID', 'MESSAGES_INVALID', 'MESSAGE_ORDER_INVALID', 'CONTEXT_LIMIT', 'BODY_TOO_LARGE'].includes(code)) {
      if (state.request !== request) return;
      returnDraft(chat, request);
      state.note = { text: spoken, retry: false };
      return;
    }
    if (response.status === 409) {
      if (state.request !== request) return;
      const message = userTurn(chat, request);
      setDelivery(message, 'failed');
      if (code !== 'REPLY_IN_PROGRESS') bindTurnKey(message, id());
      state.note = { text: spoken, retry: false };
      return;
    }
    if (response.status === 402 && result.gated) {
      if (state.request !== request) return;
      window.JuwelMeter?.update(result.meter);
      window.JuwelMeter?.gate();
      // The gate refused the send — hand the draft back so the typed text
      // survives the paywall sheet closing. The bubble is gone, so there is
      // no delivery row and no Failed stamp.
      returnDraft(chat, request);
      return;
    }
    if (response.status === 402) {
      if (state.request !== request) return;
      returnDraft(chat, request);
      return;
    }
    /* Operator kill switch (m2a-kill-switch-chat-mcp-face): the typed
       refusal must surface as its own copy — a Failed stamp plus the door's
       message — never a fabricated success bubble and never the generic
       "response didn't arrive" note. */
    if (response.status === 503 && (code === 'FACE_CHAT_KILLSWITCH' || code === 'FACE_CHAT_CONTROL_UNAVAILABLE')) {
      if (state.request !== request) return;
      setDelivery(userTurn(chat, request), 'failed');
      state.note = { text: spoken, retry: false };
      return;
    }
    if (!response.ok || !validMessage(result.message) || result.message.role !== 'assistant' || !['connected', 'preview'].includes(result.mode)) throw new Error('Response unavailable');
    if (state.request !== request) return;
    setDelivery(userTurn(chat, request), 'delivered');
    state.session.mode = result.mode;
    window.JuwelMeter?.update(result.meter);
    chat.messages.push(assistantTurn(result.message.content, gemFromWire(result)));
    chat.updated = Date.now();
    saveHistory();
    state.lastRequest = null;
    announce(`JUWEL: ${result.message.content}`);
    if (!state.firstReplyEmitted) {
      state.firstReplyEmitted = true;
      try { window.juwelEmit?.('first_reply_landed', { latency_ms: Math.round(performance.now() - request.t0), mode: result.mode }); } catch {}
    }
  } catch (error) {
    if (state.request !== request || error.name === 'AbortError') return;
    closeDelivery(chat, request);
    state.note = quietNote(request, 'The response didn’t arrive. Your message is still here.');
    announce(state.note.retry
      ? 'The response didn’t arrive. You can try again.'
      : 'The response didn’t arrive. Your message is still here.');
  } finally {
    if (state.request === request) {
      clearTimeout(request.watchdog);
      state.request = null;
      try { window.JuwelIdentity && JuwelIdentity.setWorking(false); } catch {}
      renderConnection();
      renderConversation();
      scrollToLatest();
    }
  }
}
// Reads the SSE reply stream into a live assistant element: deltas append as
// text (a blinking cursor marks the tail), autoscroll only sticks while the
// user is already at the bottom. Abort keeps the partial text; a mid-stream
// upstream failure keeps the partial and offers Try again.
async function consumeStream(response, request, chat) {
  const conversation = $('#conversation');
  // Reuse the pending assistant element from requestResponse when present —
  // its dots stay until the first delta swaps in text + cursor.
  const shell = request.pendingEl || assistantShell();
  request.pendingEl = null;
  const { article, content } = shell;
  const textNode = document.createTextNode('');
  const cursor = el('span', 'stream-cursor');
  cursor.setAttribute('aria-hidden', 'true');
  let streaming = false;
  request.streamEl = article;
  $('#greeting').hidden = true;
  conversation.hidden = false;
  if (!article.parentNode) conversation.append(article);
  scrollToLatest();
  let text = '';
  let meter = null;
  let interrupted = false;
  const nearBottom = () => window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 48;
  try {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let cut;
      while ((cut = buf.indexOf('\n\n')) !== -1) {
        const frame = buf.slice(0, cut);
        buf = buf.slice(cut + 2);
        for (const line of frame.split('\n')) {
          if (!line.startsWith('data:')) continue;
          let event;
          try { event = JSON.parse(line.slice(5)); } catch { continue; }
          // Delivered on the first parsed SSE JSON frame, including a frame
          // that carries no text delta.
          if (!request.sawFrame) {
            request.sawFrame = true;
            setDelivery(userTurn(chat, request), 'delivered');
            paintUserDelivery(userTurn(chat, request));
          }
          if (typeof event.delta === 'string') {
            if (event.delta.trim()) request.sawText = true;
            const stick = nearBottom();
            if (!streaming) {
              streaming = true;
              content.replaceChildren(textNode, cursor);
            }
            text += event.delta;
            textNode.nodeValue = text;
            if (stick) scrollToLatest();
          } else if (event.done) {
            meter = event.meter || null;
            request.gem = gemFromWire(event);
          } else if (event.error) {
            interrupted = true;
          }
        }
      }
      if (interrupted) break;
    }
  } catch (error) {
    if (error.name !== 'AbortError') interrupted = true;
  }
  request.streamEl = null;
  if (request.controller.signal.aborted) {
    if (text.trim()) {
      chat.messages.push({ role: 'assistant', content: text, at: Date.now() });
      chat.updated = Date.now();
      saveHistory();
    }
    renderConversation();
    return;
  }
  if (interrupted) {
    if (state.request !== request) return;
    if (turnAccepted(request)) setDelivery(userTurn(chat, request), 'delivered');
    else setDelivery(userTurn(chat, request), 'failed');
    if (text.trim()) {
      chat.messages.push({ role: 'assistant', content: text, at: Date.now() });
      chat.updated = Date.now();
      saveHistory();
    } else if (turnAccepted(request)) ensureRegenerate(chat, request);
    state.lastRequest = { chatId: chat.id, id: request.id };
    state.note = quietNote(request, 'The reply was cut off. Try again.');
    announce('The reply was cut off. You can try again.');
    renderConversation();
    return;
  }
  if (state.request !== request) return;
  if (!text.trim()) {
    if (turnAccepted(request)) {
      setDelivery(userTurn(chat, request), 'delivered');
      ensureRegenerate(chat, request);
    } else setDelivery(userTurn(chat, request), 'failed');
    state.note = quietNote(request, 'The response didn’t arrive. Your message is still here.');
    renderConversation();
    return;
  }
  if (meter) window.JuwelMeter?.update(meter);
  chat.messages.push(assistantTurn(text, request.gem));
  chat.updated = Date.now();
  saveHistory();
  state.lastRequest = null;
  announce(`JUWEL: ${text}`);
  if (!state.firstReplyEmitted) {
    state.firstReplyEmitted = true;
    try { window.juwelEmit?.('first_reply_landed', { latency_ms: Math.round(performance.now() - request.t0), mode: state.session.mode }); } catch {}
  }
  renderConversation();
}
function retryResponse() {
  const chat = currentChat();
  if (!chat || state.request) return;
  requestResponse(chat, state.lastRequest?.chatId === chat.id ? state.lastRequest.id : id());
}
function regenerateReply() {
  const chat = currentChat();
  if (!chat || state.request) return;
  if (chat.messages.at(-1)?.role !== 'assistant') return;
  chat.messages.pop();
  chat.updated = Date.now();
  saveHistory();
  renderConversation();
  requestResponse(chat, id());
}
let busyHintTimer = null;
function showBusyHint() {
  const host = $('.composer-underneath');
  if (!host) return;
  let hint = $('#composer-hint');
  if (!hint) {
    hint = el('span', 'composer-hint');
    hint.id = 'composer-hint';
    host.prepend(hint);
  }
  hint.textContent = 'Stop the reply to send a new message.';
  hint.hidden = false;
  clearTimeout(busyHintTimer);
  busyHintTimer = setTimeout(() => { hint.hidden = true; }, 2000);
}
function sendMessage() {
  const drafting = $('#message').value.trim();
  if (state.request) {
    // "instead: …" during a reply supersedes it — stop quietly, then re-steer.
    if (/^instead:\s*\S/i.test(drafting)) stopRequest(false);
    else { stopRequest(); return; }
  }
  if (!drafting || !state.session) return;
  if (window.JuwelMeter?.state?.()?.gated) { window.JuwelMeter.gate(); return; }
  let chat = currentChat();
  if (!chat) {
    chat = { id: id(), messages: [], updated: Date.now() };
    state.chats.push(chat);
    state.current = chat.id;
  }
  // L1 steering: "instead: <text>" re-steers — drop the last reply and send the correction.
  const steer = /^instead:\s*/i.exec(drafting);
  const content = steer ? drafting.slice(steer[0].length).trim() : drafting;
  if (!content) return;
  if (steer && chat.messages.at(-1)?.role === 'assistant') {
    chat.messages.pop();
    announce('Redoing the last reply.');
  }
  chat.messages.push({ role: 'user', content, at: Date.now() });
  chat.updated = Date.now();
  saveHistory();
  $('#message').value = '';
  resizeComposer();
  $('#message').focus();
  requestResponse(chat, id());
}
$('#composer').addEventListener('submit', (event) => { event.preventDefault(); sendMessage(); });
$('#message').addEventListener('input', resizeComposer);
$('#message').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    // A reply is in flight: Enter alone doesn't cancel it — "instead:" does.
    // The typed text stays in the field; a 2s hint explains why nothing sent.
    if (state.request && !/^instead:\s*\S/i.test($('#message').value.trim())) {
      showBusyHint();
      return;
    }
    sendMessage();
  }
  if (event.key === 'Escape' && state.request) {
    event.preventDefault();
    stopRequest();
  }
});
$('#new-conversation').addEventListener('click', newConversation);
$('#history-new').addEventListener('click', newConversation);
$('#history-open').addEventListener('click', () => {
  renderHistory();
  $('#history-dialog').showModal();
  if (window.JuwelAccount) {
    state.serverSessionsPending = true;
    renderHistory();
    loadServerSessions().then((sessions) => {
      state.serverSessionsPending = false;
      if (sessions) state.serverSessions = sessions;
      if ($('#history-dialog').open) renderHistory();
    });
  }
});
$('#history-close').addEventListener('click', () => $('#history-dialog').close());
$('#history-export')?.addEventListener('click', exportTranscript);
$('#voice-mic').addEventListener('click', () => {
  if (window.JuwelVoice && typeof window.JuwelVoice.togglePTT === 'function') window.JuwelVoice.togglePTT();
});
/* Attach — a real file input, honest scope. The chat endpoint carries text
   only (no upload route exists), so a text file's contents are appended to
   the draft where she can read them before sending. Non-text files are
   refused by name; nothing is uploaded anywhere. */
const ATTACH_TEXT_RE = /\.(?:txt|text|md|markdown|csv|tsv|json|jsonl|log|xml|ya?ml|toml|ini|cfg|conf|diff|patch|sql|sh|bash|zsh|py|rb|js|mjs|cjs|ts|jsx|tsx|css|html?|java|c|h|cc|cpp|cxx|hpp|cs|go|rs|swift|kt|kts|scala|php|pl|pm|lua|r|jl|ex|exs|erl|hrl|hs|lhs|ml|mli|vim|el|clj|cljs|edn|proto|graphql|gql|svelte|vue|tex|bib|rst|adoc|org|env|gitignore|dockerignore|dockerfile|makefile|cmake|gradle|properties|plist|entitlements|modulemap|podspec|podfile|gemfile|gemspec|lock|sum|mod|work|ipynb|sln|csproj|fsproj|vcxproj|xcodeproj|pbxproj|storyboard|xib|strings|srt|vtt|ics|vcf|mbox|eml)$/i;
const ATTACH_BINARY_RE = /\.(?:png|jpe?g|gif|webp|avif|bmp|tiff?|heic|ico|pdf|zip|gz|tgz|bz2|xz|7z|rar|tar|mp3|m4a|mp4|m4v|mov|avi|mkv|wav|ogg|flac|webm|woff2?|ttf|otf|eot|bin|dat|exe|dll|so|dylib|dmg|pkg|iso|img|apk|ipa|sqlite3?|db|parquet|arrow|feather|h5|hdf5|npy|npz|pkl|onnx|safetensors|gguf|pt|pth|wasm)$/i;
let attachLine = null;
function attachSay(text) {
  const underneath = document.querySelector('.composer-underneath');
  if (underneath) {
    if (!attachLine) {
      attachLine = el('p', 'attach-status');
      attachLine.id = 'attach-status';
      attachLine.setAttribute('role', 'status');
      underneath.insertBefore(attachLine, underneath.firstChild);
    }
    attachLine.classList.add('ph-no-capture');
    attachLine.textContent = text;
    attachLine.hidden = false;
  }
  announce(text);
}
function attachFile(file, options) {
  const guardBusy = !!(options && options.guardBusy);
  const input = $('#message');
  const max = Number(input.maxLength) || 6000;
  // Text iff: a text/* MIME, a known text extension, or an extensionless file
  // that isn't a known binary. Known binaries are refused by name.
  const isText = /^text\//.test(file.type)
    || ATTACH_TEXT_RE.test(file.name)
    || (file.type === '' && !ATTACH_BINARY_RE.test(file.name));
  if (!isText) {
    attachSay(`Can’t attach ${file.name} — only text files can join a message right now.`);
    return Promise.resolve();
  }
  if (file.size === 0) {
    attachSay(`${file.name} is empty — nothing was added.`);
    return Promise.resolve();
  }
  // Read at most 64KB — a message holds ~6K chars, so the tail of a giant
  // file would be cut anyway.
  const slice = file.slice(0, 65536);
  const read = slice.text
    ? slice.text()
    : new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(slice);
      });
  return Promise.resolve(read).then((raw) => {
    // Paste and drop only. The Attach button does not pass guardBusy, so a
    // send that starts while that picker read is in flight still writes.
    if (guardBusy && state.request) {
      attachSay('A message is sending — nothing was added.');
      return;
    }
    const body = raw.replace(/\s+$/, '');
    if (!body) { attachSay(`${file.name} is empty — nothing was added.`); return; }
    const room = max - input.value.length;
    if (room <= 0) { attachSay('Your message is already full — make room before attaching.'); return; }
    const insert = (input.value ? '\n\n' : '') + body;
    if (insert.length > room) {
      input.value = (input.value + insert).slice(0, max);
      attachSay(`Added the start of ${file.name} — the rest didn’t fit in one message.`);
    } else {
      input.value += insert;
      attachSay(`Added ${file.name} to your message.`);
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
  }).catch(() => attachSay(`Couldn’t read ${file.name}.`));
}
$('#attach-button')?.addEventListener('click', () => $('#attach-input')?.click());
$('#attach-input')?.addEventListener('change', (event) => {
  const file = event.target.files && event.target.files[0];
  event.target.value = '';
  if (file) attachFile(file);
});
/* Paste and drop reuse attachFile. Photos and other binaries stay rejected
   on purpose until an upload route exists. Nothing is posted. */
function clipboardPlain(data) {
  if (!data || typeof data.getData !== 'function') return '';
  try { return data.getData('text/plain') || ''; }
  catch { return ''; }
}
function dragTypes(dataTransfer) {
  const types = dataTransfer && dataTransfer.types;
  if (!types || typeof types.length !== 'number') return [];
  return Array.from(types);
}
function isFileDrag(event) {
  return dragTypes(event.dataTransfer).includes('Files');
}
function ingestDroppedFiles(fileList) {
  const files = fileList && typeof fileList.length === 'number' ? Array.from(fileList) : [];
  if (!files.length) return;
  if (state.request) {
    attachSay('A message is sending — nothing was added.');
    return;
  }
  const extra = files.length > 1;
  Promise.resolve(attachFile(files[0], { guardBusy: true })).then(() => {
    if (!extra || state.request) return;
    const line = document.getElementById('attach-status');
    const prior = line && !line.hidden && line.textContent ? line.textContent : '';
    const note = 'Only the first file was added.';
    if (prior.includes(note)) return;
    attachSay(prior ? `${prior} ${note}` : note);
  });
}
function wireComposerFiles() {
  const area = document.querySelector('.composer-area');
  const message = $('#message');
  if (area) area.classList.add('ph-no-capture');
  const ringOn = () => area && area.classList.add('composer-drop-target');
  const ringOff = () => area && area.classList.remove('composer-drop-target');
  const stillInside = (event) => {
    const next = event.relatedTarget;
    return !!(area && next && area.contains(next));
  };
  if (area) {
    area.addEventListener('dragenter', (event) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      if (!stillInside(event)) ringOn();
    });
    area.addEventListener('dragover', (event) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      ringOn();
    });
    area.addEventListener('dragleave', (event) => {
      if (!isFileDrag(event)) return;
      if (stillInside(event)) return;
      ringOff();
    });
    area.addEventListener('drop', (event) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      ringOff();
      ingestDroppedFiles(event.dataTransfer && event.dataTransfer.files);
    });
    area.addEventListener('dragend', ringOff);
  }
  // A file drag that misses the composer must not navigate or attach.
  window.addEventListener('dragenter', (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
  });
  window.addEventListener('dragover', (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
  });
  window.addEventListener('drop', (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    ringOff();
  });
  window.addEventListener('dragend', ringOff);
  if (message) {
    message.addEventListener('paste', (event) => {
      const data = event.clipboardData;
      if (!data || !data.files || !data.files.length) return;
      if (clipboardPlain(data)) return;
      event.preventDefault();
      ingestDroppedFiles(data.files);
    });
  }
}
wireComposerFiles();
$('#about-close').addEventListener('click', () => $('#about-dialog').close());
$('#connection-retry').addEventListener('click', connect);
document.getElementById('login-button')?.addEventListener('click', () => {
  window.location.assign('/signin?next=%2F');
});
for (const dialog of [$('#about-dialog'), $('#history-dialog')]) {
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  });
}
loadHistory();
renderConversation();
resizeComposer();
connect();

// Canvas toggle is owned entirely by canvas.js (data-canvas-toggle binding).
// A second handler here double-toggles = dead button.
(function () {
  
/* Sparse chrome overflow (psh-overflow) — Settings / History / Canvas / secondary */
(function wireOverflow() {
  const btn = document.getElementById('overflow-button');
  const menu = document.getElementById('overflow-menu');
  if (!btn || !menu) return;
  const close = () => { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
  const open = () => { menu.hidden = false; btn.setAttribute('aria-expanded', 'true'); };
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (menu.hidden) open(); else close();
  });
  document.addEventListener('click', (e) => {
    if (!menu.hidden && !menu.contains(e.target) && e.target !== btn) close();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  menu.addEventListener('click', (e) => {
    const item = e.target.closest('[data-overflow-action]');
    if (!item) return;
    const action = item.getAttribute('data-overflow-action');
    close();
    if (action === 'new') document.getElementById('new-conversation')?.click();
    if (action === 'history') document.getElementById('history-open')?.click();
    // canvas / settings / upgrade: data-canvas-toggle / data-sheet handlers own them
  });
})();

// Checkout recovery: open Upgrade sheet when ?checkout=cancel|success (banner lives in upgradeView)
  try {
    const params = new URLSearchParams(location.search);
    const checkout = params.get('checkout');
    if (checkout === 'cancel' || checkout === 'success') {
      const upgradeBtn = document.querySelector('[data-sheet="upgrade"]');
      if (upgradeBtn) requestAnimationFrame(() => upgradeBtn.click());
    }
  } catch {}
})();

/* Self Innovate ship#1 instrument — Face keeps these hooks; do not strip */
(function innovateFaceAnalytics() {
  const emit = (name, props) => {
    const payload = Object.assign({ surface: 'chief_of_life_face' }, props || {});
    try { window.posthog?.capture?.(name, payload); } catch {}
    try { window.juwelAnalytics?.track?.(name, payload); } catch {}
  };
  // Shared funnel channel — first-run.js / canvas.js / onboarding.js emit the
  // first-run beats through this same wrapper.
  try { window.juwelEmit = emit; } catch {}
  try { emit('face_session_start', { path: location.pathname }); } catch {}
  const composer = document.getElementById('composer');
  if (composer && !composer.dataset.innovateHooked) {
    composer.dataset.innovateHooked = '1';
    composer.addEventListener('submit', () => {
      const len = (document.getElementById('message')?.value || '').trim().length;
      if (len) emit('chat_send', { length: len });
    }, true);
  }
  const _fetch = window.fetch.bind(window);
  if (!window.__innovateFetchHooked) {
    window.__innovateFetchHooked = true;
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const isChat = /\/api\/face-chat\b/.test(url) && (init?.method || 'GET').toUpperCase() === 'POST';
      try {
        const res = await _fetch(input, init);
        if (isChat) {
          if (res.ok) emit('chat_reply', { status: res.status });
          else emit('chat_send_fail', { status: res.status });
        }
        return res;
      } catch (err) {
        if (isChat) emit('chat_send_fail', { error: 'network' });
        throw err;
      }
    };
  }
})();
