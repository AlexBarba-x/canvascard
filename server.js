// Canvas Card — static site server + print-order upload endpoint.
// Node stdlib only. Serves this directory on :8900 (python http.server drop-in)
// and accepts POST /api/print-upload to save print-ready PNGs for Parker.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 8900;
const ROOT = __dirname;
// DATA_DIR: persistent disk mount on Render (/data), or local path in dev
const DATA_DIR = process.env.DATA_DIR || path.join(process.env.HOME || '/tmp', '.openclaw/workspace/canvascard');
const ORDERS_DIR = process.env.ORDERS_DIR || path.join(DATA_DIR, 'print-orders');
const MAX_BODY = 25 * 1024 * 1024; // 25MB

// Optional: print screenshots use Puppeteer when it is installed. The site
// must still boot on Render without that native Chromium dependency.
let _puppeteer;
function getPuppeteer() {
  if (_puppeteer !== undefined) return _puppeteer;
  try {
    _puppeteer = require('puppeteer');
  } catch (e) {
    _puppeteer = null;
    console.warn('[render] puppeteer is not installed; print screenshots will be skipped');
  }
  return _puppeteer;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
};

function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function sanitize(s) {
  return String(s || 'card').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'card';
}

// Loads print-render.html?order=<dir>&side=<side> and screenshots the
// 816x1116 page when a headless browser is available.
async function renderSideAsync(dirName, base, side) {
  const dir = path.join(ORDERS_DIR, dirName);
  const out = path.join(dir, base + '-' + side + '.png');
  const url = 'http://localhost:' + PORT + '/print-render.html?order=' +
    encodeURIComponent(dirName) + '&side=' + side;
  const puppeteer = getPuppeteer();
  if (!puppeteer) {
    console.warn('[render] skipped', side, 'for', dirName, '(puppeteer is not installed)');
    return null;
  }
  let browser;
  try {
    browser = await puppeteer.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu',
             '--disable-dev-shm-usage', '--hide-scrollbars'],
    });
    const page = await browser.newPage();
    await page.setViewport({ width: 816, height: 1116, deviceScaleFactor: 1 });
    await page.goto(url, { waitUntil: 'networkidle0', timeout: 60000 });
    // Extra wait for fonts/images to fully render
    await new Promise((r) => setTimeout(r, 2000));
    await page.screenshot({ path: out, type: 'png', clip: { x: 0, y: 0, width: 816, height: 1116 } });
    const st = fs.statSync(out);
    console.log('[render] wrote', out, '(' + st.size + ' bytes)');
    return out;
  } finally {
    if (browser) { try { await browser.close(); } catch (e) {} }
  }
}
function renderSide(dirName, base, side, cb) {
  renderSideAsync(dirName, base, side).then((out) => cb(null, out)).catch((e) => {
    console.error('[render] FAILED', side, e.message);
    logIssue('server', 'Print render failed: ' + e.message, { file: base + '-' + side + '.png' });
    cb(e);
  });
}

function renderProject(dirName, base) {
  renderSide(dirName, base, 'front', (e1) => {
    renderSide(dirName, base, 'back', (e2) => {
      if (!e1 && !e2) console.log('[render] complete for', dirName);
    });
  });
}

// GET /api/print-order/<dir>/project.json — read-only, used by print-render.html
function handleOrderFile(res, dirName) {
  const safe = path.basename(String(dirName || ''));
  const fp = path.join(ORDERS_DIR, safe, 'project.json');
  fs.readFile(fp, (err, buf) => {
    if (err) return sendJSON(res, 404, { ok: false, error: 'not found' });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(buf);
  });
}

function handleUpload(req, res) {
  let size = 0;
  const chunks = [];
  let aborted = false;
  req.on('data', (c) => {
    size += c.length;
    if (size > MAX_BODY) {
      aborted = true;
      sendJSON(res, 413, { ok: false, error: 'payload too large' });
      req.destroy();
      return;
    }
    chunks.push(c);
  });
  req.on('end', () => {
    if (aborted) return;
    let data;
    try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch (e) { return sendJSON(res, 400, { ok: false, error: 'invalid JSON' }); }

    // New path: raw project data -> save + render server-side in Chrome.
    if (data.project && typeof data.project === 'object') {
      const stamp2 = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
      const base = sanitize(data.title || data.project.title);
      const dirName = stamp2 + '-' + base;
      const dir2 = path.join(ORDERS_DIR, dirName);
      try {
        fs.mkdirSync(dir2, { recursive: true });
        fs.writeFileSync(path.join(dir2, 'project.json'), JSON.stringify(data.project, null, 2));
        fs.writeFileSync(path.join(dir2, 'meta.json'), JSON.stringify({
          title: data.title || data.project.title || 'Untitled',
          level: data.level || '',
          cardNo: data.cardNo || data.project.cardNo || null,
          receivedAt: new Date().toISOString(),
          renderedBy: 'server (headless Chrome)',
          files: [base + '-front.png', base + '-back.png']
        }, null, 2));
      } catch (e) { return sendJSON(res, 500, { ok: false, error: 'write failed' }); }
      console.log('[print-upload] project saved', dir2);
      sendJSON(res, 200, { ok: true, rendering: true, dir: dirName });
      queueRender(dirName, base); // background render (one Chrome at a time)
      return;
    }

    const files = Array.isArray(data.files) ? data.files : [];
    if (!files.length) return sendJSON(res, 400, { ok: false, error: 'no files' });

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
    const dir = path.join(ORDERS_DIR, stamp + '-' + sanitize(data.title));
    try { fs.mkdirSync(dir, { recursive: true }); }
    catch (e) { return sendJSON(res, 500, { ok: false, error: 'mkdir failed' }); }

    const saved = [];
    try {
      for (const f of files) {
        const m = /^data:image\/png;base64,(.+)$/.exec(String(f.dataUrl || ''));
        if (!m) return sendJSON(res, 400, { ok: false, error: 'expected PNG dataURL: ' + f.name });
        const name = sanitize(path.basename(String(f.name || 'file'), '.png')) + '.png';
        const fp = path.join(dir, name);
        fs.writeFileSync(fp, Buffer.from(m[1], 'base64'));
        saved.push(fp);
      }
      const metaPath = path.join(dir, 'meta.json');
      fs.writeFileSync(metaPath, JSON.stringify({
        title: data.title || 'Untitled',
        level: data.level || '',
        cardNo: data.cardNo || null,
        receivedAt: new Date().toISOString(),
        files: saved.map((p) => path.basename(p))
      }, null, 2));
      saved.push(metaPath);
    } catch (e) {
      return sendJSON(res, 500, { ok: false, error: 'write failed' });
    }
    console.log('[print-upload] saved', dir);
    sendJSON(res, 200, { ok: true, saved });
  });
  req.on('error', () => {});
}

function serveStatic(req, res) {
  let urlPath;
  try { urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname); }
  catch (e) { res.writeHead(400); return res.end('bad request'); }
  if (urlPath.endsWith('/')) urlPath += 'index.html';
  const fp = path.normalize(path.join(ROOT, urlPath));
  if (!fp.startsWith(ROOT + path.sep) && fp !== ROOT) {
    res.writeHead(403); return res.end('forbidden');
  }
  fs.stat(fp, (err, st) => {
    if (err || !st.isFile()) {
      if (!err && st.isDirectory()) {
        res.writeHead(301, { Location: urlPath + '/' });
        return res.end();
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('404 not found');
    }
    const ext = path.extname(fp).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    // Range support: browsers need 206 partial responses to seek video
    // (the reveal starts reveal.mp4 at 6.0s to match the pack poster).
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m && (m[1] !== '' || m[2] !== '')) {
      let start = m[1] === '' ? Math.max(0, st.size - Number(m[2])) : Number(m[1]);
      let end = (m[1] !== '' && m[2] !== '') ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
      if (start > end || start >= st.size) {
        res.writeHead(416, { 'Content-Range': 'bytes */' + st.size });
        return res.end();
      }
      res.writeHead(206, {
        'Content-Type': type,
        'Content-Range': 'bytes ' + start + '-' + end + '/' + st.size,
        'Content-Length': end - start + 1,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-cache, no-transform'
      });
      return fs.createReadStream(fp, { start, end }).pipe(res);
    }
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': st.size,
      'Accept-Ranges': 'bytes',
      // no-transform: stops Cloudflare from injecting its analytics beacon (we promise no analytics)
      'Cache-Control': 'no-cache, no-transform'
    });
    fs.createReadStream(fp).pipe(res);
  });
}


