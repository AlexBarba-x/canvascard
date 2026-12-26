// INDIGO server — static site + /api/indigo proxy to Anthropic Messages API
// Node stdlib only. Serves /Users/parkerplay/.openclaw/canvas on :8901.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// On Render, serve static files from the app directory (where server.js lives)
const STATIC_ROOT = process.env.STATIC_ROOT || path.join(__dirname, '..');
const PORT = Number(process.env.INDIGO_PORT) || 8901;
const MODEL = process.env.INDIGO_MODEL || 'claude-sonnet-4-5';
const MAX_BODY = 20 * 1024 * 1024; // 20MB
const MAX_HISTORY = 20; // ~10 turns

// ---- system prompt ----
const SYSTEM_PROMPT = fs.readFileSync(path.join(__dirname, 'INDIGO-SYSTEM-PROMPT.md'), 'utf8');

// ---- API key resolution (never printed) ----
function deepFindKey(obj) {
  const stack = [obj];
  while (stack.length) {
    const o = stack.pop();
    if (!o || typeof o !== 'object') continue;
    for (const v of Object.values(o)) {
      if (typeof v === 'string' && v.startsWith('sk-ant-')) return v;
      if (v && typeof v === 'object') stack.push(v);
    }
  }
  return null;
}
function resolveApiKey() {
  if (process.env.ANTHROPIC_API_KEY) return process.env.ANTHROPIC_API_KEY;
  const candidates = [
    path.join(os.homedir(), '.openclaw', 'openclaw.json'),
    path.join(os.homedir(), '.openclaw', 'agents', 'main', 'agent', 'auth-profiles.json'),
  ];
  // also any auth-profiles backup files
  try {
    const dir = path.join(os.homedir(), '.openclaw', 'agents', 'main', 'agent');
    for (const f of fs.readdirSync(dir)) {
      if (f.startsWith('auth-profiles.json')) candidates.push(path.join(dir, f));
    }
  } catch {}
  for (const file of candidates) {
    try {
      const key = deepFindKey(JSON.parse(fs.readFileSync(file, 'utf8')));
      if (key) return key;
    } catch {}
  }
  return null;
}
const API_KEY = resolveApiKey();
if (!API_KEY) {
  console.error('[indigo] no Anthropic API key found (set ANTHROPIC_API_KEY); chat/moderation will return 503');
} else {
  console.log('[indigo] API key loaded (length ' + API_KEY.length + ')');
}
function requireApiKey(res) {
  if (API_KEY) return true;
  res.writeHead(503, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Indigo is resting right now — try again in a moment.' }));
  return false;
}

// ---- static file serving ----
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.json': 'application/json', '.woff2': 'font/woff2',
};
function serveStatic(req, res) {
  let urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (urlPath === '/') urlPath = '/index.html';
  const filePath = path.normalize(path.join(STATIC_ROOT, urlPath));
  if (!filePath.startsWith(STATIC_ROOT)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
    res.end(data);
  });
}

