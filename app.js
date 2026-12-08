'use strict';
// COPE Audio Studio IA — PWA que funciona entera en el iPhone/iPad, sin servidor propio.
// Claves cifradas (AES-GCM, clave derivada de tu contraseña con PBKDF2) y cuñas guardadas en IndexedDB.
{
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const WPS = 2.6;               // palabras por segundo de locución publicitaria (aprox.)
const AUTOLOCK_MS = 15 * 60e3; // se bloquea tras 15 min en segundo plano
const EL = 'https://api.elevenlabs.io';

// ================= Almacenamiento local (IndexedDB) =================
const idb = (() => {
  let dbp;
  const open = () => dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open('cope-audio-studio', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('kv');
      d.createObjectStore('projects', { keyPath: 'id', autoIncrement: true });
      d.createObjectStore('versions', { keyPath: 'id', autoIncrement: true }).createIndex('project', 'projectId');
      d.createObjectStore('audio');
      d.createObjectStore('jobs', { keyPath: 'id', autoIncrement: true });
    };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const tx = async (store, mode, fn) => {
    const d = await open();
    return new Promise((res, rej) => {
      const t = d.transaction(store, mode); const s = t.objectStore(store); const out = fn(s);
      t.oncomplete = () => res(out instanceof IDBRequest ? out.result : out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    });
  };
  return {
    get: (st, k) => tx(st, 'readonly', (s) => s.get(k)),
    put: (st, v, k) => tx(st, 'readwrite', (s) => s.put(v, k)),
    del: (st, k) => tx(st, 'readwrite', (s) => s.delete(k)),
    all: (st) => tx(st, 'readonly', (s) => s.getAll()),
    byIndex: (st, idx, v) => tx(st, 'readonly', (s) => s.index(idx).getAll(v)),
    wipe: async () => { const d = await open(); d.close(); dbp = null;
      await new Promise((res) => { const r = indexedDB.deleteDatabase('cope-audio-studio'); r.onsuccess = r.onerror = r.onblocked = res; }); },
  };
})();

// ================= Cifrado de las claves =================
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = (u8) => btoa(String.fromCharCode(...new Uint8Array(u8)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function deriveKey(pass, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 310000, hash: 'SHA-256' }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
const vault = {
  key: null, salt: null, secrets: null,
  async create(pass) {
    this.salt = crypto.getRandomValues(new Uint8Array(16)); this.key = await deriveKey(pass, this.salt);
    this.secrets = { elevenlabs: '', openai: '', envato: '', model: 'eleven_v4', gptmodel: '' }; await this.save();
  },
  async unlock(pass) {
    const v = await idb.get('kv', 'vault'); this.salt = unb64(v.salt);
    const key = await deriveKey(pass, this.salt);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(v.iv) }, key, unb64(v.data)); // falla si la contraseña no es correcta
    this.key = key; this.secrets = JSON.parse(dec.decode(plain));
  },
  async save() {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.key, enc.encode(JSON.stringify(this.secrets)));
    await idb.put('kv', { salt: b64(this.salt), iv: b64(iv), data: b64(data) }, 'vault');
  },
  async rekey(pass) { this.salt = crypto.getRandomValues(new Uint8Array(16)); this.key = await deriveKey(pass, this.salt); await this.save(); },
  lock() { this.key = null; this.secrets = null; },
};

// ================= ElevenLabs (llamadas directas desde el aparato) =================
class ApiError extends Error { constructor(status, msg, retry) { super(msg); this.status = status; this.retryable = retry; } }
async function el(path, { method = 'GET', body, query, audio } = {}) {
  const key = vault.secrets?.elevenlabs;
  if (!key) throw new ApiError(0, 'Falta la clave de ElevenLabs. Ponla en Ajustes.', false);
  const url = new URL(path, EL);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== '' && v !== null) url.searchParams.set(k, v);
  let res;
  try {
    res = await fetch(url, { method, headers: { 'xi-api-key': key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout?.(120000) });
  } catch { throw new ApiError(0, 'Sin conexión con ElevenLabs. Se reintentará.', true); }
  if (!res.ok) {
    let d = ''; try { const j = await res.json(); d = j?.detail?.message || j?.detail?.status || ''; } catch {}
    const msg = res.status === 401 ? 'La clave de ElevenLabs no es válida o le faltan permisos'
      : res.status === 429 ? 'ElevenLabs está saturado. Se reintentará.'
      : /quota|credit/i.test(d) ? 'No quedan créditos suficientes en ElevenLabs'
      : `ElevenLabs respondió ${res.status}${d ? `: ${d}` : ''}`;
    throw new ApiError(res.status, msg, res.status === 429 || res.status >= 500);
  }
  return audio ? res.blob() : res.json();
}
const isPeninsular = (a) => /peninsular|spain|castil|españ|es-es/i.test(a || '');
async function myVoices({ gender, search }) {
  const out = []; let token;
  do {
    const r = await el('/v2/voices', { query: { page_size: 100, next_page_token: token, search } });
    out.push(...r.voices); token = r.has_more ? r.next_page_token : undefined;
  } while (token);
  return out.map((v) => ({ voice_id: v.voice_id, name: v.name, preview_url: v.preview_url, category: v.category,
    gender: (v.labels?.gender || '').toLowerCase(), accent: v.labels?.accent || '', age: v.labels?.age || '', in_library: true }))
    .filter((v) => !gender || v.gender === gender);
}
async function libraryVoices({ gender, search, page }) {
  const r = await el('/v1/shared-voices', { query: { language: 'es', accent: 'peninsular', gender, search, page, page_size: 30 } });
  return { has_more: !!r.has_more, voices: (r.voices || []).map((v) => ({ voice_id: v.voice_id, public_owner_id: v.public_owner_id,
    name: v.name, preview_url: v.preview_url, gender: (v.gender || '').toLowerCase(), accent: v.accent || '', age: v.age || '', in_library: false })) };
}
// Las etiquetas [..] solo las entienden v3 y v4: con otro modelo las leería en voz alta.
const TAG_RE = /\[[^\]\n]{1,40}\]/g;
const hasTags = (t) => TAG_RE.test(t) && !(TAG_RE.lastIndex = 0);
const supportsTags = (m) => /^eleven_v[34]/.test(m || '');
function modelFor(text) {
  const m = vault.secrets.model || 'eleven_v4';
  return hasTags(text) && !supportsTags(m) ? 'eleven_v4' : m;
}
const tts = (voiceId, text) => {
  const model = modelFor(text);
  return el(`/v1/text-to-speech/${encodeURIComponent(voiceId)}`, {
    method: 'POST', audio: true, query: { output_format: 'mp3_44100_128' },
    body: { text, model_id: model, voice_settings: supportsTags(model)
      ? { stability: 0.5, similarity_boost: 0.75 }
      : { stability: 0.5, similarity_boost: 0.75, style: 0.3, use_speaker_boost: true } },
  });
};