// ================= Collection backup (cards must never disappear) =================
// The site keeps accounts in browser localStorage, which is per-browser and
// per-address. Every save is mirrored here so a collection survives switching
// browsers/addresses or cleared storage. Merge = union of projects by id.
const USERDATA_DIR = process.env.USERDATA_DIR || path.join(DATA_DIR, 'user-data');
const COLL_MAX = 80 * 1024 * 1024;
function collFile(email) {
  const e = String(email || '').trim().toLowerCase();
  if (!e || e.length > 200) return null;
  return path.join(USERDATA_DIR, e.replace(/[^a-z0-9@._+-]/g, '_') + '.json');
}
function projScore(p) {
  if (!p) return -1;
  return (p.status === 'generated' ? 1e9 : 0) + (p.image ? 1e8 : 0) + JSON.stringify(p).length;
}
function mergeUsers(a, b) {
  a = a || {}; b = b || {};
  const out = Object.assign({}, a, b);
  const byId = new Map();
  [].concat(a.projects || [], b.projects || []).forEach((p) => {
    if (!p || p.id === undefined || p.id === null) return;
    const k = String(p.id);
    const cur = byId.get(k);
    if (!cur || projScore(p) >= projScore(cur)) byId.set(k, Object.assign({}, cur || {}, p, { opened: (cur && cur.opened) || p.opened }));
  });
  out.projects = Array.from(byId.values());
  return out;
}
function readBody(req, max, cb) {
  let size = 0; const chunks = []; let dead = false;
  req.on('data', (c) => { size += c.length; if (size > max) { dead = true; req.destroy(); return cb(new Error('too large')); } chunks.push(c); });
  req.on('end', () => { if (!dead) cb(null, Buffer.concat(chunks).toString('utf8')); });
  req.on('error', (e) => { if (!dead) { dead = true; cb(e); } });
}
function handleCollection(req, res, email) {
  const fp = collFile(email);
  if (!fp) return sendJSON(res, 400, { ok: false, error: 'email required' });
  const readStored = () => { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } };
  if (req.method === 'GET') {
    const u = readStored();
    return u ? sendJSON(res, 200, { ok: true, user: u }) : sendJSON(res, 404, { ok: false });
  }
  if (req.method === 'POST') {
    return readBody(req, COLL_MAX, (err, txt) => {
      if (err) return sendJSON(res, 413, { ok: false, error: 'payload' });
      let incoming; try { incoming = JSON.parse(txt); } catch (e) { return sendJSON(res, 400, { ok: false, error: 'invalid JSON' }); }
      const merged = mergeUsers(readStored(), incoming);
      try {
        fs.mkdirSync(USERDATA_DIR, { recursive: true });
        const tmp = fp + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(merged));
        fs.renameSync(tmp, fp);
      } catch (e) { return sendJSON(res, 500, { ok: false, error: 'write failed' }); }
      sendJSON(res, 200, { ok: true, user: merged });
    });
  }
  sendJSON(res, 405, { ok: false });
}
// GET /api/recover-cards — latest saved copy of each card that was sent to print
function handleRecover(res) {
  let dirs = [];
  try { dirs = fs.readdirSync(ORDERS_DIR).filter((d) => /^\d{4}-\d{2}-\d{2}_/.test(d)).sort(); } catch (e) {}
  const latest = new Map();
  dirs.forEach((d) => {
    try {
      const p = JSON.parse(fs.readFileSync(path.join(ORDERS_DIR, d, 'project.json'), 'utf8'));
      if (p && p.title) latest.set(String(p.title).toLowerCase(), p);
    } catch (e) {}
  });
  const cards = Array.from(latest.values()).map((p) => {
    const slug = String(p.title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const c = Object.assign({}, p);
    delete c.levelName;
    c.id = 'rec-' + slug; c.status = 'generated'; c.opened = true;
    if (!Array.isArray(c.sessions)) c.sessions = [];
    return c;
  });
  sendJSON(res, 200, { ok: true, cards });
}


// ================= Customer orders + Creator dashboard =================
// Every order placed on the site is saved here (grouped by week, Mon–Sun,
// America/New_York) so the weekly print run can be placed at MPC — one pack
// per order. Each card in an order is also saved as a print job and rendered
// to front/back PNGs. Only the creator account can read orders.
const crypto = require('crypto');
const CCMod = require('./cc-design/cc-moderation.js');
const CC_DATA = DATA_DIR;
const CUST_ORDERS_DIR = path.join(CC_DATA, 'orders');
// ---- Indigo passes: every package order gets a code with more daily Indigo messages ----
const INDIGO_PASS_FILE = path.join(CC_DATA, 'indigo-passes.json');
const INDIGO_TIER_MSGS = { starter: 40, studio: 60, gallery: 100 };
const TIER_RANK = { starter: 1, studio: 2, gallery: 3 };
function loadIndigoPasses() { try { return JSON.parse(fs.readFileSync(INDIGO_PASS_FILE, 'utf8')) || {}; } catch (e) { return {}; } }
function saveIndigoPasses(db) { const tmp = INDIGO_PASS_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(db, null, 2)); fs.renameSync(tmp, INDIGO_PASS_FILE); }
function newIndigoPass(tier, orderNo, account) {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const db = loadIndigoPasses();
  let code;
  do { const b = crypto.randomBytes(8); code = 'INDIGO-' + Array.from(b.slice(0, 4), (x) => A[x % A.length]).join('') + '-' + Array.from(b.slice(4), (x) => A[x % A.length]).join(''); } while (db[code]);
  db[code] = { tier, orderNo, account, created: new Date().toISOString(), revoked: false };
  saveIndigoPasses(db);
  return code;
}
function revokeIndigoPass(o) {
  if (!o || !o.indigoPass) return;
  try { const db = loadIndigoPasses(); if (db[o.indigoPass]) { db[o.indigoPass].revoked = true; db[o.indigoPass].revokedAt = new Date().toISOString(); saveIndigoPasses(db); } } catch (e) { logIssue('server', 'Could not revoke Indigo pass: ' + e.message); }
}
const CREATOR_FILE = path.join(CC_DATA, 'creator.json');
const CREATOR_EMAIL = 'sydney@canvascard.ai';
const ORDER_MAX = 80 * 1024 * 1024;
const ORDER_STATUSES = ['New', 'Ordered at MPC', 'Shipped', 'Cancelled', 'Refunded'];
const TERMS_VERSION = '2026-11-06c';