// ---- API handler ----
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('Payload too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// ---- usage limits (protect artists + the AI bill) ----
// Per DEVICE (each browser makes a random device id), so a family or a class on the same
// Wi-Fi each get their own messages. Package buyers get an Indigo pass code with a higher limit
// (shared across their devices). Days reset at midnight Eastern. Counts are saved to disk.
const TIER_LIMITS = { free: 25, starter: 40, studio: 60, gallery: 100 };
const TIER_NAMES = { free: 'Free', starter: 'Starter', studio: 'Studio', gallery: 'Gallery' };
const IP_DAILY_CAP = Number(process.env.INDIGO_IP_CAP) || 1500;          // abuse guard per network
const MAX_IMAGE_B64 = 8 * 1024 * 1024 * 4 / 3;                          // ~8MB image
const PASS_FILE = process.env.INDIGO_PASS_FILE || path.join(process.env.DATA_DIR || path.join(os.homedir(), '.openclaw/workspace/canvascard'), 'indigo-passes.json');
const USAGE_FILE = path.join(__dirname, 'usage.json');
function dayKey() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date()); } // YYYY-MM-DD Eastern
let usageDb = { day: dayKey(), counts: {} };
try { const u = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8')); if (u && u.day === usageDb.day && u.counts) usageDb = u; } catch (e) {}
let usageSaveT = null;
function saveUsageSoon() {
  clearTimeout(usageSaveT);
  usageSaveT = setTimeout(() => { try { fs.writeFileSync(USAGE_FILE + '.tmp', JSON.stringify(usageDb)); fs.renameSync(USAGE_FILE + '.tmp', USAGE_FILE); } catch (e) {} }, 500);
}
function counts() { const d = dayKey(); if (usageDb.day !== d) usageDb = { day: d, counts: {} }; return usageDb.counts; }
let passCache = { mtime: 0, data: {} };
function loadPasses() {
  try { const st = fs.statSync(PASS_FILE); if (st.mtimeMs !== passCache.mtime) passCache = { mtime: st.mtimeMs, data: JSON.parse(fs.readFileSync(PASS_FILE, 'utf8')) || {} }; }
  catch (e) { passCache = { mtime: 0, data: {} }; }
  return passCache.data;
}
function clientIp(req) { return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '?').split(',')[0].trim(); }
// who is asking, and how much they get
function whoIs(req) {
  const ip = clientIp(req);
  const dev = String(req.headers['x-cc-device'] || '');
  const code = String(req.headers['x-cc-indigo-pass'] || '').trim().toUpperCase();
  let tier = 'free', key = /^[a-z0-9-]{16,64}$/i.test(dev) ? 'dev:' + dev : 'ip:' + ip, passStatus = '';
  if (code) {
    const p = loadPasses()[code];
    if (p && !p.revoked && TIER_LIMITS[p.tier]) { tier = p.tier; key = 'pass:' + code; passStatus = 'ok'; }
    else passStatus = p && p.revoked ? 'revoked' : 'invalid';
  }
  return { ip, key, tier, limit: TIER_LIMITS[tier], passStatus };
}
function usageInfo(w) {
  const c = counts(); const used = (c[w.key] && c[w.key].msgs) || 0;
  return { used, limit: w.limit, left: Math.max(0, w.limit - used), tier: w.tier, tierName: TIER_NAMES[w.tier], pass: w.passStatus || undefined };
}
// returns an error message if over the limit, else counts the message
function takeUsage(w) {
  const c = counts();
  const me = c[w.key] || (c[w.key] = { msgs: 0 });
  const net = c['ipcap:' + w.ip] || (c['ipcap:' + w.ip] = { msgs: 0 });
  if (me.msgs >= w.limit) return w.tier === 'free'
    ? 'You\u2019ve used all ' + w.limit + ' of today\u2019s Indigo messages \u2014 they refill at midnight. Packages come with more Indigo time!'
    : 'You\u2019ve used all ' + w.limit + ' of today\u2019s Indigo messages \u2014 they refill at midnight. Keep painting in the meantime!';
  if (net.msgs >= IP_DAILY_CAP) return 'Indigo is very busy on this network today \u2014 try again tomorrow!';
  me.msgs++; net.msgs++; saveUsageSoon();
  return null;
}
// separate daily allowances for the behind-the-scenes photo checks (per device too)
function takeCheck(req, kind, max) {
  const w = whoIs(req), c = counts();
  const k = kind + ':' + w.key, ipk = kind + 'cap:' + w.ip;
  const me = c[k] || (c[k] = { msgs: 0 }), net = c[ipk] || (c[ipk] = { msgs: 0 });
  if (me.msgs >= max || net.msgs >= max * 40) return false;
  me.msgs++; net.msgs++; saveUsageSoon(); return true;
}