// ================= ChatGPT (API de OpenAI) =================
const OA = 'https://api.openai.com';
async function oa(path, body) {
  const key = vault.secrets?.openai;
  if (!key) throw new ApiError(0, 'Falta la clave de OpenAI (ChatGPT). Ponla en Ajustes.', false);
  let res;
  try {
    res = await fetch(OA + path, { method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout?.(90000) });
  } catch { throw new ApiError(0, 'Sin conexión con OpenAI', true); }
  if (!res.ok) {
    let d = ''; try { d = (await res.json())?.error?.message || ''; } catch {}
    throw new ApiError(res.status, res.status === 401 ? 'La clave de OpenAI no es válida'
      : res.status === 429 ? 'OpenAI: límite alcanzado o sin saldo. Revisa tu cuenta de OpenAI.'
      : `OpenAI respondió ${res.status}${d ? `: ${d}` : ''}`, res.status >= 500);
  }
  return res.json();
}
const GPT_PREF = [/^gpt-6-luna$/, /^gpt-6\.2-sol$/, /^gpt-5\.4-mini$/, /^gpt-5-mini$/, /^gpt-4\.1-mini$/, /^gpt-4o-mini$/];
async function gptModels() {
  const r = await oa('/v1/models');
  return r.data.map((m) => m.id).filter((id) => /^gpt-/.test(id) && !/audio|realtime|transcribe|tts|image|search/.test(id)).sort();
}
async function gptModel() {
  if (vault.secrets.gptmodel) return vault.secrets.gptmodel;
  const ids = await gptModels();
  const pick = GPT_PREF.map((re) => ids.find((id) => re.test(id))).find(Boolean) || ids.find((id) => /mini/.test(id)) || ids[0];
  if (!pick) throw new Error('Tu cuenta de OpenAI no tiene modelos de texto disponibles');
  vault.secrets.gptmodel = pick; await vault.save(); return pick;
}
const TAG_PROMPT = `Eres director de locución de cuñas de radio en España. Recibes el guion de una cuña en español y devuelves EXACTAMENTE el mismo texto, palabra por palabra, añadiendo etiquetas de interpretación de ElevenLabs entre corchetes para que la locución suene natural y comercial.
Reglas:
- No cambies, quites ni añadas palabras del guion. Solo insertas etiquetas.
- Etiquetas en inglés y minúscula, que es como las entiende ElevenLabs: [excited], [warmly], [cheerfully], [confidently], [friendly], [energetic], [whispers], [emphasized], [short pause], [pause], [laughs softly], [curious], [serious].
- Coloca cada etiqueta justo antes del fragmento al que afecta. Usa pocas: como máximo una por frase. Termina con una etiqueta adecuada para el cierre (nombre del anunciante, dirección o teléfono).
- Respeta signos de puntuación, mayúsculas y saltos de línea.
- Devuelve solo el texto etiquetado, sin comillas ni explicaciones.`;
async function autoTag(text) {
  const model = await gptModel();
  const r = await oa('/v1/chat/completions', { model, messages: [{ role: 'system', content: TAG_PROMPT }, { role: 'user', content: text }] });
  const out = (r.choices?.[0]?.message?.content || '').trim();
  // Comprobación: el texto sin etiquetas debe ser el original.
  const norm = (t) => t.replace(TAG_RE, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!out) throw new Error('ChatGPT no devolvió texto');
  if (norm(out) !== norm(text)) throw new Error('ChatGPT cambió palabras del guion. Vuelve a intentarlo.');
  return out;
}