function nyParts(d) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' });
  const o = {}; f.formatToParts(d).forEach((x) => { o[x.type] = x.value; }); return o;
}
function weekKey(d) {
  const o = nyParts(d);
  const dt = new Date(Date.UTC(+o.year, +o.month - 1, +o.day));
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(o.weekday);
  dt.setUTCDate(dt.getUTCDate() - ((wd + 6) % 7));
  return dt.toISOString().slice(0, 10); // Monday of that week
}
function newOrderNo() {
  const o = nyParts(new Date());
  return 'CC-' + o.year.slice(2) + o.month + o.day + '-' + crypto.randomBytes(2).toString('hex').toUpperCase();
}
function str(v, max) { return String(v == null ? '' : v).trim().slice(0, max || 200); }
function readBodyJSON(req, max, cb) {
  let size = 0; const chunks = []; let dead = false;
  req.on('data', (c) => { size += c.length; if (size > max) { dead = true; req.destroy(); cb(new Error('too large')); return; } chunks.push(c); });
  req.on('end', () => { if (dead) return; try { cb(null, JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { cb(e); } });
  req.on('error', (e) => { if (!dead) { dead = true; cb(e); } });
}

// one headless-Chrome render at a time
const renderQueue = []; let rendering = false;
function queueRender(dirName, base) { renderQueue.push([dirName, base]); pumpRender(); }
function pumpRender() {
  if (rendering || !renderQueue.length) return;
  rendering = true;
  const [dirName, base] = renderQueue.shift();
  renderSide(dirName, base, 'front', () => renderSide(dirName, base, 'back', () => { rendering = false; pumpRender(); }));
}

function handleNewOrder(req, res) {
  readBodyJSON(req, ORDER_MAX, (err, data) => {
    if (err) return sendJSON(res, 400, { ok: false, error: 'bad request' });
    const ship = data.shipping || {};
    const need = ['name', 'line1', 'city', 'state', 'zip', 'country'];
    for (const k of need) if (!str(ship[k])) return sendJSON(res, 400, { ok: false, error: 'missing shipping ' + k });
    const email = str(data.email, 200).toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return sendJSON(res, 400, { ok: false, error: 'invalid email' });
    const items = Array.isArray(data.items) ? data.items.slice(0, 200) : [];
    const sleeves = Math.max(0, Math.min(50, parseInt(data.sleeves, 10) || 0));
    const cases = Math.max(0, Math.min(50, parseInt(data.cases, 10) || 0));
    const PATCHES_OPEN = false; // patches are Coming Soon; flip with cart.html PATCHES_OPEN
    const pin = (PATCHES_OPEN && data.patches && typeof data.patches === 'object') ? data.patches : {};
    const patches = {};
    ['logo', 'indigo', 'oneofone'].forEach((k) => { const n = Math.max(0, Math.min(20, parseInt(pin[k], 10) || 0)); if (n) patches[k] = n; });
    const patchCount = Object.values(patches).reduce((a, b) => a + b, 0);
    if (!items.length && !sleeves && !cases && !patchCount) return sendJSON(res, 400, { ok: false, error: 'empty order' });
    if (!data.policy || !str(data.policy.agreedAt)) return sendJSON(res, 400, { ok: false, error: 'policy agreement required' });

    // all-ages text check on card text (titles, signatures) — never on real names/addresses
    for (const it of items) {
      const pj = (it && it.project) || {};
      for (const t of [pj.title || (it && it.title), pj.signature]) {
        if (t && !CCMod.check(t).ok) return sendJSON(res, 400, { ok: false, error: 'inappropriate', title: str(pj.title || (it && it.title), 80) });
      }
    }
    const now = new Date();
    const week = weekKey(now);
    const orderNo = newOrderNo();
    const custToken = crypto.randomBytes(16).toString('hex');
    const order = {
      orderNo, week, placedAt: now.toISOString(), status: 'New',
      account: email, paymentMethod: str(data.paymentMethod, 40), testOrder: true,
      customerTokenHash: crypto.createHash('sha256').update(custToken).digest('hex'),
      shipping: {
        name: str(ship.name), line1: str(ship.line1), line2: str(ship.line2), city: str(ship.city, 100),
        state: str(ship.state, 60), zip: str(ship.zip, 20), country: str(ship.country, 60)
      },
      policyAgreement: {
        agreedAtClient: str(data.policy && data.policy.agreedAt, 40),
        recordedAt: now.toISOString(),
        termsVersion: str(data.policy && data.policy.version, 20) || TERMS_VERSION,
        textShown: str(data.policy && data.policy.text, 2000),
        ip: String(clientIp(req) || '').slice(0, 64),
        userAgent: str(req.headers['user-agent'], 300)
      },
      tracking: null, notes: [], history: [{ at: now.toISOString(), by: 'customer', event: 'Order placed' }],
      sleeves, cases: cases || undefined, patches: patchCount ? patches : undefined, totals: {
        subtotal: Number(data.totals && data.totals.subtotal) || 0,
        shipping: Number(data.totals && data.totals.shipping) || 0,
        total: Number(data.totals && data.totals.total) || 0
      },
      items: []
    };
    const renders = [];
    items.forEach((it, i) => {
      if (it && it.type === 'package') {
        order.items.push({ type: 'package', tier: str(it.tier, 20), title: str(it.title, 80), unit: Number(it.unit) || 0, qty: 1 });
        return;
      }
      const proj = (it && typeof it.project === 'object' && it.project) || {};
      const base = sanitize(proj.title || it.title);
      const dirName = 'order-' + orderNo + '-' + (i + 1) + '-' + base;
      const entry = {
        type: 'card', title: str(proj.title || it.title, 120) || 'Untitled', level: str(it.level, 30),
        qty: Math.max(1, Math.min(20, parseInt(it.qty, 10) || 1)), unit: Number(it.unit) || 0,
        credited: parseInt(it.credited, 10) || 0, printDir: dirName,
        artworkCheck: (proj.moderation && proj.moderation.status) || (proj.image ? 'unchecked' : 'no-image'),
        imageRes: (proj.imageRes && proj.imageRes.w && proj.imageRes.h) ? { w: parseInt(proj.imageRes.w, 10) || 0, h: parseInt(proj.imageRes.h, 10) || 0 } : null,
        proof: {
          startingHours: Number(proj.hours) || 0,
          startingPhotos: Array.isArray(proj.processPhotos) ? proj.processPhotos.length : 0,
          startingCheck: (proj.hoursProof && proj.hoursProof.status) || ((Number(proj.hours) || 0) > 0 ? 'none' : ''),
          sessionsNeedingReview: (Array.isArray(proj.sessions) ? proj.sessions : []).filter((x) => x && x.manual && x.verdict !== 'verified').length,
          artworkAi: (proj.moderation && proj.moderation.aiGenerated) || '',
          artworkReason: str(proj.moderation && proj.moderation.reason, 200)
        },
        files: [base + '-front.png', base + '-back.png']
      };
      order.items.push(entry);
      renders.push({ dirName, base, proj, entry });
    });
    try {
      const wdir = path.join(CUST_ORDERS_DIR, week);
      fs.mkdirSync(wdir, { recursive: true });
      renders.forEach((r) => {
        const d = path.join(ORDERS_DIR, r.dirName);
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, 'project.json'), JSON.stringify(r.proj));
        fs.writeFileSync(path.join(d, 'meta.json'), JSON.stringify({ title: r.entry.title, level: r.entry.level, orderNo, receivedAt: order.placedAt, files: r.entry.files }, null, 2));
      });
      const pkgTier = order.items.filter((it) => it.type === 'package' && INDIGO_TIER_MSGS[it.tier]).map((it) => it.tier)
        .sort((a, b) => TIER_RANK[b] - TIER_RANK[a])[0];
      if (pkgTier) { try { order.indigoPass = newIndigoPass(pkgTier, orderNo, order.account); order.indigoTier = pkgTier; } catch (e) { logIssue('server', 'Could not make an Indigo pass: ' + e.message); } }
      fs.writeFileSync(path.join(wdir, orderNo + '.json'), JSON.stringify(order, null, 2));
    } catch (e) { logIssue('server', 'Could not save an order: ' + e.message); return sendJSON(res, 500, { ok: false, error: 'could not save order' }); }
    console.log('[order] saved', orderNo, 'week', week, order.items.length, 'items');
    sendJSON(res, 200, { ok: true, orderNo, week, token: custToken, indigoPass: order.indigoPass, indigoTier: order.indigoTier });
    renders.forEach((r) => queueRender(r.dirName, r.base));
    setTimeout(() => { sendOrderEmail('order-confirmation', order); sendOrderEmail('new-order', order); }, 50);
  });
}