async function handleIndigo(req, res) {
  const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  let body;
  try { body = JSON.parse(await readBody(req)); }
  catch (e) { return json(e.message === 'Payload too large' ? 413 : 400, { error: e.message === 'Payload too large' ? 'Image too large (20MB max).' : 'Invalid JSON body.' }); }

  const { message, imageBase64, imageMediaType, history } = body || {};
  if (!message && !imageBase64) return json(400, { error: 'Provide a message or an image.' });
  if (imageBase64 && String(imageBase64).length > MAX_IMAGE_B64) return json(413, { error: 'That image is too big \u2014 try a smaller photo (under 8MB).' });
  if (imageMediaType && !/^image\/(jpeg|png|webp|gif)$/.test(imageMediaType)) return json(400, { error: 'Please share a JPG, PNG, or WebP image.' });
  const who = whoIs(req);
  if (who.passStatus === 'invalid' || who.passStatus === 'revoked') return json(403, { error: who.passStatus === 'revoked' ? 'That Indigo pass is no longer active (the order was cancelled).' : 'That Indigo pass code isn\u2019t right \u2014 check it and try again.', pass: who.passStatus, usage: usageInfo(Object.assign({}, who, { tier: 'free', limit: TIER_LIMITS.free, key: who.key })) });
  const limited = takeUsage(who);
  if (limited) return json(429, { error: limited, usage: usageInfo(who) });

  // build messages: sanitized history + new user turn
  const messages = [];
  if (Array.isArray(history)) {
    for (const h of history.slice(-MAX_HISTORY)) {
      if (h && (h.role === 'user' || h.role === 'assistant') && typeof h.content === 'string' && h.content.trim()) {
        messages.push({ role: h.role, content: h.content.slice(0, 8000) });
      }
    }
  }
  const content = [];
  if (imageBase64) {
    content.push({
      type: 'image',
      source: { type: 'base64', media_type: imageMediaType || 'image/jpeg', data: imageBase64 },
    });
  }
  content.push({ type: 'text', text: (message && String(message).slice(0, 2000)) || 'Could you give me feedback on this piece?' });
  messages.push({ role: 'user', content });

  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({ model: MODEL, max_tokens: 700, system: SYSTEM_PROMPT, messages }),
    });
    const data = await r.json();
    if (!r.ok) {
      console.error('[indigo] API error', r.status, data?.error?.message);
      return json(502, { error: data?.error?.message || 'Upstream API error.' });
    }
    const reply = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    return json(200, { reply, usage: usageInfo(who) });
  } catch (e) {
    console.error('[indigo] request failed:', e.message);
    return json(502, { error: 'Could not reach Indigo right now.' });
  }
}


// ---- artwork safety scan (all-ages) ----
// POST /api/moderate { imageBase64, imageMediaType } -> { allowed, category, reason }
const MOD_PROMPT = `You are the safety checker for CanvasCard, an ALL-AGES art platform used by children. Decide if this artwork image may become a printed trading card.
BLOCK (allowed=false) if it shows ANY of: nudity of any kind (including artistic/classical nudes, figure studies with exposed breasts, buttocks or genitals), sexual or suggestive content, gore or graphic injury/blood, hate symbols or hateful text, drugs/alcohol/smoking as a focus, weapons pointed at people in a threatening real-world way, self-harm, profanity written in the art, or visible personal information (full names with addresses, phone numbers, school names).
ALLOW: landscapes, portraits of clothed people, animals, still lifes, abstract art, fantasy/mythology, cartoon or mild fantasy action, spooky/Halloween art without gore, swimwear at a beach that is not sexualized.
If it is unclear, choose the safer answer for children.
Reply with ONLY compact JSON: {"allowed":true|false,"category":"ok|nudity|sexual|gore|hate|drugs|weapons|self_harm|profanity|personal_info|other","reason":"short kid-friendly reason"}`;
const modUsage = new Map();
async function handleModerate(req, res) {
  const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  let body;
  try { body = JSON.parse(await readBody(req)); } catch (e) { return json(400, { error: 'bad request' }); }
  const { imageBase64, imageMediaType } = body || {};
  if (!imageBase64) return json(400, { error: 'no image' });
  if (String(imageBase64).length > MAX_IMAGE_B64) return json(413, { error: 'image too large' });
  if (!takeCheck(req, 'mod', 60)) return json(429, { error: 'daily limit' });
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODEL, max_tokens: 150, system: MOD_PROMPT, messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: /^image\/(jpeg|png|webp|gif)$/.test(imageMediaType || '') ? imageMediaType : 'image/jpeg', data: imageBase64 } },
        { type: 'text', text: 'Check this artwork.' } ] }] })
    });
    const data = await r.json();
    if (!r.ok) return json(502, { error: 'scan unavailable' });
    const txt = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    const m = txt.match(/\{[\s\S]*\}/);
    const v = m ? JSON.parse(m[0]) : null;
    if (!v || typeof v.allowed !== 'boolean') return json(502, { error: 'scan unclear' });
    console.log('[moderate]', v.allowed ? 'allowed' : 'BLOCKED', v.category);
    return json(200, { allowed: v.allowed, category: String(v.category || ''), reason: String(v.reason || '').slice(0, 200) });
  } catch (e) {
    return json(502, { error: 'scan unavailable' });
  }
}