// ================= Estado e interfaz =================
const state = { src: 'mine', gender: '', search: '', page: 0, voices: [], voice: null, editing: null, playingBtn: null, hiddenAt: 0 };
function toast(msg, err = false) {
  const t = $('#toast'); t.textContent = msg; t.className = `toast${err ? ' err' : ''}`; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), err ? 5000 : 2500);
}

// ---------- Audio en iOS: play() solo dentro de un toque; desbloqueo con silencio ----------
const player = () => $('#player');
const SILENCE = (() => {
  const n = 800, b = new Uint8Array(44 + n), v = new DataView(b.buffer), w = (o, s) => [...s].forEach((c, i) => (b[o + i] = c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true); w(36, 'data'); v.setUint32(40, n, true); b.fill(128, 44);
  return URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
})();
const unlockAudio = () => { const p = player(); p.src = SILENCE; p.play().catch(() => {}); };
function stopAudio() {
  player().pause();
  if (state.playingBtn) { state.playingBtn.classList.remove('playing'); state.playingBtn.textContent = '▶'; state.playingBtn = null; }
}
function playUrl(url, btn) {
  const p = player();
  if (btn && state.playingBtn === btn && !p.paused) return stopAudio();
  stopAudio(); p.src = url;
  p.play().then(() => { if (btn) { btn.classList.add('playing'); btn.textContent = '■'; state.playingBtn = btn; } })
    .catch(() => toast('No se pudo reproducir el audio', true));
}
player().addEventListener('ended', stopAudio);

// ---------- Bloqueo ----------
let failures = 0, blockedUntil = 0;
async function showLock() {
  vault.lock(); stopAudio(); $('#view-app').hidden = true; $('#view-lock').hidden = false;
  const first = !(await idb.get('kv', 'vault'));
  $('#lock-intro').textContent = first
    ? 'Primera vez en este aparato: crea una contraseña. Con ella se cifran tus claves de ElevenLabs, OpenAI y AudioJungle.'
    : 'Introduce tu contraseña para desbloquear.';
  $('#lock-pass2').hidden = !first; $('#lock-btn').textContent = first ? 'Crear y entrar' : 'Entrar';
  $('#lock-reset').hidden = first; $('#lock-form').dataset.first = first ? '1' : '';
  $('#lock-form').reset(); $('#lock-error').textContent = '';
}
$('#lock-form').addEventListener('submit', async (e) => {
  e.preventDefault(); const f = new FormData(e.target), pass = f.get('pass');
  $('#lock-error').textContent = '';
  if (Date.now() < blockedUntil) return ($('#lock-error').textContent = `Espera ${Math.ceil((blockedUntil - Date.now()) / 1000)} s`);
  try {
    if (e.target.dataset.first) {
      if (pass.length < 8) throw new Error('Mínimo 8 caracteres');
      if (pass !== f.get('pass2')) throw new Error('Las contraseñas no coinciden');
      await vault.create(pass); navigator.storage?.persist?.();
      await showApp(); $('.tab[data-tab="ajustes"]').click(); toast('Ahora pega tu clave de ElevenLabs');
    } else {
      $('#lock-btn').disabled = true;
      try { await vault.unlock(pass); } catch { failures++; if (failures >= 5) blockedUntil = Date.now() + 2 ** (failures - 5) * 30e3; throw new Error('Contraseña incorrecta'); }
      failures = 0; await showApp();
    }
  } catch (err) { $('#lock-error').textContent = err.message; }
  finally { $('#lock-btn').disabled = false; }
});
$('#lock-reset').addEventListener('click', () => confirmModal('Se borrarán las claves y TODAS las cuñas guardadas en este aparato. ¿Seguro?', 'Borrar todo', wipeAll));
$('#lock-now').addEventListener('click', showLock);
async function wipeAll() { await idb.wipe(); localStorage.clear(); location.reload(); }

function confirmModal(text, okLabel, onOk) {
  const m = $('#modal'); m.hidden = false;
  m.innerHTML = `<div class="card"><p>${esc(text)}</p><button class="btn primary" data-ok>${esc(okLabel)}</button> <button class="btn" data-no>Cancelar</button></div>`;
  m.querySelector('[data-no]').onclick = () => (m.hidden = true);
  m.querySelector('[data-ok]').onclick = () => { m.hidden = true; onOk(); };
}

async function showApp() {
  $('#view-lock').hidden = true; $('#view-app').hidden = false;
  fillSettings(); loadDraft(); updateMeter();
  if (vault.secrets.elevenlabs) { loadVoices(true); loadCredits(); } else $('#voices').innerHTML = '<li class="hint">Añade tu clave de ElevenLabs en Ajustes.</li>';
  runQueue();
}
async function loadCredits() {
  try { const s = await el('/v1/user/subscription'); $('#credits').textContent = `${(s.character_limit - s.character_count).toLocaleString('es-ES')} caracteres`; }
  catch { $('#credits').textContent = ''; }
}

// ---------- Pestañas ----------
$$('.tab').forEach((t) => t.addEventListener('click', () => {
  $$('.tab').forEach((x) => x.classList.toggle('active', x === t));
  for (const n of ['nueva', 'proyectos', 'ajustes']) $(`#tab-${n}`).hidden = t.dataset.tab !== n;
  if (t.dataset.tab === 'proyectos') loadProjects();
  if (t.dataset.tab === 'ajustes') storageInfo();
}));

// ---------- Ajustes ----------
function fillSettings() {
  const f = $('#keys-form');
  f.elevenlabs.value = vault.secrets.elevenlabs || ''; f.openai.value = vault.secrets.openai || '';
  f.envato.value = vault.secrets.envato || ''; f.model.value = vault.secrets.model || 'eleven_v4';
  fillGptSelect(vault.secrets.gptmodel ? [vault.secrets.gptmodel] : []);
}
$('#keys-form').addEventListener('submit', async (e) => {
  e.preventDefault(); const f = e.target;
  Object.assign(vault.secrets, { elevenlabs: f.elevenlabs.value.trim(), openai: f.openai.value.trim(), envato: f.envato.value.trim(), model: f.model.value, gptmodel: f.gptmodel.value });
  await vault.save(); toast('Claves guardadas y cifradas'); loadVoices(true); loadCredits();
});
$('#check-keys').addEventListener('click', async () => {
  const st = $('#keys-status'); st.textContent = 'Comprobando…';
  try { const s = await el('/v1/user/subscription'); st.textContent = `ElevenLabs OK · plan ${s.tier} · ${(s.character_limit - s.character_count).toLocaleString('es-ES')} caracteres disponibles`; }
  catch (err) { st.textContent = err.message; }
});
function fillGptSelect(ids) {
  const sel = $('#f-gptmodel'), cur = vault.secrets.gptmodel || '';
  sel.innerHTML = '<option value="">Automático</option>' + [...new Set([cur, ...ids].filter(Boolean))].map((id) => `<option${id === cur ? ' selected' : ''}>${esc(id)}</option>`).join('');
}
$('#load-gpt').addEventListener('click', async () => {
  const st = $('#keys-status'); st.textContent = 'Consultando OpenAI…';
  try {
    vault.secrets.openai = $('#keys-form').openai.value.trim();
    const ids = await gptModels(); fillGptSelect(ids); st.textContent = `OpenAI OK · ${ids.length} modelos disponibles`;
  } catch (err) { st.textContent = err.message; }
});
// ---------- Etiquetado automático ----------
let beforeTag = null;
$('#auto-tag').addEventListener('click', async (e) => {
  const t = $('#f-texto'), text = t.value.trim(), btn = e.currentTarget;
  if (!text) return toast('Escribe primero el texto de la cuña', true);
  const clean = text.replace(TAG_RE, ' ').replace(/[ \t]{2,}/g, ' ').replace(/ +([.,;:!?])/g, '$1').trim();
  btn.disabled = true; btn.textContent = 'Etiquetando…';
  try {
    const tagged = await autoTag(clean);
    beforeTag = t.value; t.value = tagged; $('#undo-tag').hidden = false; updateMeter(); saveDraft();
    const m = vault.secrets.model || 'eleven_v4';
    toast(supportsTags(m) ? 'Etiquetas añadidas' : 'Etiquetas añadidas. Se generará con Eleven v4, que las entiende.');
  } catch (err) { toast(err.message, true); }
  finally { btn.disabled = false; btn.textContent = '✨ Etiquetar automáticamente'; }
});
$('#undo-tag').addEventListener('click', () => {
  if (beforeTag === null) return; $('#f-texto').value = beforeTag; beforeTag = null; $('#undo-tag').hidden = true; updateMeter(); saveDraft();
});

async function storageInfo() {
  const e = await navigator.storage?.estimate?.(); const persisted = await navigator.storage?.persisted?.();
  $('#storage-info').textContent = (e ? `Ocupado: ${(e.usage / 1048576).toFixed(1)} MB. ` : '') +
    (persisted ? 'Almacenamiento protegido.' : 'iOS podría borrar datos si falta espacio: guarda las definitivas en Archivos.');
}
$('#change-pass').addEventListener('click', () => {
  const m = $('#modal'); m.hidden = false;
  m.innerHTML = `<form class="card"><h2>Cambiar contraseña</h2><label>Nueva contraseña <input name="p" type="password" minlength="8" required></label>
    <label>Repítela <input name="p2" type="password" required></label><button class="btn primary">Guardar</button> <button class="btn" type="button" data-no>Cancelar</button><p class="error"></p></form>`;
  m.querySelector('[data-no]').onclick = () => (m.hidden = true);
  m.querySelector('form').onsubmit = async (e) => {
    e.preventDefault(); const f = e.target;
    if (f.p.value !== f.p2.value) return (f.querySelector('.error').textContent = 'No coinciden');
    await vault.rekey(f.p.value); m.hidden = true; toast('Contraseña cambiada');
  };
});
$('#wipe').addEventListener('click', () => confirmModal('Se borrarán las claves y TODAS las cuñas de este aparato. ¿Seguro?', 'Borrar todo', wipeAll));

// ---------- Duración y medidor ----------
const dur = () => Math.max(5, Math.min(120, Number($('#f-dur').value) || 30));
const syncChips = () => $$('.chip').forEach((c) => c.classList.toggle('active', Number(c.dataset.d) === dur()));
$('#dur-chips').addEventListener('click', (e) => { const c = e.target.closest('.chip'); if (!c) return; $('#f-dur').value = c.dataset.d; syncChips(); updateMeter(); saveDraft(); });
$('#f-dur').addEventListener('input', () => { syncChips(); updateMeter(); saveDraft(); });
function updateMeter() {
  const words = ($('#f-texto').value.replace(TAG_RE, ' ').trim().match(/\S+/g) || []).length, secs = Math.round(words / WPS), target = dur();
  const ratio = secs / Math.max(1, target - 2);
  $('#meter-bar').style.width = `${Math.min(100, ratio * 100)}%`;
  $('#meter-bar').style.background = ratio > 1.05 ? 'var(--err)' : ratio > 0.85 ? 'var(--ok)' : 'var(--warn)';
  $('#meter-text').textContent = `${words} palabras · ~${secs} s de locución de ${target} s` + (ratio > 1.05 ? ' · demasiado largo' : ratio < 0.6 && words ? ' · queda corto' : '');
}
$('#f-texto').addEventListener('input', () => { updateMeter(); saveDraft(); });
['#f-cliente', '#f-titulo'].forEach((s) => $(s).addEventListener('input', saveDraft));

// ---------- Borrador (por si iOS cierra la app) ----------
function saveDraft() {
  idb.put('kv', { cliente: $('#f-cliente').value, titulo: $('#f-titulo').value, texto: $('#f-texto').value, dur: dur(), voice: state.voice, editing: state.editing }, 'draft').catch(() => {});
}
async function loadDraft() {
  const d = await idb.get('kv', 'draft').catch(() => null); if (!d) return;
  $('#f-cliente').value = d.cliente || ''; $('#f-titulo').value = d.titulo || ''; $('#f-texto').value = d.texto || ''; $('#f-dur').value = d.dur || 30;
  state.voice = d.voice || null; setEditing(d.editing || null); syncChips(); updateMeter(); renderSelected();
}
function setEditing(p) {
  state.editing = p ? { id: p.id, cliente: p.cliente, titulo: p.titulo } : null;
  $('#editor-title').textContent = p ? `Editando: ${p.cliente} · ${p.titulo}` : 'Datos de la cuña';
  $('#f-cliente').disabled = $('#f-titulo').disabled = !!p; $('#new-cuña').hidden = !p;
  $('#generate').textContent = p ? 'Generar nueva edición' : 'Generar locución';
}
$('#new-cuña').addEventListener('click', () => {
  setEditing(null); $('#f-cliente').value = $('#f-titulo').value = $('#f-texto').value = ''; $('#result').hidden = true; updateMeter(); saveDraft();
});

// ---------- Voces ----------
const genderEs = { male: 'Masculina', female: 'Femenina', neutral: 'Neutra' }, ageEs = { young: 'Joven', middle_aged: 'Mediana edad', old: 'Mayor' };
async function loadVoices(reset) {
  if (!vault.secrets?.elevenlabs) return;
  if (reset) { state.page = 0; state.voices = []; $('#voices').innerHTML = '<li class="hint">Cargando voces…</li>'; }
  try {
    let r;
    if (state.src === 'library') r = await libraryVoices({ gender: state.gender, search: state.search, page: state.page });
    else {
      let v = await myVoices({ gender: state.gender, search: state.search });
      if ($('#only-pen').checked) v = v.filter((x) => isPeninsular(x.accent));
      r = { voices: v, has_more: false };
    }
    state.voices = reset ? r.voices : state.voices.concat(r.voices); $('#more-voices').hidden = !r.has_more; renderVoices();
  } catch (e) { $('#voices').innerHTML = `<li class="error">${esc(e.message)}</li>`; }
}
function renderVoices() {
  $('#voices').innerHTML = state.voices.length ? state.voices.map((v, i) => `
    <li class="voice${state.voice?.voice_id === v.voice_id ? ' sel' : ''}" data-i="${i}">
      <button class="play" data-act="preview" aria-label="Escuchar ${esc(v.name)}" ${v.preview_url ? '' : 'disabled'}>▶</button>
      <div class="info"><div class="name">${esc(v.name)}</div><div class="tags">${esc([genderEs[v.gender], ageEs[v.age] || v.age, v.accent].filter(Boolean).join(' · '))}</div></div>
      <button class="btn small pick" data-act="pick">${state.voice?.voice_id === v.voice_id ? 'Elegida ✓' : v.in_library ? 'Elegir' : 'Añadir y elegir'}</button>
    </li>`).join('') : `<li class="hint">No hay voces con estos filtros.${state.src === 'mine' ? ' Prueba la Biblioteca ElevenLabs.' : ''}</li>`;
}
$('#voices').addEventListener('click', async (e) => {
  const li = e.target.closest('.voice'), act = e.target.closest('[data-act]')?.dataset.act; if (!li || !act) return;
  const v = state.voices[li.dataset.i];
  if (act === 'preview') return playUrl(v.preview_url, e.target.closest('.play'));
  try {
    if (!v.in_library) {
      const r = await el(`/v1/voices/add/${encodeURIComponent(v.public_owner_id)}/${encodeURIComponent(v.voice_id)}`, { method: 'POST', body: { new_name: v.name.slice(0, 60) } });
      if (r.voice_id) v.voice_id = r.voice_id; v.in_library = true; toast('Voz añadida a tu cuenta de ElevenLabs');
    }
    state.voice = { voice_id: v.voice_id, name: v.name }; renderVoices(); renderSelected(); saveDraft();
  } catch (err) { toast(err.message, true); }
});
function renderSelected() { $('#selected-voice').textContent = state.voice ? `Voz: ${state.voice.name}` : 'Ninguna voz elegida'; $('#test-voice').disabled = !state.voice; }
const segment = (sel, key, attr) => $(sel).addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return; $$(`${sel} button`).forEach((x) => x.classList.toggle('active', x === b)); state[key] = b.dataset[attr]; loadVoices(true);
});
segment('#src-seg', 'src', 'src'); segment('#gender-seg', 'gender', 'g');
let st; $('#voice-search').addEventListener('input', (e) => { clearTimeout(st); st = setTimeout(() => { state.search = e.target.value.trim(); loadVoices(true); }, 350); });
$('#only-pen').addEventListener('change', () => loadVoices(true));
$('#more-voices').addEventListener('click', () => { state.page++; loadVoices(false); });
$('#test-voice').addEventListener('click', async (e) => {
  const btn = e.target; unlockAudio(); btn.disabled = true; btn.textContent = 'Generando…';
  try { playUrl(URL.createObjectURL(await tts(state.voice.voice_id, $('#test-text').value.slice(0, 200)))); }
  catch (err) { toast(err.message, true); }
  finally { btn.disabled = false; btn.textContent = 'Probar con mi texto'; }
});