function findOrderFile(orderNo) {
  if (!/^CC-[0-9A-F-]+$/i.test(orderNo || '')) return null;
  let weeks = [];
  try { weeks = fs.readdirSync(CUST_ORDERS_DIR).filter((w) => /^\d{4}-\d{2}-\d{2}$/.test(w)); } catch (e) { return null; }
  for (const w of weeks) {
    const fp = path.join(CUST_ORDERS_DIR, w, path.basename(orderNo) + '.json');
    if (fs.existsSync(fp)) return fp;
  }
  return null;
}
function loadOrderForCustomer(d) {
  const fp = findOrderFile(d && d.orderNo);
  if (!fp) return null;
  let o; try { o = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; }
  const h = crypto.createHash('sha256').update(String(d.token || '')).digest('hex');
  if (!o.customerTokenHash || o.customerTokenHash.length !== h.length ||
      !crypto.timingSafeEqual(Buffer.from(o.customerTokenHash), Buffer.from(h))) return null;
  return { fp, o };
}
function publicStatus(o) {
  return { orderNo: o.orderNo, week: o.week, status: o.status, tracking: o.tracking || null,
           cancelledAt: o.cancelledAt || null, refundStatus: o.refundStatus || null };
}
// POST /api/orders/status {orderNo, token}  ·  POST /api/orders/cancel {orderNo, token}
function handleCustomerOrder(req, res, action) {
  readBodyJSON(req, 10000, (err, d) => {
    if (err) return sendJSON(res, 400, { ok: false });
    const found = loadOrderForCustomer(d);
    if (!found) return sendJSON(res, 404, { ok: false, error: 'order not found' });
    const o = found.o;
    if (action === 'status') return sendJSON(res, 200, Object.assign({ ok: true }, publicStatus(o)));
    if (o.status !== 'New') {
      return sendJSON(res, 409, Object.assign({ ok: false, error: o.status === 'Cancelled' || o.status === 'Refunded' ? 'already cancelled' : 'printing' }, publicStatus(o)));
    }
    const now = new Date().toISOString();
    o.status = 'Cancelled'; o.cancelledAt = now; o.cancelledBy = 'customer'; o.refundStatus = 'Refund due';
    revokeIndigoPass(o);
    (o.history = o.history || []).push({ at: now, by: 'customer', event: 'Cancelled by customer (full refund due)' });
    try { fs.writeFileSync(found.fp, JSON.stringify(o, null, 2)); } catch (e) { return sendJSON(res, 500, { ok: false }); }
    console.log('[order] cancelled by customer', o.orderNo);
    sendJSON(res, 200, Object.assign({ ok: true }, publicStatus(o)));
    setTimeout(() => { sendOrderEmail('cancelled', o); sendOrderEmail('cancelled-notice', o); }, 50);
  });
}


