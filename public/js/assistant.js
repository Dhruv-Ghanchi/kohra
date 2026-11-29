// GenAI assistant UI: provider health banner, suggested questions, streamed Q&A and voice input.
import { when } from './engine.js';
import { renderRulePlan } from './plans.js';
import { $, aiLabel, api, h, readProfile, state, status } from './core.js';

export function syncAiUi() {
  const planBtn = $('#plan-btn');
  const askStatus = $('#ask-status');
  const askBtn = $('#ask-btn');
  const question = $('#question');
  if (state.aiAvailable === false) {
    planBtn.hidden = true;
    askStatus.hidden = false;
    const ruleOutdoorAvailable = Boolean(state.analysis?.outdoorUnhealthy || state.analysis?.tomorrowOutdoorUnhealthy);
    askStatus.textContent = ruleOutdoorAvailable
      ? 'AI answers are unavailable right now. Questions about going outside still get Kohra’s built-in safety advice.'
      : 'AI answers are unavailable right now. The forecast, plan and room check above still work.';
    question.disabled = !ruleOutdoorAvailable;
    askBtn.disabled = !ruleOutdoorAvailable;
  } else {
    planBtn.hidden = false;
    askStatus.hidden = true;
    question.disabled = false;
    askBtn.disabled = false;
  }
  renderAskChips();
}

export async function checkAiHealth() {
  try {
    const res = await api('/api/health');
    state.aiProvider = res.aiProvider ?? res.aiStatus?.provider ?? 'gemini';
    const name = aiLabel();
    if (!res.ai) {
      state.aiAvailable = false;
      state.aiMessage = 'AI is not set up on this server.';
    } else if (res.aiStatus?.lastCall && res.aiStatus.lastCall !== 'ok' && res.aiStatus.lastCall !== 'untested') {
      state.aiAvailable = false;
      state.aiMessage = `${name} is unavailable right now.`;
    } else {
      state.aiAvailable = true;
      state.aiMessage = '';
    }
  } catch {
    state.aiAvailable = null;
  }
  syncAiUi();
  if (state.cond) renderRulePlan();
}

export function initVoice() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const micBtn = $('#ask-mic');
  if (!SR || !micBtn) return;
  micBtn.hidden = false;
  micBtn.addEventListener('click', () => {
    const rec = new SR();
    rec.lang = state.lang === 'hi' ? 'hi-IN' : 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    micBtn.disabled = true;
    status('Listening… ask your question.');
    rec.onresult = (ev) => {
      const spoken = ev.results?.[0]?.[0]?.transcript;
      if (spoken) $('#question').value = spoken;
      status('');
    };
    rec.onerror = () => status('Could not hear you. Please type your question.');
    rec.onend = () => { micBtn.disabled = false; };
    rec.start();
  });
}

export function renderAskChips() {
  const wrap = $('#ask-chips');
  if (!state.analysis) {
    wrap.replaceChildren();
    return;
  }
  const a = state.analysis;
  const ruleOutdoorAvailable = Boolean(a.outdoorUnhealthy || a.tomorrowOutdoorUnhealthy);
  if (state.aiAvailable === false && !ruleOutdoorAvailable) {
    wrap.replaceChildren();
    return;
  }
  const suggestions = state.aiAvailable === false
    ? [a.outdoorUnhealthy
      ? 'Can my children play or walk outside today?'
      : 'Can my children play or walk outside tomorrow?']
    : [
      a.outdoorUnhealthy ? 'Is a 15-minute errand okay with an N95 mask?' : `Why is ${a.outdoor ? when(a.outdoor.best.t, a.nowT) : 'tomorrow'} better for going out?`,
      a.lids.length ? `Smog gets trapped from ${when(a.lids[0].from, a.nowT)}. What should my family do?` : 'When should we briefly open windows for fresh air?',
      'Is a home-made fan filter enough for our room?',
    ];
  wrap.replaceChildren(...suggestions.map((q) => {
    const b = h('button', { type: 'button', class: 'ask-chip' }, q);
    b.addEventListener('click', () => { $('#question').value = q; ask(); });
    return b;
  }));
}

export async function ask() {
  const input = $('#question');
  const q = input.value.trim();
  if (!q || !state.loc) return;
  const chat = $('#chat');
  chat.append(h('p', { class: 'msg me' }, q));
  input.value = '';
  const pending = h('p', { class: 'msg bot' }, 'Checking today’s air…');
  chat.append(pending);
  try {
    const res = await fetch('/api/ask/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...state.loc, lang: state.lang, question: q, profile: readProfile() }),
    });
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson.error || `Request failed (${res.status})`);
    }
    const reader = res.body?.getReader();
    if (!reader) {
      const r = await api('/api/ask', { ...state.loc, lang: state.lang, question: q, profile: readProfile() });
      pending.textContent = r.answer;
      return;
    }
    const dec = new TextDecoder();
    let buf = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const frames = buf.split('\n\n');
      buf = frames.pop() ?? '';
      for (const frame of frames) {
        const ev = frame.match(/^event:\s*(\w+)/m)?.[1];
        const dataLine = frame.match(/^data:\s*(.+)$/m)?.[1];
        if (!dataLine) continue;
        const payload = JSON.parse(dataLine);
        if (ev === 'status') pending.textContent = payload.message;
        else if (ev === 'done') pending.textContent = payload.answer;
        else if (ev === 'error') throw new Error(payload.error);
      }
    }
  } catch (e) {
    pending.className = 'msg err';
    pending.textContent = e.message;
    if (/403|503|not configured/i.test(e.message)) {
      state.aiAvailable = false;
      state.aiMessage = e.message;
      syncAiUi();
    }
  }
}