// ---- process verification (hours + AI-art check) ----
// POST /api/verify { mode, images:[{data,mediaType,label}], claimedMinutes, title }
//   mode 'session'  : before/after photos of one untimed session
//   mode 'process'  : progress photos backing "starting hours" (+ the finished piece)
//   mode 'artwork'  : the final artwork about to become a card (+ any progress photos)
//   mode 'progress' : a single timed-session progress photo
// -> { safe, aiGenerated:'unlikely'|'possible'|'likely', samePiece, plausible, verdict:'verified'|'review'|'blocked', reason }
const VERIFY_PROMPT = `You are the verification checker for CanvasCard, an ALL-AGES platform where artists (often kids) earn trading-card levels from REAL hours spent making HANDMADE art: painting, drawing, AND 3D art such as sculpture, pottery/ceramics, clay, and carving. 3D pieces are often photographed in front of a plain solid-color wall or backdrop — that is normal and fine, not a sign of digital art.
You receive one or more photos and a claim. Judge carefully and fairly. Kids' art is often messy, simple, or photographed badly — that is NORMAL and fine.
Return ONLY compact JSON with these keys:
- "safe": false if any image shows nudity (incl. artistic nudes), sexual content, gore, hate symbols, drugs, self-harm, written profanity, or visible personal info (addresses/phone numbers). Otherwise true.
- "aiGenerated": "likely" ONLY if the artwork clearly looks digitally AI-generated (e.g. glossy hyper-detailed rendering with typical AI artifacts, no physical medium texture, warped hands/text, looks like a screenshot of a digital image rather than a photo of a physical piece). "possible" if unsure. "unlikely" if it looks like a photo of real physical art (paper/canvas texture, brush strokes, pencil marks, clay/glaze/stone/wood texture, real lighting and shadows on a physical object, hands/table/backdrop in frame).
- "samePiece": true if all photos plausibly show the SAME physical artwork (at different stages) — false only if clearly different pieces. true if only one photo.
- "plausible": for claims of time spent, true unless the visible progress is OBVIOUSLY impossible for the claimed time (e.g. a finished detailed painting appearing in 5 minutes, or no visible change at all over many hours). Be generous: people paint at very different speeds.
- "reason": one short kid-friendly sentence.`;
const verifyUsage = new Map();
async function handleVerify(req, res) {
  const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  let body;
  try { body = JSON.parse(await readBody(req)); } catch (e) { return json(400, { error: 'bad request' }); }
  const mode = ['session', 'process', 'artwork', 'progress'].includes(body && body.mode) ? body.mode : 'artwork';
  const images = (Array.isArray(body && body.images) ? body.images : []).filter((i) => i && i.data).slice(0, 6);
  if (!images.length) return json(400, { error: 'no images' });
  if (images.some((i) => String(i.data).length > MAX_IMAGE_B64)) return json(413, { error: 'image too large' });
  if (!takeCheck(req, 'ver', 80)) return json(429, { error: 'daily limit' });
  const mins = Math.max(0, Number(body.claimedMinutes) || 0);
  const claim = mode === 'session' ? `Claim: the artist worked ${Math.round(mins)} minutes between the BEFORE and AFTER photos.`
    : mode === 'process' ? `Claim: these progress photos (in order) show the artist's process, totaling about ${(mins / 60).toFixed(1)} hours of work. The last image may be the finished piece.`
    : mode === 'progress' ? 'Claim: this is a progress photo taken during a timed painting session.'
    : 'Claim: this is the finished handmade artwork that will become a card. Any extra images are earlier progress photos of the same piece.';
  const content = [];
  images.forEach((im, i) => {
    content.push({ type: 'text', text: (im.label ? String(im.label).slice(0, 40) : 'Image ' + (i + 1)) + ':' });
    content.push({ type: 'image', source: { type: 'base64', media_type: /^image\/(jpeg|png|webp|gif)$/.test(im.mediaType || '') ? im.mediaType : 'image/jpeg', data: im.data } });
  });
  content.push({ type: 'text', text: claim + (body.title ? ' Title: "' + String(body.title).slice(0, 60) + '".' : '') });
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODEL, max_tokens: 220, system: VERIFY_PROMPT, messages: [{ role: 'user', content }] })
    });
    const data = await r.json();
    if (!r.ok) return json(502, { error: 'check unavailable' });
    const txt = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    const m = txt.match(/\{[\s\S]*\}/);
    const v = m ? JSON.parse(m[0]) : null;
    if (!v || typeof v.safe !== 'boolean') return json(502, { error: 'check unclear' });
    const ai = ['unlikely', 'possible', 'likely'].includes(v.aiGenerated) ? v.aiGenerated : 'possible';
    const same = v.samePiece !== false, plaus = v.plausible !== false;
    let verdict = 'verified';
    if (!v.safe || ai === 'likely') verdict = 'blocked';
    else if (ai === 'possible' || !same || ((mode === 'session' || mode === 'process') && !plaus)) verdict = 'review';
    console.log('[verify]', mode, verdict, 'ai=' + ai, 'same=' + same, 'plausible=' + plaus);
    return json(200, { safe: v.safe, aiGenerated: ai, samePiece: same, plausible: plaus, verdict, reason: String(v.reason || '').slice(0, 220) });
  } catch (e) {
    return json(502, { error: 'check unavailable' });
  }
}