// ================= Order emails =================
// Every order email is rendered and saved to email-outbox/ (and logged on the
// order). When an email service key is configured (RESEND_API_KEY + a verified
// sending domain in EMAIL_FROM), it is also actually sent. Until then emails
// are "saved, not sent" so nothing is lost and the creator can preview them.
const EMAIL_OUTBOX = path.join(CC_DATA, 'email-outbox');
const SUPPORT_EMAIL = 'sydney@canvascard.ai';
const EMAIL_FROM = process.env.EMAIL_FROM || 'Canvas Card <orders@canvascard.ai>';
const SITE_URL = (process.env.SITE_URL || 'https://canvascard.ai').replace(/\/$/, '');
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function money(n) { return '$' + (Number(n) || 0).toFixed(2); }
const TRACK_URLS = { USPS: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=', UPS: 'https://www.ups.com/track?tracknum=', FedEx: 'https://www.fedex.com/fedextrack/?trknbr=' };
function sundayOfWeek(week) {
  const d = new Date(week + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 6);
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
}
function itemsTable(o) {
  const rows = (o.items || []).map((it) => it.type === 'package'
    ? '<tr><td>' + esc(it.title) + '</td><td align="right">' + money(it.unit) + '</td></tr>'
    : '<tr><td>' + esc(it.title) + ' <span style="color:#8a8494">· ' + esc(it.level) + ' · × ' + it.qty + '</span></td><td align="right">' +
      (it.credited >= it.qty ? 'package credit' : money(it.unit * (it.qty - (it.credited || 0)))) + '</td></tr>');
  if (o.sleeves) rows.push('<tr><td>Card sleeves (pack of 50) × ' + o.sleeves + '</td><td align="right">' + money(14.99 * o.sleeves) + '</td></tr>');
  if (o.cases) rows.push('<tr><td>Magnetic display case × ' + o.cases + '</td><td align="right">' + money(4.99 * o.cases) + '</td></tr>');
  const freeCases = (o.items || []).reduce((n, it) => n + (it.type === 'card' && it.level === 'One of One' ? (it.qty || 1) : 0), 0);
  if (freeCases) rows.push('<tr><td>Magnetic display case × ' + freeCases + ' <span style="color:#8a8494">· free with your One of One</span></td><td align="right">Free</td></tr>');
  const PATCH_NAMES = { logo: 'Canvas Card logo patch', indigo: 'Indigo\u2019s Seal patch', oneofone: 'One of One patch' };
  Object.keys(o.patches || {}).forEach((k) => rows.push('<tr><td>' + esc(PATCH_NAMES[k] || k) + ' × ' + o.patches[k] + '</td><td align="right">' + money(6.99 * o.patches[k]) + '</td></tr>'));
  const t = o.totals || {};
  rows.push('<tr><td style="color:#8a8494">Shipping</td><td align="right" style="color:#8a8494">' + (t.shipping ? money(t.shipping) : 'Free') + '</td></tr>');
  rows.push('<tr><td><b>Total</b></td><td align="right"><b>' + money(t.total) + '</b></td></tr>');
  return '<table width="100%" cellpadding="6" cellspacing="0" style="border-collapse:collapse;font-size:15px">' + rows.join('') + '</table>';
}
function shipTo(o) {
  const s = o.shipping || {};
  return esc(s.name) + '<br>' + esc(s.line1) + (s.line2 ? '<br>' + esc(s.line2) : '') + '<br>' + esc(s.city) + ', ' + esc(s.state) + ' ' + esc(s.zip) + '<br>' + esc(s.country);
}
function layout(title, bodyHtml, o) {
  return '<!doctype html><html><body style="margin:0;background:#f4f2f7;font-family:-apple-system,Helvetica,Arial,sans-serif;color:#22212b">' +
    '<div style="max-width:560px;margin:0 auto;padding:28px 18px">' +
    '<div style="text-align:center;font-family:Georgia,serif;font-size:22px;letter-spacing:4px;color:#5b3e96;margin-bottom:18px">CANVAS CARD</div>' +
    '<div style="background:#fff;border-radius:14px;padding:26px 24px;box-shadow:0 2px 10px rgba(0,0,0,0.06)">' +
    '<h1 style="font-family:Georgia,serif;font-weight:normal;font-size:24px;margin:0 0 6px">' + title + '</h1>' +
    (o ? '<div style="color:#8a8494;font-size:13px;margin-bottom:18px">Order ' + esc(o.orderNo) + '</div>' : '') +
    bodyHtml +
    '</div>' +
    '<p style="font-size:13px;color:#6f6a7a;line-height:1.6;text-align:center;margin-top:18px"><b>Please don\u2019t reply to this email.</b> Need help? Email <a href="mailto:' + SUPPORT_EMAIL + '" style="color:#5b3e96">' + SUPPORT_EMAIL + '</a><br>' +
    'Damaged or misprinted card? Email us within 5 days of receiving your order for a free reprint or refund.<br>' +
    '<a href="' + SITE_URL + '/terms.html" style="color:#8a8494">Terms</a> · <a href="' + SITE_URL + '/privacy.html" style="color:#8a8494">Privacy</a> · Every hour counts</p>' +
    '</div></body></html>';
}
function btn(href, label) {
  return '<p style="margin:22px 0 4px"><a href="' + href + '" style="display:inline-block;background:#5b3e96;color:#fff;text-decoration:none;padding:11px 20px;border-radius:999px;font-size:14px">' + label + '</a></p>';
}
function buildEmail(kind, o) {
  const ordersLink = btn(SITE_URL + '/orders.html', 'View my order');
  const tr = o.tracking || {};
  const trackLine = tr.number ? '<p>Tracking (' + esc(tr.carrier) + '): <a href="' + (TRACK_URLS[tr.carrier] || TRACK_URLS.USPS) + encodeURIComponent(tr.number) + '" style="color:#5b3e96">' + esc(tr.number) + '</a></p>' : '';
  switch (kind) {
    case 'order-confirmation': return {
      to: o.account, subject: 'Your Canvas Card order ' + o.orderNo + ' is in!',
      html: layout('Thank you for your order!', '<p>We got your order, and your cards will go to print with this week\u2019s batch. Please allow about 3\u20134 weeks for delivery.</p>' +
        itemsTable(o) + (o.indigoPass ? '<p style="margin-top:18px;background:#efeafb;border-radius:10px;padding:12px 14px"><b>Your Indigo pass: <span style="font-family:monospace;letter-spacing:1px">' + esc(o.indigoPass) + '</span></b><br>Your package comes with <b>' + INDIGO_TIER_MSGS[o.indigoTier] + ' Indigo messages a day</b>. It\u2019s already on the device you ordered from. To use it on another phone or computer, open <b>Talk to Indigo</b> and tap <b>\u201cHave an Indigo pass?\u201d</b>.</p>' : '') +
        '<p style="margin-top:18px"><b>Shipping to</b><br>' + shipTo(o) + '</p>' +
        '<p style="background:#f4f2f7;border-radius:10px;padding:12px 14px;font-size:14px">Changed your mind? You can cancel for a full refund until your order goes to print \u2014 usually by the end of <b>' + esc(sundayOfWeek(o.week)) + '</b>. Once it\u2019s printing, it can\u2019t be canceled.</p>' + ordersLink, o) };
    case 'new-order': return {
      to: SUPPORT_EMAIL, subject: 'New order ' + o.orderNo + ' \u2014 ' + money(o.totals && o.totals.total),
      html: layout('New order', '<p>A new order was placed.</p>' + itemsTable(o) + '<p style="margin-top:18px"><b>Ship to</b><br>' + shipTo(o) + '</p><p>Account: ' + esc(o.account) + '</p>' +
        btn(SITE_URL + '/creator.html', 'Open Creator page'), o) };
    case 'printing': return {
      to: o.account, subject: 'Your Canvas Card order ' + o.orderNo + ' is being printed',
      html: layout('Your cards are being printed!', '<p>Your order just went to print. We\u2019ll email you tracking as soon as it ships.</p>' + itemsTable(o) + ordersLink, o) };
    case 'shipped': return {
      to: o.account, subject: 'Your Canvas Card order ' + o.orderNo + ' has shipped!',
      html: layout('Your cards are on the way!', '<p>Your order has shipped.</p>' + trackLine + '<p><b>Shipping to</b><br>' + shipTo(o) + '</p>' +
        '<p style="font-size:14px">If anything arrives damaged or misprinted, email us within 5 days of receiving it with your order number and a photo.</p>' + ordersLink, o) };
    case 'cancelled': return {
      to: o.account, subject: 'Your Canvas Card order ' + o.orderNo + ' was cancelled',
      html: layout('Your order was cancelled', '<p>Your order has been cancelled and you\u2019ll receive a full refund to your original payment method.</p>' + itemsTable(o) + ordersLink, o) };
    case 'cancelled-notice': return {
      to: SUPPORT_EMAIL, subject: 'Order ' + o.orderNo + ' was cancelled \u2014 refund due',
      html: layout('Order cancelled \u2014 refund due', '<p>' + esc(o.account) + ' cancelled this order. Refund ' + money(o.totals && o.totals.total) + ', then mark it Refunded on the Creator page.</p>' + btn(SITE_URL + '/creator.html', 'Open Creator page'), o) };
    case 'refunded': return {
      to: o.account, subject: 'Your refund for order ' + o.orderNo,
      html: layout('Your refund is on its way', '<p>We\u2019ve sent your refund of <b>' + money(o.totals && o.totals.total) + '</b> to your original payment method. It can take a few business days to show up.</p>' + ordersLink, o) };
  }
  return null;
}
function htmlToText(h) { return h.replace(/<br\s*\/?>/g, '\n').replace(/<\/(p|tr|h1|div)>/g, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\n{3,}/g, '\n\n').trim(); }
function logEmailOnOrder(orderNo, rec) {
  const fp = findOrderFile(orderNo); if (!fp) return;
  try {
    const o = JSON.parse(fs.readFileSync(fp, 'utf8'));
    (o.emails = o.emails || []).push(rec);
    (o.history = o.history || []).push({ at: rec.at, by: 'system', event: 'Email \u201c' + rec.subject + '\u201d to ' + rec.to + ' \u2014 ' + rec.status });
    fs.writeFileSync(fp, JSON.stringify(o, null, 2));
  } catch (e) {}
}
// Resend key: env var, or a private text file Sydney pastes the key into (never in chat or code)
const RESEND_KEY_FILE = path.join(DATA_DIR, 'private/resend-key.txt');
function resendKey() {
  if (process.env.RESEND_API_KEY) return process.env.RESEND_API_KEY;
  try { const k = fs.readFileSync(RESEND_KEY_FILE, 'utf8').trim(); return /^re_[A-Za-z0-9_]+$/.test(k) ? k : ''; } catch (e) { return ''; }
}
// Local-only: send a sample order confirmation to the support inbox to test the email setup
function sendTestEmail(cb) {
  const key = resendKey();
  if (!key) return cb({ ok: false, error: 'no key yet' });
  const sample = { orderNo: 'CC-TEST-0001', week: weekKey(new Date()), placedAt: new Date().toISOString(), status: 'New', account: SUPPORT_EMAIL,
    shipping: { name: 'Sydney Barba', line1: '123 Sample St', city: 'Miami', state: 'FL', zip: '33101', country: 'United States' },
    items: [{ type: 'card', title: 'Pink Reverie', level: 'Print', qty: 1, unit: 14.99, credited: 0 }], sleeves: 0,
    totals: { subtotal: 14.99, shipping: 4.99, total: 19.98 } };
  const em = buildEmail('order-confirmation', sample);
  if (!em) return cb({ ok: false, error: 'could not build email' });
  fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: EMAIL_FROM, to: [SUPPORT_EMAIL], reply_to: SUPPORT_EMAIL, subject: '[TEST] ' + em.subject, html: em.html, text: htmlToText(em.html) })
  }).then((r) => r.json().then((j) => cb({ ok: r.ok, status: r.status, id: j && j.id, error: r.ok ? undefined : (j && (j.message || j.name)) })))
    .catch((e) => cb({ ok: false, error: e.message }));
}
function sendOrderEmail(kind, o) {
  const em = buildEmail(kind, o);
  if (!em || !em.to) return;
  const at = new Date().toISOString();
  const file = at.replace(/[:.]/g, '-') + '-' + o.orderNo + '-' + kind + '.html';
  try { fs.mkdirSync(EMAIL_OUTBOX, { recursive: true }); fs.writeFileSync(path.join(EMAIL_OUTBOX, file), em.html); } catch (e) {}
  const rec = { at, kind, to: em.to, subject: em.subject, file, status: 'saved \u2014 email service not connected yet' };
  const key = resendKey();
  if (!key || !EMAIL_FROM) { logEmailOnOrder(o.orderNo, rec); return; }
  fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: EMAIL_FROM, to: [em.to], reply_to: SUPPORT_EMAIL, subject: em.subject, html: em.html, text: htmlToText(em.html) })
  }).then((r) => r.json().then((j) => {
    rec.status = r.ok ? 'sent' : 'FAILED (' + (j && j.message || r.status) + ')';
    if (r.ok && j && j.id) rec.providerId = j.id;
  })).catch((e) => { rec.status = 'FAILED (' + e.message + ')'; })
    .then(() => { console.log('[email]', kind, o.orderNo, rec.status); if (/^FAILED/.test(rec.status)) logIssue('email', 'Email failed: ' + rec.status, { orderNo: o.orderNo, kind }); logEmailOnOrder(o.orderNo, rec); });
}