// ================= Cola de trabajos (persistente) =================
let running = false;
async function runQueue() {
  if (running || !vault.secrets) return; running = true;
  try {
    for (;;) {
      const jobs = (await idb.all('jobs')).filter((j) => j.status === 'queued' && (j.notBefore || 0) <= Date.now());
      const job = jobs[0]; if (!job) break;
      job.status = 'running'; job.attempts = (job.attempts || 0) + 1; await idb.put('jobs', job); showJob(job);
      try {
        const v = await idb.get('versions', job.versionId);
        const blob = await tts(v.voiceId, v.texto);
        await idb.put('audio', blob, v.id);
        v.seconds = Math.round(blob.size * 8 / 128000 * 10) / 10; await idb.put('versions', v);
        const p = await idb.get('projects', v.projectId); p.updated = Date.now(); if (p.estado === 'borrador') p.estado = 'edición'; await idb.put('projects', p);
        await idb.del('jobs', job.id); showJob({ ...job, status: 'done', version: v, project: p }); loadCredits();
      } catch (err) {
        const retry = err.retryable && job.attempts < 3;
        Object.assign(job, { status: retry ? 'queued' : 'error', error: err.message, notBefore: Date.now() + job.attempts * 15000 });
        await idb.put('jobs', job); showJob(job);
        if (retry) setTimeout(runQueue, job.attempts * 15000 + 100);
        if (!retry) break;
      }
    }
  } finally { running = false; }
}
async function enqueueVersion(project, data) {
  const versions = await idb.byIndex('versions', 'project', project.id);
  const numero = versions.reduce((m, v) => Math.max(m, v.numero), 0) + 1;
  const versionId = await idb.put('versions', { projectId: project.id, numero, created: Date.now(), ...data });
  await idb.put('jobs', { versionId, projectId: project.id, status: 'queued', created: Date.now() });
  runQueue();
}
function showJob(j) {
  if (state.editing?.id !== j.projectId && !(j.project && state.editing?.id === j.project.id)) return;
  $('#result').hidden = false; const s = $('#job-status');
  if (j.status === 'done') {
    const diff = j.version.seconds - j.project.duracion;
    s.className = 'status ok';
    s.textContent = `Locución lista: ${j.version.seconds} s (objetivo ${j.project.duracion} s${Math.abs(diff) > 2 ? `, ${diff > 0 ? 'sobran' : 'faltan'} ${Math.abs(diff).toFixed(1)} s` : ''}).`;
    audioRow($('#result-player'), j.project, j.version);
  } else if (j.status === 'error') { s.className = 'status err'; s.textContent = `Error: ${j.error}`; }
  else { s.className = 'status wait'; s.textContent = j.error ? `Reintentando (${j.error})…` : 'Generando con ElevenLabs…'; $('#result-player').innerHTML = ''; }
}

