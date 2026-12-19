'use strict';

/**
 * Voice client — `window.JuwelVoice` for the Face composer.
 *
 * togglePTT(): idle → getUserMedia → MediaRecorder → recording; press again →
 *   stop → POST /api/face-voice/stt → transcript lands in the composer textarea.
 *   The transcript is NEVER auto-sent — the user reviews the transcript first.
 * speak(text): POST /api/face-voice/tts → plays the returned wav blob.
 *
 * Honesty contract:
 *  - Every state is labeled truthfully: "Recording", "Transcribing", "Voice is
 *    warming up", "Microphone is off". No fake progress, no silent failure.
 *  - Upstream honest codes are surfaced: 503/COLD → "warming up"; 4xx audio
 *    errors → "couldn't hear that"; 401/403 → session refresh, then the truth.
 *  - No emoji, no invented latency numbers. STT takes seconds — the UI says so.
 */
(function () {
  const button = document.getElementById('voice-mic');
  const input = document.getElementById('message');
  const announcer = document.getElementById('announcement');
  if (!button || !input) return; // composer not on this page — honest no-op.

  const state = { mode: 'idle', recorder: null, stream: null, chunks: [], csrf: null, audio: null, stopTimer: 0 };
  const MAX_RECORD_MS = 90000;   // ~4 min of opus fits the 4MB hop cap with room.
  const STT_WAIT_MS = 75000;     // server times out at 60s — its honest 503 should win the race.
  const TTS_WAIT_MS = 45000;

  // A real, visible status line (not only the sr-only announcer): injected into
  // .composer-underneath at runtime so index.html needs no extra element.
  let statusLine = null;
  function ensureStatusLine() {
    if (statusLine) return statusLine;
    const underneath = document.querySelector('.composer-underneath');
    if (!underneath) return null;
    statusLine = document.createElement('p');
    statusLine.id = 'voice-status';
    statusLine.className = 'voice-status';
    statusLine.setAttribute('role', 'status');
    statusLine.hidden = true;
    underneath.insertBefore(statusLine, underneath.firstChild);
    return statusLine;
  }

  function say(text, showLine = true) {
    if (announcer) announcer.textContent = text;
    const line = ensureStatusLine();
    if (line && showLine) { line.textContent = text; line.hidden = false; }
    return text;
  }
  function clearLine() { if (statusLine) { statusLine.textContent = ''; statusLine.hidden = true; } }

  function setMode(mode, label) {
    state.mode = mode;
    button.dataset.voiceState = mode;
    button.setAttribute('aria-pressed', mode === 'recording' ? 'true' : 'false');
    button.setAttribute('aria-label', label);
    button.title = label;
    button.disabled = false;
  }

  const supported = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder && window.fetch);

  async function ensureSession(force) {
    if (state.csrf && !force) return state.csrf;
    const res = await fetch('/api/face-session', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!res.ok) throw Object.assign(new Error('session'), { code: 'SESSION_UNAVAILABLE' });
    const session = await res.json();
    if (typeof session.csrf_token !== 'string') throw Object.assign(new Error('session'), { code: 'SESSION_UNAVAILABLE' });
    state.csrf = session.csrf_token;
    return state.csrf;
  }

  function pickMime() {
    for (const type of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) {
      try { if (MediaRecorder.isTypeSupported(type)) return type; } catch {}
    }
    return ''; // let the browser choose; the blob's real type is sent upstream either way.
  }

  function releaseMic() {
    clearTimeout(state.stopTimer);
    if (state.stream) { for (const track of state.stream.getTracks()) track.stop(); state.stream = null; }
    state.recorder = null;
    state.chunks = [];
  }

  function startRecording(stream) {
    const recorder = new MediaRecorder(stream, pickMime() ? { mimeType: pickMime() } : undefined);
    state.recorder = recorder;
    state.stream = stream;
    state.chunks = [];
    recorder.ondataavailable = event => { if (event.data && event.data.size) state.chunks.push(event.data); };
    recorder.onerror = () => {
      releaseMic();
      setMode('idle', 'Hold to talk');
      say('Recording failed; the microphone stopped. Try again.');
    };
    const finishFromChunks = () => {
      const blob = new Blob(state.chunks, { type: recorder.mimeType || 'audio/webm' });
      releaseMic();
      if (!blob.size) { setMode('idle', 'Hold to talk'); say('Nothing was recorded. Try again.'); return; }
      transcribe(blob);
    };
    recorder.onstop = finishFromChunks;
    recorder.start(250); // chunk every 250ms so onstop has data even on short presses
    state.stopTimer = setTimeout(() => {
      say('Recording stopped at ninety seconds. Transcribing what you said.');
      stopRecording();
    }, MAX_RECORD_MS);
    setMode('recording', 'Stop recording');
    say('Recording. Press the microphone again to stop.');
  }

  function stopRecording() {
    const recorder = state.recorder;
    if (!recorder) return;
    setMode('processing', 'Transcribing');
    try {
      // Inactive means the track already ended — run the same finish path directly.
      if (recorder.state === 'inactive') recorder.onstop && recorder.onstop();
      else recorder.stop();
    } catch { releaseMic(); setMode('idle', 'Hold to talk'); say('Recording failed. Try again.'); }
  }

  async function transcribe(blob, retried) {
    setMode('processing', 'Transcribing');
    say('Transcribing. This takes a few seconds.');
    try {
      const csrf = await ensureSession();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), STT_WAIT_MS);
      let res;
      try {
        res = await fetch('/api/face-voice/stt', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': blob.type || 'application/octet-stream', 'X-CSRF-Token': csrf, Accept: 'application/json' },
          body: blob, signal: controller.signal,
        });
      } finally { clearTimeout(timer); }
      if ((res.status === 401 || res.status === 403) && !retried) {
        await ensureSession(true); // session rotated or expired — refresh once, then retry once.
        return transcribe(blob, true);
      }
      const result = await res.json().catch(() => ({}));
      if (!res.ok) {
        const code = result.error || '';
        if (code === 'COLD' || code === 'VOICE_UNAVAILABLE' || res.status === 503) {
          say('Voice is warming up. Try again in a moment.');
        } else if (code === 'AUDIO_INVALID' || code === 'DECODE_FAILED' || res.status === 400) {
          say('I couldn’t hear that clearly. Try again.');
        } else if (code === 'VOICE_BODY_TOO_LARGE' || res.status === 413) {
          say('That recording was too long. Keep it shorter and try again.');
        } else {
          say('Voice couldn’t transcribe that just now. Your recording was not sent anywhere else.');
        }
        setMode('idle', 'Hold to talk');
        return;
      }
      const text = typeof result.text === 'string' ? result.text.trim() : '';
      setMode('idle', 'Hold to talk');
      if (!text) { say('I heard nothing to transcribe. Try again.'); return; }
      // Insert into the composer — never auto-send. The user reviews it first.
      input.value = input.value.trim() ? `${input.value.replace(/\s+$/, '')} ${text}` : text;
      input.dispatchEvent(new Event('input', { bubbles: true })); // lets app.js resize + enable Send
      input.focus();
      clearLine();
      say(`Transcribed: “${text.length > 140 ? text.slice(0, 140) + '…' : text}” Review it, then send.`);
    } catch (error) {
      setMode('idle', 'Hold to talk');
      if (error && error.name === 'AbortError') say('Transcription took too long. Try again.');
      else if (error && error.code === 'SESSION_UNAVAILABLE') say('Voice needs the conversation connection. It is not connected yet.');
      else say('Voice couldn’t reach the service. Try again in a moment.');
    }
  }

  async function togglePTT() {
    if (state.mode === 'recording') { stopRecording(); return; }
    if (state.mode === 'processing') { say('Still transcribing. One moment.'); return; }
    if (!supported) { say('Voice capture isn’t available in this browser.'); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      startRecording(stream);
    } catch (error) {
      releaseMic();
      setMode('idle', 'Hold to talk');
      const name = error && error.name;
      if (name === 'NotAllowedError' || name === 'SecurityError') say('Microphone is off. Allow it in the browser to talk.');
      else if (name === 'NotFoundError' || name === 'OverconstrainedError') say('No microphone found. Check that one is connected.');
      else if (name === 'NotReadableError') say('The microphone is busy. Another app may be using it.');
      else say('The microphone didn’t start. Try again.');
    }
  }

  // A newer speak() wins. A response from an older call is dropped and never played.
  let speakGeneration = 0;

  async function speak(text) {
    const message = typeof text === 'string' ? text.trim() : '';
    if (!message) return false;
    const generation = ++speakGeneration;
    if (state.audio) { state.audio.pause(); state.audio = null; }
    try {
      const csrf = await ensureSession();
      if (generation !== speakGeneration) return false;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TTS_WAIT_MS);
      let res;
      try {
        res = await fetch('/api/face-voice/tts', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, Accept: 'audio/wav' },
          body: JSON.stringify({ text: message.slice(0, 4000) }), signal: controller.signal,
        });
      } finally { clearTimeout(timer); }
      if (generation !== speakGeneration) return false;
      if (!res.ok) {
        const result = await res.json().catch(() => ({}));
        const code = result.error || '';
        if (code === 'COLD' || code === 'VOICE_UNAVAILABLE' || res.status === 503) say('Voice is warming up. Try again in a moment.');
        else say('Voice couldn’t speak that just now.');
        return false;
      }
      const blob = await res.blob();
      if (generation !== speakGeneration) return false;
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      state.audio = audio;
      audio.onended = audio.onerror = () => { URL.revokeObjectURL(url); if (state.audio === audio) state.audio = null; };
      await audio.play();
      return true;
    } catch (error) {
      if (generation !== speakGeneration) return false;
      if (error && error.name === 'AbortError') say('Voice took too long to answer. Try again.');
      else say('Voice couldn’t play that just now.');
      return false;
    }
  }

  setMode('idle', 'Hold to talk');
  if (!supported) {
    // Honest affordance: the button stays but explains itself instead of failing later.
    button.title = 'Voice capture isn’t available in this browser';
    button.setAttribute('aria-label', 'Voice capture isn’t available in this browser');
  }

  window.JuwelVoice = {
    togglePTT,
    speak,
    stopSpeaking() { if (state.audio) { state.audio.pause(); state.audio = null; } },
    state: () => state.mode,
    supported,
  };
})();