// ---- creator auth (server-side; the site's device-only accounts can't guard this) ----
const creatorSessions = new Map(); // token -> expiry ms
const loginFails = new Map();      // ip -> { n, until }
function readCreator() { try { return JSON.parse(fs.readFileSync(CREATOR_FILE, 'utf8')); } catch (e) { return null; } }
function hashPw(pw, salt) {
  salt = salt || crypto.randomBytes(16);
  const h = crypto.pbkdf2Sync(String(pw), salt, 210000, 32, 'sha256');
  return 'pbkdf2$210000$' + salt.toString('base64') + '$' + h.toString('base64');
}
function checkPw(pw, stored) {
  const p = String(stored || '').split('$');
  if (p[0] !== 'pbkdf2' || p.length !== 4) return false;
  const h = crypto.pbkdf2Sync(String(pw), Buffer.from(p[2], 'base64'), parseInt(p[1], 10), 32, 'sha256');
  const want = Buffer.from(p[3], 'base64');
  return want.length === h.length && crypto.timingSafeEqual(h, want);
}
function isLoopback(req) {
  const a = (req.socket && req.socket.remoteAddress) || '';
  const host = String(req.headers.host || '').toLowerCase();
  return (a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1') &&
         (host === 'localhost:' + PORT || host === '127.0.0.1:' + PORT);
}
function cookieToken(req) {
  const m = /(?:^|;\s*)cc_creator=([a-f0-9]{64})/.exec(req.headers.cookie || '');
  return m ? m[1] : null;
}
function isCreator(req) {
  const t = cookieToken(req); if (!t) return false;
  const exp = creatorSessions.get(t);
  if (!exp || exp < Date.now()) { creatorSessions.delete(t); return false; }
  return true;
}
function stripImages(o) {
  return JSON.parse(JSON.stringify(o, (k, v) => (k === 'image' || k === 'customerTokenHash' ? undefined : v)));
}
function handleCreator(req, res, pathname) {
  const ip = clientIp(req) || '?';
  if (pathname === '/api/creator/state' && req.method === 'GET') {
    return sendJSON(res, 200, { ok: true, configured: !!readCreator(), canSetup: !readCreator() && isLoopback(req), loggedIn: isCreator(req), email: CREATOR_EMAIL });
  }
  if (pathname === '/api/creator/setup' && req.method === 'POST') {
    if (readCreator()) return sendJSON(res, 409, { ok: false, error: 'already set up' });
    if (!isLoopback(req)) return sendJSON(res, 403, { ok: false, error: 'setup only on the Canvas Card computer' });
    return readBodyJSON(req, 10000, (err, d) => {
      if (err) return sendJSON(res, 400, { ok: false });
      if (str(d.email).toLowerCase() !== CREATOR_EMAIL) return sendJSON(res, 403, { ok: false, error: 'not the creator email' });
      if (String(d.password || '').length < 8) return sendJSON(res, 400, { ok: false, error: 'password must be 8+ characters' });
      fs.mkdirSync(CC_DATA, { recursive: true });
      fs.writeFileSync(CREATOR_FILE, JSON.stringify({ email: CREATOR_EMAIL, pass: hashPw(d.password), created: new Date().toISOString() }), { mode: 0o600 });
      sendJSON(res, 200, { ok: true });
    });
  }
  if (pathname === '/api/creator/login' && req.method === 'POST') {
    const f = loginFails.get(ip);
    if (f && f.n >= 5 && f.until > Date.now()) return sendJSON(res, 429, { ok: false, error: 'too many tries — wait 15 minutes' });
    return readBodyJSON(req, 10000, (err, d) => {
      const c = readCreator();
      const ok = !err && c && str(d.email).toLowerCase() === c.email && checkPw(d.password, c.pass);
      if (!ok) {
        const cur = loginFails.get(ip) || { n: 0, until: 0 };
        cur.n = (cur.until < Date.now() ? 0 : cur.n) + 1; cur.until = Date.now() + 15 * 60 * 1000;
        loginFails.set(ip, cur);
        return sendJSON(res, 401, { ok: false, error: 'wrong email or password' });
      }
      loginFails.delete(ip);
      const token = crypto.randomBytes(32).toString('hex');
      creatorSessions.set(token, Date.now() + 7 * 24 * 3600 * 1000);
      res.setHeader('Set-Cookie', 'cc_creator=' + token + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800' + (isHttps(req) ? '; Secure' : ''));
      sendJSON(res, 200, { ok: true });
    });
  }
  if (pathname === '/api/creator/logout' && req.method === 'POST') {
    const t = cookieToken(req); if (t) creatorSessions.delete(t);
    res.setHeader('Set-Cookie', 'cc_creator=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    return sendJSON(res, 200, { ok: true });
  }
  if (!isCreator(req)) return sendJSON(res, 401, { ok: false, error: 'creator login required' });

  if (pathname === '/api/creator/waitlist' && req.method === 'GET') {
    const list = readWaitlist().slice().sort((x, y) => (x.joinedAt < y.joinedAt ? 1 : -1));
    return sendJSON(res, 200, { ok: true, waitlist: list, checkoutOpen: CHECKOUT_OPEN });
  }
  if (pathname === '/api/creator/waitlist-remove' && req.method === 'POST') {
    return readBodyJSON(req, 5000, (err, d) => {
      if (err) return sendJSON(res, 400, { ok: false });
      const email = str(d.email, 200).toLowerCase();
      const list = readWaitlist().filter((x) => x.email !== email);
      try { writeWaitlist(list); } catch (e) { return sendJSON(res, 500, { ok: false }); }
      sendJSON(res, 200, { ok: true });
    });
  }
  if (pathname === '/api/creator/weeks' && req.method === 'GET') {
    let weeks = [];
    try {
      weeks = fs.readdirSync(CUST_ORDERS_DIR).filter((w) => /^\d{4}-\d{2}-\d{2}$/.test(w))
        .map((w) => ({ week: w, count: fs.readdirSync(path.join(CUST_ORDERS_DIR, w)).filter((f) => f.endsWith('.json')).length }));
    } catch (e) {}
    const cur = weekKey(new Date());
    if (!weeks.find((w) => w.week === cur)) weeks.push({ week: cur, count: 0 });
    weeks.sort((a, b) => (a.week < b.week ? 1 : -1));
    return sendJSON(res, 200, { ok: true, current: cur, weeks });
  }
  if (pathname === '/api/creator/orders' && req.method === 'GET') {
    const week = new URL(req.url, 'http://x').searchParams.get('week') || weekKey(new Date());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(week)) return sendJSON(res, 400, { ok: false });
    const wdir = path.join(CUST_ORDERS_DIR, week);
    let orders = [];
    try {
      orders = fs.readdirSync(wdir).filter((f) => f.endsWith('.json')).map((f) => {
        const o = JSON.parse(fs.readFileSync(path.join(wdir, f), 'utf8'));
        (o.items || []).forEach((it) => {
          if (it.printDir) it.rendered = (it.files || []).map((fn) => fs.existsSync(path.join(ORDERS_DIR, it.printDir, fn)));
        });
        return stripImages(o);
      });
    } catch (e) {}
    orders.sort((a, b) => (a.placedAt < b.placedAt ? -1 : 1));
    return sendJSON(res, 200, { ok: true, week, orders, statuses: ORDER_STATUSES });
  }
  if (pathname === '/api/creator/print' && req.method === 'GET') {
    const q = new URL(req.url, 'http://x').searchParams;
    const dir = path.basename(q.get('dir') || ''), file = path.basename(q.get('file') || '');
    if (!/^order-/.test(dir) || !/\.png$/.test(file)) return sendJSON(res, 400, { ok: false });
    const fp = path.join(ORDERS_DIR, dir, file);
    return fs.stat(fp, (e, st) => {
      if (e) return sendJSON(res, 404, { ok: false });
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': st.size, 'Cache-Control': 'private, max-age=300' });
      fs.createReadStream(fp).pipe(res);
    });
  }
  if ((pathname === '/api/creator/tracking' || pathname === '/api/creator/note') && req.method === 'POST') {
    return readBodyJSON(req, 20000, (err, d) => {
      if (err || !/^\d{4}-\d{2}-\d{2}$/.test(d.week || '') || !/^CC-[0-9A-F-]+$/i.test(d.orderNo || '')) return sendJSON(res, 400, { ok: false });
      const fp = path.join(CUST_ORDERS_DIR, d.week, path.basename(d.orderNo) + '.json');
      let o; try { o = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return sendJSON(res, 404, { ok: false }); }
      const at = new Date().toISOString();
      o.history = o.history || [];
      if (pathname === '/api/creator/tracking') {
        const carrier = ['USPS', 'UPS', 'FedEx'].indexOf(d.carrier) >= 0 ? d.carrier : 'USPS';
        const number = str(d.number, 60).replace(/\s+/g, '');
        o.tracking = number ? { carrier, number, addedAt: at } : null;
        if (number && !(o.emails || []).some((e) => e.kind === 'shipped')) setTimeout(() => sendOrderEmail('shipped', o), 50);
        o.history.push({ at, by: 'creator', event: number ? 'Tracking added: ' + carrier + ' ' + number : 'Tracking removed' });
      } else {
        const text = str(d.text, 2000);
        if (!text) return sendJSON(res, 400, { ok: false });
        (o.notes = o.notes || []).push({ at, text });
        o.history.push({ at, by: 'creator', event: 'Note added' });
      }
      try { fs.writeFileSync(fp, JSON.stringify(o, null, 2)); } catch (e) { return sendJSON(res, 500, { ok: false }); }
      sendJSON(res, 200, { ok: true });
    });
  }
  if (pathname === '/api/creator/status' && req.method === 'POST') {
    return readBodyJSON(req, 10000, (err, d) => {
      if (err || !/^\d{4}-\d{2}-\d{2}$/.test(d.week || '') || !/^CC-[0-9A-F-]+$/i.test(d.orderNo || '') || ORDER_STATUSES.indexOf(d.status) < 0)
        return sendJSON(res, 400, { ok: false });
      const fp = path.join(CUST_ORDERS_DIR, d.week, path.basename(d.orderNo) + '.json');
      try {
        const o = JSON.parse(fs.readFileSync(fp, 'utf8'));
        const at = new Date().toISOString();
        const prevStatus = o.status;
        if (o.status !== d.status) (o.history = o.history || []).push({ at, by: 'creator', event: 'Status: ' + o.status + ' \u2192 ' + d.status });
        o.status = d.status; o.statusAt = at;
        if (d.status === 'Cancelled' || d.status === 'Refunded') revokeIndigoPass(o);
        if (d.status === 'Refunded') o.refundStatus = 'Refunded';
        if (d.status === 'Cancelled' && !o.refundStatus) { o.refundStatus = 'Refund due'; o.cancelledAt = o.cancelledAt || at; o.cancelledBy = o.cancelledBy || 'creator'; }
        fs.writeFileSync(fp, JSON.stringify(o, null, 2));
        if (prevStatus !== d.status) {
          const sent = (k) => (o.emails || []).some((e) => e.kind === k);
          setTimeout(() => {
            if (d.status === 'Ordered at MPC' && !sent('printing')) sendOrderEmail('printing', o);
            if (d.status === 'Shipped' && !sent('shipped')) sendOrderEmail('shipped', o);
            if (d.status === 'Cancelled' && !sent('cancelled')) sendOrderEmail('cancelled', o);
            if (d.status === 'Refunded' && !sent('refunded')) sendOrderEmail('refunded', o);
          }, 50);
        }
      } catch (e) { return sendJSON(res, 404, { ok: false }); }
      sendJSON(res, 200, { ok: true });
    });
  }
  if (pathname === '/api/creator/email' && req.method === 'GET') {
    const f = path.basename(new URL(req.url, 'http://x').searchParams.get('file') || '');
    if (!/\.html$/.test(f)) return sendJSON(res, 400, { ok: false });
    return fs.readFile(path.join(EMAIL_OUTBOX, f), (e, buf) => {
      if (e) return sendJSON(res, 404, { ok: false });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src * data:" });
      res.end(buf);
    });
  }
  return sendJSON(res, 404, { ok: false });
}




// ================= Glitch log (site errors + server problems) =================
// Browser errors (POST /api/report) and server-side failures are appended to
// canvascard/issues.jsonl. A watcher checks this file and tells Sydney/Parker.
const ISSUES_FILE = path.join(CC_DATA, 'issues.jsonl');
const issueHits = new Map();
let issueSeen = new Map(); // dedupe identical messages within 10 minutes
function logIssue(source, message, extra) {
  try {
    const key = source + '|' + String(message).slice(0, 200);
    const now = Date.now();
    if (issueSeen.get(key) > now - 10 * 60 * 1000) return;
    issueSeen.set(key, now);
    if (issueSeen.size > 500) issueSeen = new Map();
    const rec = Object.assign({ at: new Date().toISOString(), source, message: String(message).slice(0, 500) }, extra || {});
    fs.mkdirSync(CC_DATA, { recursive: true });
    fs.appendFileSync(ISSUES_FILE, JSON.stringify(rec) + '\n');
  } catch (e) {}
}
function handleReport(req, res) {
  const ip = clientIp(req) || '?';
  const now = Date.now();
  const h = (issueHits.get(ip) || []).filter((t) => now - t < 3600 * 1000);
  if (h.length >= 30) return sendJSON(res, 429, { ok: false });
  h.push(now); issueHits.set(ip, h);
  readBodyJSON(req, 20000, (err, d) => {
    if (err) return sendJSON(res, 400, { ok: false });
    logIssue('browser', str(d.message, 400), {
      page: str(d.page, 200), where: str(d.where, 200), stack: str(d.stack, 800), ua: str(req.headers['user-agent'], 160),
      host: str(req.headers.host, 60), kind: str(d.kind, 30)
    });
    sendJSON(res, 200, { ok: true });
  });
}
process.on('uncaughtException', (e) => { console.error('[uncaught]', e); logIssue('server', 'Uncaught error: ' + (e && e.message), { stack: String(e && e.stack).slice(0, 800) }); });
process.on('unhandledRejection', (e) => { console.error('[unhandled]', e); logIssue('server', 'Unhandled promise: ' + (e && e.message), { stack: String(e && e.stack).slice(0, 800) }); });

// ================= Waitlist + checkout switch =================
// Until payments are live, checkout is CLOSED: the cart sends people to the
// waitlist instead, and /api/orders refuses new orders. Turn on with CHECKOUT_OPEN=1.
const CHECKOUT_OPEN = process.env.CHECKOUT_OPEN === '1';
const WAITLIST_FILE = path.join(CC_DATA, 'waitlist.json');
const wlHits = new Map();
function readWaitlist() { try { return JSON.parse(fs.readFileSync(WAITLIST_FILE, 'utf8')); } catch (e) { return []; } }
function writeWaitlist(list) {
  fs.mkdirSync(CC_DATA, { recursive: true });
  const tmp = WAITLIST_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, WAITLIST_FILE);
}
function handleWaitlistJoin(req, res) {
  const ip = clientIp(req) || '?';
  const now = Date.now();
  const h = (wlHits.get(ip) || []).filter((t) => now - t < 3600 * 1000);
  if (h.length >= 10) return sendJSON(res, 429, { ok: false, error: 'Too many tries \u2014 please try again later.' });
  h.push(now); wlHits.set(ip, h);
  readBodyJSON(req, 20000, (err, d) => {
    if (err) return sendJSON(res, 400, { ok: false, error: 'bad request' });
    const email = str(d.email, 200).toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) return sendJSON(res, 400, { ok: false, error: 'Please enter a valid email.' });
    if (d.ageOk !== true) return sendJSON(res, 400, { ok: false, error: 'Please check the box: kids under 13 need a parent to sign up.' });
    const source = ['home', 'checkout', 'merch', 'packages', 'other'].indexOf(d.source) >= 0 ? d.source : 'other';
    const interest = (Array.isArray(d.interest) ? d.interest : []).slice(0, 30).map((it) => ({
      type: str(it && it.type, 12) || 'card', title: str(it && it.title, 80), level: str(it && it.level, 30),
      qty: Math.max(1, Math.min(99, parseInt(it && it.qty, 10) || 1))
    })).filter((it) => it.title);
    const at = new Date().toISOString();
    const list = readWaitlist();
    let e = list.find((x) => x.email === email);
    if (!e) { e = { email, name: str(d.name, 80), joinedAt: at, sources: [], interest: [], joins: 0 }; list.push(e); }
    if (str(d.name, 80)) e.name = str(d.name, 80);
    if (e.sources.indexOf(source) < 0) e.sources.push(source);
    if (interest.length) e.interest = interest;
    e.lastAt = at; e.joins = (e.joins || 0) + 1;
    if (!e.perk) e.perk = { firstCardFree: true, redeemed: false }; // waitlist perk: first printed card free (redeem at checkout once payments open)
    try { writeWaitlist(list); } catch (er) { return sendJSON(res, 500, { ok: false, error: 'Could not save \u2014 please try again.' }); }
    console.log('[waitlist] joined', source, list.length, 'total');
    sendJSON(res, 200, { ok: true, already: e.joins > 1 });
  });
}