// ---- server ----
http.createServer((req, res) => {
  if (req.url.startsWith('/api/verify')) {
    if (req.method === 'POST') { if (!requireApiKey(res)) return; return void handleVerify(req, res); }
    res.writeHead(405); return res.end();
  }
  if (req.url.startsWith('/api/moderate')) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (req.method === 'POST') { if (!requireApiKey(res)) return; return void handleModerate(req, res); }
    res.writeHead(405); return res.end();
  }
  if (req.url.startsWith('/api/indigo')) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-CC-Device, X-CC-Indigo-Pass');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (req.url.startsWith('/api/indigo/usage')) { const w = whoIs(req); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(Object.assign({ ok: true }, usageInfo(w.passStatus && w.passStatus !== 'ok' ? Object.assign({}, w, { tier: 'free', limit: TIER_LIMITS.free }) : w), { pass: w.passStatus || undefined }))); }
    if (req.method === 'POST') { if (!requireApiKey(res)) return; return void handleIndigo(req, res); }
    if (req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"status":"online"}'); }
    res.writeHead(405); return res.end();
  }
  if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res);
  res.writeHead(405); res.end();
}).listen(PORT, '127.0.0.1', () => console.log(`[indigo] serving ${STATIC_ROOT} + /api/indigo on http://127.0.0.1:${PORT}`));