$('#generate').addEventListener('click', async () => {
  const texto = $('#f-texto').value.trim(), cliente = $('#f-cliente').value.trim(), titulo = $('#f-titulo').value.trim();
  if (!vault.secrets.elevenlabs) return toast('Pon la clave de ElevenLabs en Ajustes', true);
  if (!state.editing && (!cliente || !titulo)) return toast('Indica cliente y título', true);
  if (!texto) return toast('Escribe el texto de la cuña', true);
  if (!state.voice) return toast('Elige una voz', true);
  let p;
  if (state.editing) { p = await idb.get('projects', state.editing.id); p.duracion = dur(); await idb.put('projects', p); }
  else { p = { cliente, titulo, duracion: dur(), estado: 'borrador', created: Date.now(), updated: Date.now() }; p.id = await idb.put('projects', p); }
  setEditing(p); saveDraft();
  $('#result').hidden = false; $('#job-status').className = 'status wait'; $('#job-status').textContent = 'En cola…'; $('#result-player').innerHTML = '';
  await enqueueVersion(p, { texto, voiceId: state.voice.voice_id, voiceName: state.voice.name, model: modelFor(texto) });
});

// ================= Guardar en Archivos =================
// Safari en iOS no deja a una web elegir carpeta por su cuenta: se usa la hoja de Compartir → "Guardar en Archivos".
// share() debe llamarse en el mismo toque, por eso el MP3 se tiene cargado antes de pulsar.
const slug = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 50) || 'cuña';
const blobs = new Map();
async function audioRow(container, p, v) {
  const blob = await idb.get('audio', v.id); if (!blob) { container.innerHTML = '<p class="hint">Audio no disponible</p>'; return; }
  blobs.set(v.id, { blob, url: URL.createObjectURL(blob), p, v });
  container.innerHTML = `<div class="audio-row" data-v="${v.id}">
    <button class="btn primary small" data-act="play">▶ Escuchar</button>
    <button class="btn small" data-act="save">Guardar edición en Archivos</button>
    <button class="btn small" data-act="final">Guardar como definitiva</button></div>`;
}
function share(blob, name) {
  const file = new File([blob], name, { type: 'audio/mpeg' });
  if (navigator.canShare?.({ files: [file] })) {
    return navigator.share({ files: [file] }).then(() => true).catch((e) => { if (e.name !== 'AbortError') toast('No se pudo abrir Guardar en Archivos', true); return false; });
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; document.body.append(a); a.click(); a.remove();
  return Promise.resolve(true);
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('.audio-row [data-act]'); if (!b) return;
  const it = blobs.get(Number(b.closest('.audio-row').dataset.v)); if (!it) return;
  const base = `${slug(it.p.cliente)}_${slug(it.p.titulo)}`;
  if (b.dataset.act === 'play') return playUrl(it.url, null);
  if (b.dataset.act === 'save') return share(it.blob, `${base}_v${it.v.numero}.mp3`);
  if (b.dataset.act === 'final') share(it.blob, `${base}_DEFINITIVA.mp3`).then(async (ok) => {
    if (!ok) return; const p = await idb.get('projects', it.p.id); p.estado = 'definitiva'; p.definitiva = it.v.numero; p.updated = Date.now();
    await idb.put('projects', p); toast('Marcada como definitiva'); if (!$('#tab-proyectos').hidden) loadProjects();
  });
});