// ================= Public site (canvascard.ai via Cloudflare Tunnel) =================
// Requests arriving through the tunnel come from cloudflared on this Mac with
// Host: canvascard.ai. Local requests (localhost / 127.0.0.1) keep full access
// for print rendering and testing; the public only gets the real site pages.
function isLocalHost(req) {
  const h = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
  return h === 'localhost' || h === '127.0.0.1';
}
function clientIp(req) {
  const ra = (req.socket && req.socket.remoteAddress) || '';
  const loop = ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
  if (loop && req.headers['cf-connecting-ip']) return String(req.headers['cf-connecting-ip']).slice(0, 64);
  return ra;
}
function isHttps(req) {
  return String(req.headers['x-forwarded-proto'] || '').indexOf('https') === 0 || /https/.test(String(req.headers['cf-visitor'] || ''));
}
const PUBLIC_PAGES = new Set(['/', '/canvascard.html', '/how-it-works.html', '/levels.html', '/packages.html', '/merch.html',
  '/auth.html', '/canvascard-new-project.html', '/my-collection.html', '/cart.html', '/orders.html', '/creator.html',
  '/privacy.html', '/terms.html', '/account.html', '/faq.html', '/canvascard-indigo.html', '/manifest.webmanifest', '/sw.js',
  '/canvascard-icon.png', '/canvascard-logo.png', '/merch-binder-inside.jpg', '/merch-binders.jpg', '/merch-case.jpg', '/merch-sleeves.jpg', '/merch-display-case.jpg', '/og-image.jpg', '/robots.txt', '/sitemap.xml']);
