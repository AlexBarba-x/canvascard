// Canvas Card — shared card data helpers + renderer.
window.CC = (function () {
  // LAUNCH FLAG: when true, generating a card requires timed session hours
  // (manual "starting hours" alone won't unlock Generate). Ship false for now.
  var REQUIRE_TIMER = false;

  function levelForHours(h) {
    h = parseFloat(h) || 0;
    if (h >= 30) return { name: 'One of One', cls: 'tf-oneofone', body: 'silverbody' };
    if (h >= 16) return { name: 'Museum Piece', cls: 'tf-museum', body: '' };
    if (h >= 10) return { name: 'Collection', cls: 'tf-collection', body: '' };
    if (h >= 7)  return { name: 'Exhibit', cls: 'tf-exhibit', body: '' };
    if (h >= 4)  return { name: 'Original', cls: 'tf-original', body: '' };
    return { name: 'Print', cls: 'tf-print', body: '' };
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function pad3(n) { return ('00' + n).slice(-3); }

  // ---- Verified sessions: timed painting sessions add on top of starting hours ----
  // Manual (untimed) sessions only count when AI-verified — unless REQUIRE_TIMER is
  // false (testing mode), in which case everything counts.
  // PROOF RULE (launch): every hour needs proof. Timed sessions are their own
  // proof. Untimed hours (manual sessions, starting hours) need process photos
  // that pass the AI check (anything but 'blocked' counts; 'review'/'unchecked'
  // are flagged for the creator). Cards generated before this rule keep their hours.
  var REQUIRE_PROOF = true;
  function sessionCounts(s) {
    if (!s || !s.manual) return true;            // timed sessions always count
    if (!REQUIRE_PROOF && !REQUIRE_TIMER) return true;
    return !!(s.before && s.after) && s.verdict !== 'blocked';
  }
  // starting hours need process photos: at least 2, plus 1 per 3 hours (max 6)
  function photosNeeded(hours) { hours = parseFloat(hours) || 0; return hours <= 0 ? 0 : 3; } // start, middle, final
  function photosNeededV1(hours) { hours = parseFloat(hours) || 0; return hours <= 0 ? 0 : Math.min(6, Math.max(2, Math.ceil(hours / 3))); }
  function startingHoursCount(p) {
    var h = parseFloat(p && p.hours) || 0;
    if (h <= 0) return 0;
    if (!REQUIRE_PROOF || (p && p.status === 'generated' && !p.proofRule)) return h; // cards made before the proof rule
    var n = (p.processPhotos || []).length;
    var need = (p.proofRule || 1) >= 2 ? photosNeeded(h) : photosNeededV1(h); // rule 1 cards keep the old count
    var ok = n >= need && p.hoursProof && p.hoursProof.status !== 'blocked';
    return ok ? h : 0;
  }
  function sessionMinutes(p) {
    return (p && p.sessions || []).reduce(function (m, s) {
      return m + (sessionCounts(s) ? (parseFloat(s.minutes) || 0) : 0);
    }, 0);
  }

  // ===================== BACKEND INTEGRATION POINT =====================
  // judgeManualSession(session, project) — the single hook the real AI
  // verification backend will replace. It receives a manual session record
  // { manual:true, minutes, before, after, ... } plus its project, and must
  // return (or resolve to) { verdict: 'verified'|'unverified', reason }.
  // The mock below only checks that both photos exist and the duration is
  // plausible; the production version will send the before/after photos to
  // an AI judge that estimates whether the claimed time matches the visible
  // progress on the canvas.
  // =====================================================================
  function judgeManualSession(session, project) {
    var mins = parseFloat(session && session.minutes) || 0;
    if (!session || !session.before || !session.after) {
      return { verdict: 'unverified', reason: 'Both a before and an after photo are needed to verify this session.' };
    }
    if (mins <= 0) {
      return { verdict: 'unverified', reason: 'Enter how long you painted so we can verify the session.' };
    }
    if (mins > 12 * 60) {
      return { verdict: 'unverified', reason: 'That\u2019s more than 12 hours in one sitting \u2014 split it into separate sessions so each can be verified.' };
    }
    return { verdict: 'verified', reason: 'Before/after photos and duration look consistent.' };
  }
  // Real AI check (via the Indigo server): mode = session | process | artwork | progress.
  // images: array of data: URLs (or idb: refs). Resolves { verdict, reason, aiGenerated, safe }
  // with verdict 'verified' | 'review' | 'blocked' | 'unchecked' (check couldn't run).
  function verifyImages(mode, images, opts) {
    opts = opts || {};
    return Promise.all((images || []).filter(Boolean).slice(0, 6).map(function (ref) { return imgResolve(ref); })).then(function (urls) {
      var list = urls.map(function (u, i) {
        var m = /^data:(image\/[a-z+]+);base64,(.*)$/.exec(u || '');
        return m ? { data: m[2], mediaType: m[1], label: (opts.labels && opts.labels[i]) || ('Image ' + (i + 1)) } : null;
      }).filter(Boolean);
      if (!list.length) return { verdict: 'unchecked', reason: 'No photo to check.' };
      return new Promise(function (resolve) {
        var done = false;
        var t = setTimeout(function () { if (!done) { done = true; resolve({ verdict: 'unchecked', reason: 'The check took too long.' }); } }, 30000);
        fetch('/api/verify', { method: 'POST', headers: apiHeaders(),
          body: JSON.stringify({ mode: mode, images: list, claimedMinutes: opts.minutes || 0, title: opts.title || '' }) })
          .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
          .then(function (x) {
            if (done) return; done = true; clearTimeout(t);
            if (x.ok && x.j && x.j.verdict) resolve(x.j); else resolve({ verdict: 'unchecked', reason: 'The check couldn\u2019t run right now.' });
          }).catch(function () { if (!done) { done = true; clearTimeout(t); resolve({ verdict: 'unchecked', reason: 'The check couldn\u2019t run right now.' }); } });
      });
    });
  }
  function blockedMessage(res) {
    if (res && res.safe === false) return 'This photo can\u2019t be used because it doesn\u2019t follow our all-ages community rules' + (res.reason ? ' (' + res.reason + ')' : '') + '.';
    return 'This looks like it may be AI-generated or digital, and Canvas Cards must be handmade' + (res && res.reason ? ' (' + res.reason + ')' : '') +
      '. If that\u2019s a mistake, email sydney@canvascard.ai.';
  }
  // Total hours = manual starting hours + timed session hours (1 decimal)
  // ---- device id + Indigo pass, sent with Indigo requests (limits are per device / per pass) ----
  function deviceId() {
    try {
      var k = 'cc_device_id', v = localStorage.getItem(k);
      if (!v || !/^[a-z0-9-]{16,64}$/i.test(v)) {
        v = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : ('d' + Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)).slice(0, 40);
        localStorage.setItem(k, v);
      }
      return v;
    } catch (e) { return ''; }
  }
  function indigoPass() { try { return localStorage.getItem('cc_indigo_pass') || ''; } catch (e) { return ''; } }
  function setIndigoPass(code) { try { if (code) localStorage.setItem('cc_indigo_pass', String(code).trim().toUpperCase()); else localStorage.removeItem('cc_indigo_pass'); } catch (e) {} }
  function apiHeaders() {
    var h = { 'Content-Type': 'application/json' }, d = deviceId(), p = indigoPass();
    if (d) h['X-CC-Device'] = d;
    if (p) h['X-CC-Indigo-Pass'] = p;
    return h;
  }

  function totalHours(p) {
    var base = startingHoursCount(p);
    return Math.round((base + sessionMinutes(p) / 60) * 10) / 10;
  }

  // Indigo hallmark: small lavender line-art seal shown on card fronts
  var INDIGO_STAMP =
    '<div class="tc-indigo-stamp" title="Indigo\u2019s Seal"><div class="in">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="url(#ccIndigoFoil)" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">' +
        '<defs><linearGradient id="ccIndigoFoil" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#C9B8E8"/><stop offset="45%" stop-color="#8FB6D9"/><stop offset="70%" stop-color="#E8EAF0"/><stop offset="100%" stop-color="#9CA0D6"/></linearGradient></defs>' +
        '<path d="M20.2 3.8c-3.2-.6-7.4.6-10.2 3.4C7.2 10 6 14.2 6.6 17.4c3.2.6 7.4-.6 10.2-3.4 2.8-2.8 4-7 3.4-10.2z"/><path d="M4 20L16.5 7.5"/><path d="M9.5 14.5H14"/><path d="M11.5 11.5H16"/>' +
      '</svg>' +
    '</div></div>';

  // Renders a card front or back as HTML string. p = project, side = 'front'|'back'
  // Small paintbrush illustration for the card back (olive ink, angled)
  var BRUSH_SVG =
    '<svg class="cb-brush" viewBox="0 0 120 44" aria-hidden="true"><g transform="rotate(-24 60 22)">' +
      '<path d="M8 22 Q18 17.2 33 18.6 L33 25.4 Q18 26.8 8 22Z" fill="#5e5d47"/>' +
      '<path d="M8 22 Q18 19.5 33 20.4" stroke="#8d8c74" stroke-width=".7" fill="none"/>' +
      '<rect x="33" y="18" width="13" height="8" rx="1.2" fill="#b3b1a3" stroke="#6b6a4f" stroke-width=".6"/>' +
      '<path d="M46 18.6 L110 20.6 Q114.5 22 110 23.4 L46 25.4Z" fill="#8f8b78" stroke="#6b6a4f" stroke-width=".6"/>' +
    '</g></svg>';


  function cardHTML(p, side) {
    var hrs = totalHours(p);
    var lvl = levelForHours(hrs);
    var html = '<div class="tc-frame ' + lvl.cls + '">';
    // Per-level overlay classes (dark = on art, light = on card face/back)
    // Print = matte (no sheen) · Original = gloss · Exhibit = holographic foil ·
    // Collection/Museum = silver/gold gilded edges (frame) · One of One = full silver foil
    var OV = {
      'tf-original':   { front: 'ov-gloss-dark' },
      'tf-exhibit':    { front: 'ov-holo' },
      'tf-collection': { front: 'ov-gloss-dark' },
      'tf-museum':     { front: 'ov-gloss-dark' },
      'tf-oneofone':   { front: 'ov-foil' }  // full silver foil front & back; art prints on the silver
    };
    var ov = OV[lvl.cls] || {};
    if (side === 'front') {
      var mat = lvl.cls === 'tf-exhibit' ? ' holomat' : (lvl.cls === 'tf-oneofone' ? ' silvermat' : '');
      html += '<div class="tc-body front matted' + mat + '"><div class="tc-art">';
      if (p.image) {
        var isRef = String(p.image).indexOf('idb:') === 0;
        html += '<img src="' + (imgSrc(p.image) || BLANK_GIF) + '"' +
                (isRef ? ' data-cc-img="' + esc(p.image) + '"' : '') + ' alt="' + esc(p.title) + '"/>';
      }
      else html += '<span class="tc-art-label">Your artwork</span>';
      if (ov.front) html += '<div class="tc-overlay ' + ov.front + '"></div>';
      if (lvl.cls === 'tf-oneofone') html += '<div class="tc-seal on-art">1/1</div>';
      if (p.indigo && p.indigo.used) html += INDIGO_STAMP;
      html += '</div></div>';
    } else {
      // Back — museum-label style (white, olive ink, small brush, painted palette)
      html += '<div class="tc-body back cb">';
      html += '<div class="cb-top"><i></i>' + BRUSH_SVG + '<i></i></div>';
      html += '<div class="cb-level">' + esc(lvl.name) + '</div>';
      var tt = String(p.title || 'Untitled');
      var tfs = Math.max(9, Math.min(23, Math.floor(158 / (tt.length * 0.5) * 2) / 2)); // first guess; fitTitles() refines
      html += '<div class="cb-title" style="font-size:' + tfs + 'px">' + esc(tt) + '</div>';
      html += '<div class="cb-rows">';
      html += '<div class="cb-row"><span class="cb-k">Hours</span><span class="cb-v">' + esc(hrs) + 'h</span></div>';
      if (p.size) html += '<div class="cb-row"><span class="cb-k">Size</span><span class="cb-v">' + esc(p.size) + '</span></div>';
      if (p.medium) html += '<div class="cb-row"><span class="cb-k">Medium</span><span class="cb-v">' + esc(p.medium) + '</span></div>';
      if (p.palette && p.palette.length) {
        html += '<div class="cb-row"><span class="cb-k">Palette</span><span class="cb-pal">' +
          p.palette.slice(0, 4).map(function (c, k) { return '<span class="cb-dab d' + (k % 4) + '" style="background-color:' + esc(c) + '"></span>'; }).join('') +
          '</span></div>';
      }
      html += '</div>';
      html += '<div class="cb-div"><i></i><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M5 0 Q5.6 4.4 10 5 Q5.6 5.6 5 10 Q4.4 5.6 0 5 Q4.4 4.4 5 0Z"/></svg><i></i></div>';
      html += '<div class="cb-foot"><span class="cb-sig">' + esc(p.signature || '') + '</span>' +
              '<span class="cb-no">No. ' + pad3(p.cardNo || 1) + '</span></div>';
      html += '<div class="cb-brand">Canvas Card</div></div>';
    }
    html += '</div>';
    return html;
  }

  // ---- Foil pack: reusable sealed-pack snippet (official Silver — Simple pouch) ----
  // opts: { small: true } for the smaller grid variant.
  function foilPackHTML(opts) {
    opts = opts || {};
    var pouch =
      '<div class="cc-pouch">' +
        '<div class="cc-pack-crimp top"></div>' +
        '<div class="cc-pack-halo"></div>' +
        '<div class="cc-pack-face">' +
          '<img class="cc-pack-icon" src="canvascard-icon.png" alt="" draggable="false"/>' +
          '<div class="cc-pack-word">Canvas Card</div>' +
          '<div class="cc-pack-tagline">Every hour counts</div>' +
          '<div class="cc-pack-foot">Collector Pack</div>' +
        '</div>' +
        '<div class="cc-pack-crimp bottom"></div>' +
      '</div>';
    return '<div class="cc-pack sealed' + (opts.small ? ' cc-pack-sm' : '') + '" role="button" tabindex="0" aria-label="Sealed pack — open">' +
             '<div class="cc-pack-inner">' +
               '<div class="cc-pack-piece cc-pack-top">' + pouch + '</div>' +
               '<div class="cc-pack-piece cc-pack-bot">' + pouch + '</div>' +
             '</div>' +
           '</div>';
  }
  // Plays the rip animation on a .cc-pack element, then calls onDone.
  function ripPack(packEl, onDone) {
    if (!packEl || packEl.classList.contains('ripping')) return;
    packEl.classList.remove('sealed');
    packEl.classList.add('ripping');
    var reduced = false;
    try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
    setTimeout(function () { if (onDone) onDone(); }, reduced ? 50 : 1000);
  }
  // Marks a generated project opened and persists. Returns true if saved.
  function markOpened(projectId) {
    var sess = currentUser();
    if (!sess) return false;
    var p = (sess.user.projects || []).find(function (x) { return String(x.id) === String(projectId); });
    if (!p) return false;
    p.opened = true;
    saveUser(sess.email, sess.user);
    return true;
  }

  // localStorage helpers
  function getUsers() { try { return JSON.parse(localStorage.getItem('cc_users') || '{}'); } catch (e) { return {}; } }
  function saveUsers(u) { localStorage.setItem('cc_users', JSON.stringify(u)); }
  // ---- Device-only accounts & storage ----------------------------------------
  // Everything stays on this device. Card text lives in localStorage; artwork
  // images (too big for localStorage's ~5MB cap) move to IndexedDB, and the
  // project keeps a small 'idb:<key>' reference. Images are only swapped for a
  // reference AFTER IndexedDB confirms the write, so nothing can be lost.
  var IMG_CACHE = {};
  var BLANK_GIF = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
  var _origSet = Storage.prototype.setItem;
  var _db = null, _dbFailed = false, _dbWait = [];
  function idb(cb) {
    if (_db || _dbFailed) return cb(_db);
    _dbWait.push(cb);
    if (_dbWait.length > 1) return;
    function flush() { var w = _dbWait; _dbWait = []; w.forEach(function (f) { f(_db); }); }
    try {
      var req = indexedDB.open('canvascard', 1);
      req.onupgradeneeded = function () { req.result.createObjectStore('images'); };
      req.onsuccess = function () { _db = req.result; flush(); };
      req.onerror = function () { _dbFailed = true; flush(); };
    } catch (e) { _dbFailed = true; flush(); }
  }
  function imgSrc(ref) {
    if (!ref) return '';
    if (String(ref).indexOf('idb:') !== 0) return ref;
    return IMG_CACHE[String(ref).slice(4)] || '';
  }
  function imgResolve(ref) {
    return new Promise(function (res) {
      if (!ref || String(ref).indexOf('idb:') !== 0) return res(ref || '');
      var k = String(ref).slice(4);
      if (IMG_CACHE[k]) return res(IMG_CACHE[k]);
      idb(function (db) {
        if (!db) return res('');
        try {
          var r = db.transaction('images').objectStore('images').get(k);
          r.onsuccess = function () { if (r.result) IMG_CACHE[k] = r.result; res(r.result || ''); };
          r.onerror = function () { res(''); };
        } catch (e) { res(''); }
      });
    });
  }
  function hydrate(root) {
    if (!root || !root.querySelectorAll) return;
    var list = root.querySelectorAll('img[data-cc-img]');
    Array.prototype.forEach.call(list, function (el) {
      imgResolve(el.getAttribute('data-cc-img')).then(function (src) {
        if (src && el.getAttribute('src') !== src) el.setAttribute('src', src);
      });
    });
  }
  // Move inline images into IndexedDB, then write the compact version.
  // failedWrite = the original localStorage write didn't fit (use the new data).
  function offload(json, failedWrite) {
    var users; try { users = JSON.parse(json); } catch (e) { return; }
    var puts = [];
    Object.keys(users).forEach(function (email) {
      ((users[email] || {}).projects || []).forEach(function (p) {
        if (p && typeof p.image === 'string' && p.image.indexOf('data:') === 0) puts.push({ key: email + '|' + p.id, data: p.image });
      });
    });
    if (!puts.length) return;
    idb(function (db) {
      if (!db) { if (failedWrite) alert('Canvas Card couldn\u2019t save \u2014 this device is out of browser storage.'); return; }
      try {
        var tx = db.transaction('images', 'readwrite');
        var st = tx.objectStore('images');
        puts.forEach(function (x) { st.put(x.data, x.key); });
        tx.oncomplete = function () {
          puts.forEach(function (x) { IMG_CACHE[x.key] = x.data; });
          var base = users;
          if (!failedWrite) { try { base = JSON.parse(localStorage.getItem('cc_users') || 'null') || users; } catch (e) {} }
          Object.keys(base).forEach(function (email) {
            ((base[email] || {}).projects || []).forEach(function (p) {
              var key = email + '|' + p.id;
              if (p && typeof p.image === 'string' && p.image.indexOf('data:') === 0 && IMG_CACHE[key] === p.image) p.image = 'idb:' + key;
            });
          });
          try { _origSet.call(localStorage, 'cc_users', JSON.stringify(base)); }
          catch (e) { alert('Canvas Card couldn\u2019t save \u2014 this device is out of browser storage.'); }
        };
        tx.onerror = function () { if (failedWrite) alert('Canvas Card couldn\u2019t save \u2014 this device is out of browser storage.'); };
      } catch (e) {}
    });
  }
  Storage.prototype.setItem = function (k, v) {
    if (this !== window.localStorage || k !== 'cc_users') return _origSet.call(this, k, v);
    v = String(v);
    var hasImg = v.indexOf('data:image') !== -1;
    try { _origSet.call(this, k, v); }
    catch (e) { if (hasImg) { offload(v, true); return; } throw e; }
    if (hasImg) offload(v, false);
  };
  // migrate older inline images, preload the image cache, and keep <img> tags filled
  try { var _raw0 = localStorage.getItem('cc_users'); if (_raw0 && _raw0.indexOf('data:image') !== -1) offload(_raw0, false); } catch (e) {}
  idb(function (db) {
    if (!db) return;
    try {
      var cur = db.transaction('images').objectStore('images').openCursor();
      cur.onsuccess = function () {
        var c = cur.result;
        if (c) { IMG_CACHE[c.key] = c.value; c.continue(); } else hydrate(document);
      };
    } catch (e) {}
  });
  if (window.MutationObserver) {
    new MutationObserver(function (muts) {
      muts.forEach(function (m) {
        Array.prototype.forEach.call(m.addedNodes, function (n) {
          if (n.nodeType !== 1) return;
          if (n.matches && n.matches('img[data-cc-img]')) hydrate(n.parentNode); else hydrate(n);
        });
      });
    }).observe(document.documentElement, { childList: true, subtree: true });
  }
  // card-back titles stay on ONE line: shrink the font until the title fits
  function fitTitles(root) {
    if (!root || !root.querySelectorAll) return;
    var list = root.matches && root.matches('.cb-title') ? [root] : root.querySelectorAll('.cb-title');
    Array.prototype.forEach.call(list, function (el) {
      if (!el.clientWidth) return;
      var fs = parseFloat(el.style.fontSize) || 23, guard = 0;
      while (el.scrollWidth > el.clientWidth + 0.5 && fs > 8 && guard++ < 40) { fs -= 0.5; el.style.fontSize = fs + 'px'; }
      while (fs < 23 && guard++ < 80) { // grow back if the first guess was too small
        el.style.fontSize = (fs + 0.5) + 'px';
        if (el.scrollWidth > el.clientWidth + 0.5) { el.style.fontSize = fs + 'px'; break; }
        fs += 0.5;
      }
    });
  }
  if (window.MutationObserver) {
    new MutationObserver(function (muts) {
      muts.forEach(function (m) { Array.prototype.forEach.call(m.addedNodes, function (n) { if (n.nodeType === 1) setTimeout(function () { fitTitles(n); }, 0); }); });
    }).observe(document.documentElement, { childList: true, subtree: true });
  }
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { fitTitles(document); });
  window.addEventListener('load', function () { fitTitles(document); });
  document.addEventListener('DOMContentLoaded', function () { hydrate(document); fitTitles(document); });

  // Emails are always normalized to lowercase wherever they key storage
  // (cc_users, cc_session, cc_cart_<email>).
  function normEmail(e) { return String(e || '').trim().toLowerCase(); }
  function currentUser() {
    var raw = localStorage.getItem('cc_session');
    if (!raw) return null;
    var email = normEmail(raw);
    if (raw !== email) localStorage.setItem('cc_session', email); // heal old sessions
    var users = getUsers();
    var u = users[email];
    if (!u) {
      // backward compat: migrate any mixed-case user key to lowercase
      var legacy = Object.keys(users).find(function (k) { return normEmail(k) === email; });
      if (legacy) { u = users[legacy]; delete users[legacy]; users[email] = u; saveUsers(users); }
    }
    if (u && !u.projects) u.projects = [];
    // Migration: generated cards created before the foil-pack feature have no
    // `opened` flag — treat them as already opened (don't re-seal old cards).
    if (u) {
      var migrated = false;
      (u.projects || []).forEach(function (p) {
        if (p.status === 'generated' && p.opened === undefined) { p.opened = true; migrated = true; }
      });
      if (migrated) { users[email] = u; saveUsers(users); }
    }
    return u ? { email: email, user: u } : null;
  }
  function saveUser(email, user) {
    var users = getUsers();
    users[normEmail(email)] = user;
    saveUsers(users);
  }

  // Downscale a File to max 700px longest side, JPEG q0.8 → dataURL (Promise)
  function downscaleImage(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onerror = reject;
      reader.onload = function () {
        var img = new Image();
        img.onerror = reject;
        img.onload = function () {
          var max = 700, w = img.width, h = img.height;
          if (w > max || h > max) {
            if (w >= h) { h = Math.round(h * max / w); w = max; }
            else { w = Math.round(w * max / h); h = max; }
          }
          var c = document.createElement('canvas');
          c.width = w; c.height = h;
          c.getContext('2d').drawImage(img, 0, 0, w, h);
          resolve(c.toDataURL('image/jpeg', 0.8));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  // ---- Pricing: single-card (à la carte) retail by level ----
  var PRICES = {
    'Print': 14.99, 'Original': 16.99, 'Exhibit': 19.99,
    'Collection': 21.99, 'Museum Piece': 25.99, 'One of One': 38.99
  };
  function priceForLevel(name) { return PRICES[name] != null ? PRICES[name] : 14.99; }
  function priceForHours(h) { return priceForLevel(levelForHours(h).name); }

  // ---- Orders: persisted on the user record ----
  function ordersGet() {
    var sess = currentUser();
    return (sess && sess.user.orders) ? sess.user.orders.slice() : [];
  }
  function orderAdd(order) {
    var sess = currentUser();
    if (!sess) return null;
    if (!sess.user.orders) sess.user.orders = [];
    sess.user.orders.push(order);
    saveUser(sess.email, sess.user);
    return order;
  }

  // ---- Packages: pre-paid card credits ----
  var PACKAGES = {
    starter: { tier: 'starter', name: 'Starter', price: 28.99, credits: 3,  freeShipping: false },
    studio:  { tier: 'studio',  name: 'Studio',  price: 58.99, credits: 8,  freeShipping: false },
    gallery: { tier: 'gallery', name: 'Gallery', price: 98.99, credits: 15, freeShipping: true }
  };
  function packageInfo(tier) { return PACKAGES[tier] || null; }
  // Returns null if no package, else {tier, name, total, used, left, freeShipping}
  function credits() {
    var sess = currentUser();
    if (!sess || !sess.user.package) return null;
    var pk = sess.user.package;
    var info = packageInfo(pk.tier) || { name: pk.tier, freeShipping: false };
    var total = pk.creditsTotal || 0;
    var used = pk.creditsUsed || 0;
    return { tier: pk.tier, name: info.name, total: total, used: used,
             left: Math.max(0, total - used), freeShipping: !!info.freeShipping };
  }
  // Mock purchase: sets/replaces the package on the logged-in user. Returns credits() or null.
  function buyPackage(tier) {
    var sess = currentUser();
    var info = packageInfo(tier);
    if (!sess || !info) return null;
    sess.user.package = { tier: info.tier, creditsTotal: info.credits, creditsUsed: 0 };
    saveUser(sess.email, sess.user);
    return credits();
  }
  // Consume n credits (clamped to what's left). Returns number actually used.
  function useCredits(n) {
    var sess = currentUser();
    if (!sess || !sess.user.package) return 0;
    var pk = sess.user.package;
    var left = Math.max(0, (pk.creditsTotal || 0) - (pk.creditsUsed || 0));
    var take = Math.max(0, Math.min(left, parseInt(n, 10) || 0));
    pk.creditsUsed = (pk.creditsUsed || 0) + take;
    saveUser(sess.email, sess.user);
    return take;
  }

  // Update a saved order (e.g. after cancelling) and undo its package/credit effects.
  function orderUpdate(orderNo, patch) {
    var sess = currentUser();
    if (!sess || !sess.user.orders) return null;
    var o = sess.user.orders.find(function (x) { return x.orderNo === orderNo; });
    if (!o) return null;
    Object.keys(patch || {}).forEach(function (k) { o[k] = patch[k]; });
    saveUser(sess.email, sess.user);
    return o;
  }
  function undoOrderCredits(orderNo) {
    var sess = currentUser();
    if (!sess || !sess.user.orders) return;
    var o = sess.user.orders.find(function (x) { return x.orderNo === orderNo; });
    if (!o || o.creditsRestored) return;
    var boughtPkg = (o.items || []).find(function (it) { return it.type === 'package'; });
    var pk = sess.user.package;
    if (boughtPkg && pk && pk.tier === boughtPkg.tier) {
      delete sess.user.package; // package from this order is refunded
    } else if (pk && o.creditsUsed) {
      pk.creditsUsed = Math.max(0, (pk.creditsUsed || 0) - o.creditsUsed);
    }
    o.creditsRestored = true;
    saveUser(sess.email, sess.user);
  }

  // ---- Cart: per-user, persisted in localStorage as cc_cart_<email> ----
  var SHIPPING_FLAT = 4.99;
  var FREE_SHIP_OVER = 50; // free shipping when the amount due reaches this
  function cartKey() {
    var email = normEmail(localStorage.getItem('cc_session'));
    return email ? 'cc_cart_' + email : 'cc_cart_guest';
  }
  function cartGet() {
    try { return JSON.parse(localStorage.getItem(cartKey()) || '[]'); } catch (e) { return []; }
  }
  function cartSave(items) {
    localStorage.setItem(cartKey(), JSON.stringify(items));
    try { document.dispatchEvent(new CustomEvent('cc-cart-changed')); } catch (e) {}
  }
  function cartAdd(projectId, qty) {
    var items = cartGet();
    var it = items.find(function (x) { return String(x.id) === String(projectId); });
    if (it) it.qty += (qty || 1);
    else items.push({ id: projectId, qty: qty || 1 });
    cartSave(items);
    return items;
  }
  function cartRemove(projectId) {
    cartSave(cartGet().filter(function (x) { return String(x.id) !== String(projectId); }));
  }
  function cartSetQty(projectId, qty) {
    qty = Math.max(0, Math.min(99, parseInt(qty, 10) || 0));
    if (qty === 0) return cartRemove(projectId);
    var items = cartGet();
    var it = items.find(function (x) { return String(x.id) === String(projectId); });
    if (it) { it.qty = qty; cartSave(items); }
  }
  function cartCount() {
    return cartGet().reduce(function (n, x) { return n + (x.qty || 0); }, 0);
  }
  function cartClear() { cartSave([]); }
  // Packages ride in the cart as {type:'package', id:'pkg:<tier>', tier, qty:1}.
  // Only one package per cart — adding another replaces it.
  function cartAddPackage(tier) {
    if (!packageInfo(tier)) return null;
    var items = cartGet().filter(function (x) { return x.type !== 'package'; });
    items.unshift({ type: 'package', id: 'pkg:' + tier, tier: tier, qty: 1 });
    cartSave(items);
    return items;
  }

  // ===================== Cinematic Pack Reveal (v3) =====================
  // Seamless hybrid: the page's clickable pack IS a frame of the reference
  // video (cc-design/rv-poster.jpg = frame at RV_START_T), so the fullscreen
  // video starts at that exact pose — no visual jump. The video plays the
  // float + rip + sparkle fountain from 6.0s, and is CUT at 9.05s — the last
  // frame before the video's own card appears — behind a white flash that
  // crossfades to an opaque DOM stage (god-rays + starfield). The USER'S live
  // card (real front AND back) then performs the video's motion: rises from
  // the pack spot over-bright showing its stat back, flips to the front, and
  // settles center stage. The original video card is never on screen.
  // The video keeps playing muted underneath (fully covered) purely as the
  // sequence clock, pausing at RV_END_T. At the settled stage, clicking the
  // card flips it front/back; clicking anywhere else dismisses.
  var RV_START_T = 6.0;   // video entry point — matches rv-poster.jpg / page pack
  var RV_CUT_T   = 9.05;  // last card-free video moment; DOM stage opaque here
  var RV_RISE_T  = 9.10;  // card rise phase origin
  var RV_RISE_D  = 3.0;   // rise/flip/settle duration (s)
  var RV_END_T   = 11.60; // = RV_RISE_T + 2.5s of the card BACK; then flip + spotlight together
  function rvClamp01(x) { return x < 0 ? 0 : (x > 1 ? 1 : x); }
  function rvEase(x) { return 1 - Math.pow(1 - x, 3); } // easeOutCubic

  function revealSequence(p, onDone) {
    var reduced = false;
    try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
    var hrs = totalHours(p);
    var lvl = levelForHours(hrs);

    var ov = document.createElement('div');
    ov.className = 'cc-reveal-ov';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-label', 'Card reveal');
    var levelLine = esc(lvl.name) + ' \u00b7 ' + esc(hrs) + ' hours \u00b7 No. ' + pad3(p.cardNo || 1);
    ov.innerHTML =
      '<video class="rv-vid" muted playsinline preload="auto"></video>' +
      '<img class="rv-poster" src="cc-design/rv-poster.jpg" alt="" draggable="false"/>' +
      // DOM stage: opaque from the cut onward — the user's live card (front +
      // real stat back) performs the rise/flip/settle; original card never shows.
      '<div class="rv-scene">' +
        '<div class="rv-rays"></div>' +
        '<div class="rv-stage">' +
          '<div class="rv-center">' +
            '<div class="rv-card-glow"></div>' +
            '<div class="rv-card"><div class="rv-card3d">' +
              '<div class="rv-face rv-front">' + cardHTML(p, 'front') + '<div class="rv-shine"></div></div>' +
              '<div class="rv-face rv-back">' + cardHTML(p, 'back') + '</div>' +
            '</div></div>' +
          '</div>' +
          '<div class="rv-level-line">' + levelLine + '</div>' +
          '<div class="rv-word">' +
            '<div class="w1">Canvas Card</div>' +
            '<div class="w2">\u2014 Every Hour Counts \u2014</div>' +
            '<div class="w3">Tap the card to flip \u00b7 tap anywhere else to continue</div>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="rv-cutflash"></div>';
    document.body.appendChild(ov);
    document.body.style.overflow = 'hidden';

    var vid = ov.querySelector('.rv-vid');
    var poster = ov.querySelector('.rv-poster');
    var scene = ov.querySelector('.rv-scene');
    var flash = ov.querySelector('.rv-cutflash');
    var card = ov.querySelector('.rv-card');
    var card3d = ov.querySelector('.rv-card3d');
    var glow = ov.querySelector('.rv-card-glow');
    var faces = ov.querySelectorAll('.rv-face');

    // ambient starfield sparkles
    function sprinkle(n, cross) {
      for (var i = 0; i < n; i++) {
        var s = document.createElement('div');
        s.className = 'rv-spark' + (cross && i % 3 === 0 ? ' cross' : '');
        s.style.left = (Math.random() * 100) + '%';
        s.style.top = (Math.random() * 100) + '%';
        s.style.setProperty('--dur', (2.2 + Math.random() * 3.4) + 's');
        s.style.setProperty('--delay', (Math.random() * 4) + 's');
        s.style.setProperty('--peak', String(0.35 + Math.random() * 0.6));
        var sz = 3 + Math.random() * 5;
        s.style.width = sz + 'px'; s.style.height = sz + 'px';
        ov.appendChild(s);
      }
    }
    var done = false;
    function dismiss() {
      if (done) return;
      done = true;
      ov.classList.add('closing');
      try { vid.pause(); } catch (e) {}
      setTimeout(function () {
        if (ov.parentNode) ov.parentNode.removeChild(ov);
        document.body.style.overflow = '';
        if (onDone) onDone();
      }, reduced ? 30 : 450);
    }

    var canDismiss = false;
    var flipped = false;
    card.addEventListener('click', function (e) {
      if (!canDismiss) return;
      e.stopPropagation(); // card click flips; doesn't dismiss
      flipped = !flipped;
      ov.classList.toggle('flipped', flipped);
    });
    ov.addEventListener('click', function () { if (canDismiss) dismiss(); });
    ov.addEventListener('keydown', function (e) {
      if (!canDismiss) return;
      if (e.key === 'f' || e.key === 'F') { flipped = !flipped; ov.classList.toggle('flipped', flipped); return; }
      if (e.key === 'Enter' || e.key === 'Escape' || e.key === ' ') dismiss();
    });
    ov.tabIndex = -1;

    function settle() {
      if (!ov.classList.contains('settled')) {
        ov.classList.add('settled');
        try { vid.pause(); } catch (e) {}
        canDismiss = true;
        try { ov.focus({ preventScroll: true }); } catch (e) {}
      }
    }

    // ---------- fallback DOM scene (reduced motion / video failure) ----------
    function fallbackScene() {
      ov.classList.add('rv-fb-mode', 'on');
      scene.style.opacity = '1';
      poster.style.display = 'none';
      card3d.style.transform = 'rotateY(0deg)';
      card.style.transform = 'none';
      card.style.opacity = '1';
      glow.style.opacity = '0';
      if (!reduced) sprinkle(44, true);
      settle();
    }

    if (reduced) { fallbackScene(); return; }

    // ---------- video-clocked sequence ----------
    // All state derives from vid.currentTime so seeking works (QA + scrubbing).
    var sprinkled = false;
    function layout() {
      var t = vid.currentTime || 0;
      // poster covers the video until it is actually rendering past the start
      poster.style.opacity = (t > RV_START_T + 0.06 && vid.readyState >= 2) ? '0' : '1';
      // DOM stage fades in just before the video's card would appear and is
      // fully opaque by RV_CUT_T (video card first peeks ~9.2s — never shown)
      var sceneOp = rvClamp01((t - 8.75) / 0.30);
      scene.style.opacity = String(sceneOp);
      // white cut flash: peaks across the crossfade, decays after
      var f = t < 8.7 ? 0 : (t < RV_CUT_T ? (t - 8.7) / (RV_CUT_T - 8.7)
                                          : 1 - rvClamp01((t - RV_CUT_T) / 1.1));
      flash.style.opacity = String(rvClamp01(f));
      // card rise/flip/settle — mirrors the video card's motion: emerges from
      // the pack spot over-bright showing its BACK, flips to front, settles
      var p = t - RV_RISE_T;
      var e = rvEase(rvClamp01(p / RV_RISE_D));
      // final scale ≈ the video card's settled size (~26% of viewport width)
      var natW = card.offsetWidth || 200, natH = card.offsetHeight || 342;
      var fs = Math.min(1.6, ov.clientWidth * (ov.clientWidth < 640 ? 0.68 : 0.42) / natW, ov.clientHeight * 0.58 / natH);
      card.style.opacity = t >= RV_RISE_T ? '1' : '0';
      card.style.transform = 'translateY(' + ((1 - e) * 46) + 'vh) scale(' + (0.6 * fs + 0.4 * fs * e) + ')';
      // show the stat BACK for 2.5s; the moment it flips to the front the
      // spotlight (rays, level line, wordmark) comes on — see settle() at RV_END_T.
      // The flip itself is the settled-state CSS transition on .rv-card3d.
      var isSettled = ov.classList.contains('settled');
      var rot = isSettled ? (flipped ? 'rotateY(180deg)' : 'rotateY(0deg)') : 'rotateY(180deg)';
      if (card3d.style.transform !== rot) card3d.style.transform = rot; // no transition restarts
      // brightness on the faces, NOT .rv-card: a filter there is a grouping
      // property that flattens the 3D context and breaks the back-face flip
      var br = 'brightness(' + (1 + 1.3 * (1 - e) * (1 - e)) + ')';
      faces[0].style.filter = br; faces[1].style.filter = br;
      glow.style.opacity = String(0.95 - 0.72 * e);
      if (sceneOp >= 1 && !sprinkled) { sprinkled = true; sprinkle(44, true); }
      if (t >= RV_END_T) settle();
    }
    var raf;
    function loop() { layout(); raf = requestAnimationFrame(loop); }

    var failed = false;
    function fail() {
      if (failed || done) return;
      failed = true;
      if (raf) cancelAnimationFrame(raf);
      vid.style.display = 'none';
      fallbackScene();
    }
    if (!window.__RV_QA) vid.addEventListener('error', fail);
    var startGuard = window.__RV_QA ? null : setTimeout(function () {
      if (!failed && (vid.readyState < 2 || (vid.paused && !ov.classList.contains('settled')))) fail();
    }, 9000);
    vid.addEventListener('playing', function () { clearTimeout(startGuard); });

    requestAnimationFrame(function () { ov.classList.add('on'); });
    loop();
    if (window.__RV_QA) return; // QA harness drives time + backdrop itself
    vid.src = 'cc-design/reveal.mp4';
    vid.addEventListener('loadedmetadata', function () {
      try { vid.currentTime = RV_START_T; } catch (e) {}
    });
    var pr = vid.play();
    if (pr && pr.catch) pr.catch(fail);
  }

  // Clickable sealed-pack element that IS the reveal video's entry frame
  // (cc-design/rv-poster.jpg = frame at RV_START_T), so clicking into the
  // fullscreen video is seamless.
  function videoPackHTML() {
    // clean upright cutout of the video's pack (no background, nothing cropped)
    return '<div class="rv-pack-trigger rv-pack-cut" role="button" tabindex="0" aria-label="Sealed pack \u2014 open">' +
             '<img src="cc-design/pack-cutout.png" alt="Sealed Canvas Card collector pack" draggable="false"/>' +
           '</div>';
  }

  return { REQUIRE_TIMER: REQUIRE_TIMER, REQUIRE_PROOF: REQUIRE_PROOF, photosNeeded: photosNeeded, startingHoursCount: startingHoursCount, verifyImages: verifyImages, blockedMessage: blockedMessage,
           imgSrc: imgSrc, imgResolve: imgResolve, fitTitles: fitTitles,
           foilPackHTML: foilPackHTML, videoPackHTML: videoPackHTML,
           ripPack: ripPack, markOpened: markOpened,
           revealSequence: revealSequence,
           levelForHours: levelForHours, cardHTML: cardHTML, currentUser: currentUser,
           sessionMinutes: sessionMinutes, totalHours: totalHours,
           sessionCounts: sessionCounts, judgeManualSession: judgeManualSession,
           orders: { list: ordersGet, add: orderAdd, update: orderUpdate, undoCredits: undoOrderCredits },
           saveUser: saveUser, downscaleImage: downscaleImage, esc: esc,
           priceForLevel: priceForLevel, priceForHours: priceForHours,
           SHIPPING_FLAT: SHIPPING_FLAT, FREE_SHIP_OVER: FREE_SHIP_OVER,
           PACKAGES: PACKAGES, packageInfo: packageInfo, credits: credits,
           deviceId: deviceId, apiHeaders: apiHeaders, indigoPass: indigoPass, setIndigoPass: setIndigoPass,
           buyPackage: buyPackage, useCredits: useCredits,
           cart: { get: cartGet, add: cartAdd, addPackage: cartAddPackage,
                   remove: cartRemove, setQty: cartSetQty,
                   count: cartCount, clear: cartClear } };
})();