// ================= Mis cuñas =================
async function loadProjects() {
  const list = (await idb.all('projects')).sort((a, b) => b.updated - a.updated);
  $('#projects').innerHTML = list.length ? list.map((p) => `<li><div><strong>${esc(p.cliente)}</strong> · ${esc(p.titulo)}
    <div class="hint">${p.duracion} s · ${new Date(p.updated).toLocaleDateString('es-ES')}</div></div>
    <div><span class="badge ${p.estado === 'definitiva' ? 'definitiva' : 'edicion'}">${esc(p.estado)}</span> <button class="btn small" data-open="${p.id}">Abrir</button></div></li>`).join('')
    : '<li class="hint">Todavía no hay cuñas.</li>';
}
$('#projects').addEventListener('click', async (e) => {
  const id = Number(e.target.closest('[data-open]')?.dataset.open); if (!id) return;
  const p = await idb.get('projects', id), vs = (await idb.byIndex('versions', 'project', id)).sort((a, b) => b.numero - a.numero);
  const d = $('#project-detail'); d.hidden = false;
  d.innerHTML = `<h2>${esc(p.cliente)} · ${esc(p.titulo)}</h2>
    <button class="btn primary small" data-edit>Editar (nueva edición)</button> <button class="btn small" data-del>Borrar cuña</button>
    ${vs.map((v) => `<div class="version"><strong>Edición ${v.numero}</strong>${p.definitiva === v.numero ? ' · <span class="badge definitiva">definitiva</span>' : ''}
      · ${esc(v.voiceName || '')} ${v.seconds ? `· ${v.seconds} s` : '· pendiente'}<pre>${esc(v.texto)}</pre><div data-row="${v.id}"></div></div>`).join('')}`;
  for (const v of vs) if (v.seconds) audioRow(d.querySelector(`[data-row="${v.id}"]`), p, v);
  d.querySelector('[data-edit]').onclick = () => {
    const last = vs[0];
    $('#f-cliente').value = p.cliente; $('#f-titulo').value = p.titulo; $('#f-texto').value = last?.texto || ''; $('#f-dur').value = p.duracion;
    state.voice = last ? { voice_id: last.voiceId, name: last.voiceName } : state.voice;
    setEditing(p); syncChips(); updateMeter(); renderSelected(); renderVoices(); saveDraft();
    $('#result').hidden = true; $('.tab[data-tab="nueva"]').click(); scrollTo({ top: 0, behavior: 'smooth' });
  };
  d.querySelector('[data-del]').onclick = () => confirmModal(`¿Borrar "${p.titulo}" y sus ${vs.length} ediciones de este aparato?`, 'Borrar', async () => {
    for (const v of vs) { await idb.del('audio', v.id); await idb.del('versions', v.id); }
    await idb.del('projects', p.id); d.hidden = true; if (state.editing?.id === p.id) setEditing(null); loadProjects();
  });
  d.scrollIntoView({ behavior: 'smooth' });
});

// ================= Ciclo de vida en iOS =================
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { state.hiddenAt = Date.now(); if (vault.secrets) saveDraft(); stopAudio(); return; }
  if (vault.key && state.hiddenAt && Date.now() - state.hiddenAt > AUTOLOCK_MS) return showLock();
  // iOS corta las descargas en segundo plano: lo que quedó "generando" vuelve a la cola.
  if (vault.secrets) idb.all('jobs').then(async (js) => { for (const j of js) if (j.status === 'running' && !running) { j.status = 'queued'; await idb.put('jobs', j); } runQueue(); });
});

const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
if (isIOS && !standalone && !localStorage.getItem('cas:hint')) $('#install-hint').hidden = false;
$('[data-close-hint]').addEventListener('click', () => { $('#install-hint').hidden = true; localStorage.setItem('cas:hint', '1'); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

// Al arrancar, los trabajos que quedaron a medias (app cerrada) vuelven a la cola.
idb.all('jobs').then(async (js) => { for (const j of js) if (j.status === 'running') { j.status = 'queued'; await idb.put('jobs', j); } }).finally(showLock);
}