function publicAllowed(pathname) {
  return PUBLIC_PAGES.has(pathname) || pathname.indexOf('/cc-design/') === 0 || pathname.indexOf('/icons/') === 0;
}
// forward /api/indigo + /api/moderate to the Indigo server (same origin for the browser)
function proxyIndigo(req, res, pathname) {
  const headers = Object.assign({}, req.headers, { host: '127.0.0.1:8901', 'x-forwarded-for': clientIp(req) });
  const up = http.request({ host: '127.0.0.1', port: 8901, method: req.method, path: req.url, headers }, (ur) => {
    if ((ur.statusCode || 502) >= 500) logIssue('indigo', pathname + ' returned ' + ur.statusCode);
    res.writeHead(ur.statusCode || 502, { 'Content-Type': ur.headers['content-type'] || 'application/json' });
    ur.pipe(res);
  });
  up.on('error', () => { logIssue('indigo', 'Indigo server unreachable (' + pathname + ')'); sendJSON(res, 502, { error: 'Indigo is resting right now \u2014 try again in a moment.' }); });
  req.pipe(up);
}

const server = http.createServer((req, res) => {
  let pathname = (req.url || '/').split('?')[0];
  const local = isLocalHost(req);
  if (pathname === '/' ) { req.url = '/canvascard.html' + (req.url.indexOf('?') >= 0 ? req.url.slice(req.url.indexOf('?')) : ''); pathname = '/canvascard.html'; }
  // Render HTTP health checks use the public Host header, so these must
  // succeed before the localhost-only print-pipeline gate.
  if ((pathname === '/healthz' || pathname === '/api/print-upload/ping') && req.method === 'GET') {
    return sendJSON(res, 200, { ok: true });
  }
  if (pathname === '/api/indigo' || pathname === '/api/indigo/usage' || pathname === '/api/moderate' || pathname === '/api/verify') return proxyIndigo(req, res, pathname);
  // internal-only endpoints/pages: print pipeline, QA pages, design files
  if (!local) {
    if (pathname.indexOf('/api/print-') === 0) return sendJSON(res, 404, { ok: false });
    if (pathname.indexOf('/api/') !== 0 && !publicAllowed(pathname)) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  }
  // (collection backup routes removed — accounts are device-only)
  if (pathname === '/api/report' && req.method === 'POST') return handleReport(req, res);
  if (pathname === '/api/config' && req.method === 'GET') return sendJSON(res, 200, { ok: true, checkoutOpen: CHECKOUT_OPEN });
  if (pathname === '/api/waitlist' && req.method === 'POST') return handleWaitlistJoin(req, res);
  if (pathname === '/api/test-email' && req.method === 'POST') {
    if (!isLoopback(req)) return sendJSON(res, 403, { ok: false });
    return sendTestEmail((r) => sendJSON(res, 200, r));
  }
  if (pathname === '/api/orders' && req.method === 'POST' && !CHECKOUT_OPEN) return sendJSON(res, 403, { ok: false, error: 'checkout closed' });
  if (pathname === '/api/orders' && req.method === 'POST') return handleNewOrder(req, res);
  if (pathname === '/api/orders/status' && req.method === 'POST') return handleCustomerOrder(req, res, 'status');
  if (pathname === '/api/orders/cancel' && req.method === 'POST') return handleCustomerOrder(req, res, 'cancel');
  if (pathname.indexOf('/api/creator/') === 0) return handleCreator(req, res, pathname);
  if (pathname === '/api/print-upload' && req.method === 'POST') {
    return handleUpload(req, res);
  }
  const om = /^\/api\/print-order\/([^/]+)\/project\.json$/.exec(pathname);
  if (om && req.method === 'GET') {
    return handleOrderFile(res, decodeURIComponent(om[1]));
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJSON(res, 405, { ok: false, error: 'method not allowed' });
  }
  serveStatic(req, res);
});

server.listen(PORT, '0.0.0.0', () => console.log('CanvasCard server on http://localhost:' + PORT + ' (public: https://canvascard.ai via Cloudflare Tunnel)'));
