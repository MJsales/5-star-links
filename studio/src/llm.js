// Local AI through Ollama (free, runs on your computer). Everything that uses it
// has a rule-based fallback, so the app still works when Ollama isn't running.
//
// Setup: install from ollama.com, then:  ollama pull qwen2.5:7b
const settings = require('./settings');

function base() { return (settings.get().ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, ''); }

async function status() {
  const s = settings.get();
  if (!s.useAI) return { enabled: false, running: false, hasModel: false, model: s.ollamaModel };
  try {
    const r = await fetch(base() + '/api/tags', { signal: AbortSignal.timeout(2500) });
    const j = await r.json();
    const names = (j.models || []).map(m => m.name);
    const want = s.ollamaModel;
    const hasModel = names.some(n => n === want || n === want + ':latest' || n.split(':')[0] === want);
    return { enabled: true, running: true, hasModel, model: want, models: names };
  } catch {
    return { enabled: true, running: false, hasModel: false, model: s.ollamaModel };
  }
}

async function ready() {
  const st = await status();
  return st.enabled && st.running && st.hasModel;
}

// Ask for JSON back. Returns null on any failure so callers fall back to rules.
async function json(prompt, { system, timeoutMs = 120000 } = {}) {
  if (!(await ready())) return null;
  try {
    const r = await fetch(base() + '/api/generate', {
      method: 'POST',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: settings.get().ollamaModel,
        prompt, system, format: 'json', stream: false,
        options: { temperature: 0.4, num_ctx: 8192 },
      }),
    });
    const j = await r.json();
    return JSON.parse(j.response);
  } catch { return null; }
}

// Downloads the model through Ollama, reporting progress.
async function pull(onProgress) {
  const r = await fetch(base() + '/api/pull', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: settings.get().ollamaModel, stream: true }),
  });
  if (!r.ok) throw new Error('Ollama could not download the model (HTTP ' + r.status + ').');
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      try {
        const m = JSON.parse(line);
        if (m.error) throw new Error(m.error);
        onProgress(m.total ? m.status + ' ' + Math.round((m.completed || 0) / m.total * 100) + '%' : m.status);
      } catch (e) { if (e.message && !/JSON/.test(e.message)) throw e; }
    }
  }
}

module.exports = { status, ready, json, pull };
