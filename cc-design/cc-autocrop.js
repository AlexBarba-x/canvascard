// Canvas Card — automatic artwork framing (no libraries, runs in the browser).
//   CCAuto.detectArtwork(img)  -> { quad:[[x,y]x4 TL,TR,BR,BL] in image px, full:bool, score } | null
//   CCAuto.warp(img, quad)     -> <canvas> with the artwork straightened (perspective-corrected)
//   CCAuto.backgroundCheck(img)-> { solid:bool, score:0..1 }   (for 3D pieces)
// Detection: shrink the photo, grow the "background" in from the photo edges (stopping at
// strong edges / big color changes), keep the largest remaining blob, and fit 4 corners.
(function () {
  var AN = 360; // analysis size (long side)

  function analysisData(img) {
    var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
    var k = AN / Math.max(w, h);
    var aw = Math.max(8, Math.round(w * k)), ah = Math.max(8, Math.round(h * k));
    var c = document.createElement('canvas'); c.width = aw; c.height = ah;
    var x = c.getContext('2d', { willReadFrequently: true });
    x.filter = 'blur(1.2px)';
    x.drawImage(img, 0, 0, aw, ah);
    return { w: aw, h: ah, k: k, d: x.getImageData(0, 0, aw, ah).data, W: w, H: h };
  }

  function lumArr(A) {
    var n = A.w * A.h, L = new Float32Array(n);
    for (var i = 0; i < n; i++) L[i] = 0.299 * A.d[i * 4] + 0.587 * A.d[i * 4 + 1] + 0.114 * A.d[i * 4 + 2];
    return L;
  }
  function gradMag(A) {
    var w = A.w, h = A.h, d = A.d, G = new Float32Array(w * h);
    for (var y = 1; y < h - 1; y++) for (var x = 1; x < w - 1; x++) {
      var m = 0;
      for (var ch = 0; ch < 3; ch++) {
        var i = (y * w + x) * 4 + ch;
        var gx = d[i + 4] - d[i - 4], gy = d[i + w * 4] - d[i - w * 4];
        var v = Math.abs(gx) + Math.abs(gy);
        if (v > m) m = v;
      }
      G[y * w + x] = m;
    }
    return G;
  }
  function percentile(arr, p) {
    var s = Array.prototype.slice.call(arr).sort(function (a, b) { return a - b; });
    return s[Math.min(s.length - 1, Math.floor(p * s.length))];
  }
  function cdist(d, i, j) {
    var a = d[i * 4] - d[j * 4], b = d[i * 4 + 1] - d[j * 4 + 1], c = d[i * 4 + 2] - d[j * 4 + 2];
    return Math.sqrt(a * a + b * b + c * c);
  }

  // Grow background from the photo border. A step is allowed when the neighbor is similar to
  // the pixel we came from AND not sitting on a strong edge.
  function growBackground(A, G, edgeT, stepT) {
    var w = A.w, h = A.h, n = w * h, bg = new Uint8Array(n), q = new Int32Array(n), qh = 0, qt = 0;
    function seed(i) { if (!bg[i] && G[i] < edgeT * 1.6) { bg[i] = 1; q[qt++] = i; } }
    for (var x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
    for (var y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
    while (qh < qt) {
      var i = q[qh++], cx = i % w, cy = (i / w) | 0;
      var nb = [cx > 0 ? i - 1 : -1, cx < w - 1 ? i + 1 : -1, cy > 0 ? i - w : -1, cy < h - 1 ? i + w : -1];
      for (var k = 0; k < 4; k++) {
        var j = nb[k];
        if (j < 0 || bg[j]) continue;
        if (G[j] < edgeT && cdist(A.d, i, j) < stepT) { bg[j] = 1; q[qt++] = j; }
      }
    }
    return bg;
  }
  function growByColor(A, maxD) {
    var w = A.w, h = A.h, n = w * h, d = A.d, ring = [];
    for (var x = 0; x < w; x++) { ring.push(x); ring.push((h - 1) * w + x); }
    for (var y = 0; y < h; y++) { ring.push(y * w); ring.push(y * w + w - 1); }
    function med(ch) { var v = ring.map(function (i) { return d[i * 4 + ch]; }).sort(function (a, b) { return a - b; }); return v[v.length >> 1]; }
    var m = [med(0), med(1), med(2)];
    function far(i) { return Math.hypot(d[i * 4] - m[0], d[i * 4 + 1] - m[1], d[i * 4 + 2] - m[2]) >= maxD; }
    var bg = new Uint8Array(n), q = new Int32Array(n), qh = 0, qt = 0;
    ring.forEach(function (i) { if (!bg[i] && !far(i)) { bg[i] = 1; q[qt++] = i; } });
    while (qh < qt) {
      var i = q[qh++], cx = i % w, cy = (i / w) | 0;
      var nb = [cx > 0 ? i - 1 : -1, cx < w - 1 ? i + 1 : -1, cy > 0 ? i - w : -1, cy < h - 1 ? i + w : -1];
      for (var k = 0; k < 4; k++) { var j = nb[k]; if (j >= 0 && !bg[j] && !far(j)) { bg[j] = 1; q[qt++] = j; } }
    }
    return bg;
  }
  function morph(mask, w, h, iters, dilate) {
    var a = mask, b;
    for (var t = 0; t < iters; t++) {
      b = new Uint8Array(w * h);
      for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
        var i = y * w + x, v = a[i];
        var l = x > 0 ? a[i - 1] : v, r = x < w - 1 ? a[i + 1] : v, u = y > 0 ? a[i - w] : v, dn = y < h - 1 ? a[i + w] : v;
        b[i] = dilate ? (v | l | r | u | dn) : (v & l & r & u & dn);
      }
      a = b;
    }
    return a;
  }
  function largestBlob(fg, w, h) {
    var lab = new Int32Array(w * h), best = 0, bestN = 0, cur = 0, q = new Int32Array(w * h);
    for (var s = 0; s < w * h; s++) {
      if (!fg[s] || lab[s]) continue;
      cur++; var qh = 0, qt = 0, n = 0; q[qt++] = s; lab[s] = cur;
      while (qh < qt) {
        var i = q[qh++]; n++;
        var x = i % w, y = (i / w) | 0;
        var nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
        for (var k = 0; k < 4; k++) { var j = nb[k]; if (j >= 0 && fg[j] && !lab[j]) { lab[j] = cur; q[qt++] = j; } }
      }
      if (n > bestN) { bestN = n; best = cur; }
    }
    var out = new Uint8Array(w * h);
    for (var i2 = 0; i2 < w * h; i2++) out[i2] = lab[i2] === best ? 1 : 0;
    return { mask: out, n: bestN };
  }
  // fill holes: anything not reachable from the border through non-blob pixels is inside the blob
  function fillHoles(m, w, h) {
    var out = new Uint8Array(w * h), q = new Int32Array(w * h), qh = 0, qt = 0, seen = new Uint8Array(w * h);
    function s(i) { if (!m[i] && !seen[i]) { seen[i] = 1; q[qt++] = i; } }
    for (var x = 0; x < w; x++) { s(x); s((h - 1) * w + x); }
    for (var y = 0; y < h; y++) { s(y * w); s(y * w + w - 1); }
    while (qh < qt) {
      var i = q[qh++], cx = i % w, cy = (i / w) | 0;
      if (cx > 0) s(i - 1); if (cx < w - 1) s(i + 1); if (cy > 0) s(i - w); if (cy < h - 1) s(i + w);
    }
    var n = 0;
    for (var k = 0; k < w * h; k++) { out[k] = seen[k] ? 0 : 1; n += out[k]; }
    return { mask: out, n: n };
  }
  function polyArea(p) {
    var a = 0;
    for (var i = 0; i < p.length; i++) { var j = (i + 1) % p.length; a += p[i][0] * p[j][1] - p[j][0] * p[i][1]; }
    return Math.abs(a) / 2;
  }
  function angleAt(a, b, c) {
    var v1x = a[0] - b[0], v1y = a[1] - b[1], v2x = c[0] - b[0], v2y = c[1] - b[1];
    var cos = (v1x * v2x + v1y * v2y) / (Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y) || 1);
    return Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
  }

  // Corners: extreme points of the blob along the 4 diagonals, then refined by fitting a line to each side.
  function quadFromMask(m, w, h) {
    var tl = null, tr = null, br = null, bl = null, s1 = 1e9, s2 = -1e9, d1 = -1e9, d2 = 1e9;
    for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
      if (!m[y * w + x]) continue;
      var s = x + y, d = x - y;
      if (s < s1) { s1 = s; tl = [x, y]; }
      if (s > s2) { s2 = s; br = [x, y]; }
      if (d > d1) { d1 = d; tr = [x, y]; }
      if (d < d2) { d2 = d; bl = [x, y]; }
    }
    if (!tl) return null;
    var quad = [tl, tr, br, bl];
    // refine each side with a least-squares line through the blob's boundary pixels near that side
    function edgePoints(side) {
      var pts = [];
      if (side === 0 || side === 2) { // top / bottom: scan columns
        var x0 = Math.min(quad[side === 0 ? 0 : 3][0], quad[side === 0 ? 1 : 2][0]), x1 = Math.max(quad[side === 0 ? 0 : 3][0], quad[side === 0 ? 1 : 2][0]);
        var span = x1 - x0;
        for (var x = Math.round(x0 + span * 0.15); x <= x1 - span * 0.15; x++) {
          if (side === 0) { for (var y = 0; y < h; y++) if (m[y * w + x]) { pts.push([x, y]); break; } }
          else { for (var y2 = h - 1; y2 >= 0; y2--) if (m[y2 * w + x]) { pts.push([x, y2]); break; } }
        }
      } else { // right / left: scan rows
        var y0 = Math.min(quad[side === 1 ? 1 : 0][1], quad[side === 1 ? 2 : 3][1]), y1 = Math.max(quad[side === 1 ? 1 : 0][1], quad[side === 1 ? 2 : 3][1]);
        var sp = y1 - y0;
        for (var yy = Math.round(y0 + sp * 0.15); yy <= y1 - sp * 0.15; yy++) {
          if (side === 3) { for (var xx = 0; xx < w; xx++) if (m[yy * w + xx]) { pts.push([xx, yy]); break; } }
          else { for (var xx2 = w - 1; xx2 >= 0; xx2--) if (m[yy * w + xx2]) { pts.push([xx2, yy]); break; } }
        }
      }
      return pts;
    }
    function fitLine(pts, horiz) { // horiz: y = a x + b ; else x = a y + b
      if (pts.length < 6) return null;
      var n = pts.length, sx = 0, sy = 0, sxx = 0, sxy = 0;
      pts.forEach(function (p) { var u = horiz ? p[0] : p[1], v = horiz ? p[1] : p[0]; sx += u; sy += v; sxx += u * u; sxy += u * v; });
      var den = n * sxx - sx * sx; if (Math.abs(den) < 1e-6) return null;
      var a = (n * sxy - sx * sy) / den, b = (sy - a * sx) / n;
      return { a: a, b: b, horiz: horiz };
    }
    function intersect(L1, L2) { // L1 horizontal-type, L2 vertical-type
      // y = a1 x + b1 ; x = a2 y + b2  -> x = a2 (a1 x + b1) + b2
      var x = (L2.a * L1.b + L2.b) / (1 - L2.a * L1.a), y = L1.a * x + L1.b;
      return [x, y];
    }
    var T = fitLine(edgePoints(0), true), R = fitLine(edgePoints(1), false), B = fitLine(edgePoints(2), true), Lf = fitLine(edgePoints(3), false);
    if (T && R && B && Lf) {
      var q2 = [intersect(T, Lf), intersect(T, R), intersect(B, R), intersect(B, Lf)];
      var ok = q2.every(function (p) { return isFinite(p[0]) && isFinite(p[1]) && p[0] > -w * 0.05 && p[0] < w * 1.05 && p[1] > -h * 0.05 && p[1] < h * 1.05; });
      if (ok) quad = q2;
    }
    return quad;
  }

  function hullQuad(m, w, h) {
    // boundary points of the blob
    var pts = [];
    for (var y = 0; y < h; y++) {
      var first = -1, last = -1;
      for (var x = 0; x < w; x++) if (m[y * w + x]) { if (first < 0) first = x; last = x; }
      if (first >= 0) { pts.push([first, y]); if (last !== first) pts.push([last + 1, y]); }
    }
    for (var x2 = 0; x2 < w; x2++) {
      var f = -1, l = -1;
      for (var y2 = 0; y2 < h; y2++) if (m[y2 * w + x2]) { if (f < 0) f = y2; l = y2; }
      if (f >= 0) { pts.push([x2, f]); pts.push([x2, l + 1]); }
    }
    if (pts.length < 8) return null;
    // convex hull (monotone chain)
    pts.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
    function cross(o, a, b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); }
    var lower = [], upper = [];
    pts.forEach(function (p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p); });
    for (var i = pts.length - 1; i >= 0; i--) { var p = pts[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p); }
    var H = lower.slice(0, -1).concat(upper.slice(0, -1));
    // reduce to 4 vertices: repeatedly replace an edge by the intersection of its neighbors (least added area)
    function lineX(a, b, c, d) {
      var den = (a[0] - b[0]) * (c[1] - d[1]) - (a[1] - b[1]) * (c[0] - d[0]);
      if (Math.abs(den) < 1e-9) return null;
      var t1 = a[0] * b[1] - a[1] * b[0], t2 = c[0] * d[1] - c[1] * d[0];
      return [(t1 * (c[0] - d[0]) - (a[0] - b[0]) * t2) / den, (t1 * (c[1] - d[1]) - (a[1] - b[1]) * t2) / den];
    }
    var guard = 0;
    while (H.length > 4 && guard++ < 2000) {
      var n = H.length, bestI = -1, bestA = Infinity, bestX = null;
      for (var k = 0; k < n; k++) {
        var a0 = H[(k - 1 + n) % n], a1 = H[k], b1 = H[(k + 1) % n], b2 = H[(k + 2) % n];
        var X = lineX(a0, a1, b1, b2);
        if (!X) continue;
        var area = Math.abs(cross(a1, X, b1)) / 2;
        // X must lie outside the edge (enclosing), and not run away
        if (cross(a1, b1, X) * cross(a1, b1, a0) > 0) continue;
        if (X[0] < -w || X[0] > 2 * w || X[1] < -h || X[1] > 2 * h) continue;
        if (area < bestA) { bestA = area; bestI = k; bestX = X; }
      }
      if (bestI < 0) break;
      H.splice(bestI, 2, bestX);
      if (bestI === H.length) { /* wrapped: removed last + first */ }
    }
    if (H.length !== 4) return null;
    // clockwise order (screen coords), start with the vertex whose outgoing edge is most horizontal
    var cx = 0, cy = 0; H.forEach(function (p) { cx += p[0] / 4; cy += p[1] / 4; });
    H.sort(function (a, b) { return Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx); });
    var bestS = 0, bestAng = 1e9;
    for (var s2 = 0; s2 < 4; s2++) {
      var A2 = H[s2], B2 = H[(s2 + 1) % 4];
      var ang = Math.abs(Math.atan2(B2[1] - A2[1], B2[0] - A2[0]));
      var mid = (A2[1] + B2[1]) / 2;
      if (mid < cy && ang < bestAng) { bestAng = ang; bestS = s2; }
    }
    return [H[bestS], H[(bestS + 1) % 4], H[(bestS + 2) % 4], H[(bestS + 3) % 4]];
  }

  function detectArtwork(img, opts) {
    opts = opts || {};
    try {
      var A = analysisData(img), w = A.w, h = A.h, n = w * h;
      var G = gradMag(A);
      var edgeT = Math.max(24, percentile(G, 0.82));
      var tries = [['e', edgeT, 14], ['e', edgeT * 0.75, 10], ['e', edgeT * 1.3, 20], ['c', 28], ['c', 42], ['c', 60]];
      var best = null;
      for (var t = 0; t < tries.length; t++) {
        var bg = tries[t][0] === 'e' ? growBackground(A, G, tries[t][1], tries[t][2]) : growByColor(A, tries[t][1]);
        var bgN = 0; for (var i = 0; i < n; i++) bgN += bg[i];
        if (bgN < n * 0.02) { // almost no background: the photo is already just the artwork
          if (!best) best = { quad: [[0, 0], [A.W, 0], [A.W, A.H], [0, A.H]], full: true, score: 1 };
          continue;
        }
        var fg = new Uint8Array(n); for (var j = 0; j < n; j++) fg[j] = bg[j] ? 0 : 1;
        var fg0 = fg;
        for (var oi = 0; oi < 3; oi++) {
        var rad = [4, 8, 13][oi];
        fg = morph(morph(fg0, w, h, rad, false), w, h, rad, true); // open: remove specks + thin things touching the art (pencils, brushes)
        var blob = largestBlob(fg, w, h);
        var filled = fillHoles(blob.mask, w, h);
        var frac = filled.n / n;
        var dbg = window.__AC_DEBUG ? function (m) { window.__AC_DEBUG.push(tries[t].join('/') + ' r' + rad + ': ' + m); } : function () {};
        if (frac < 0.08 || frac > 0.985) { dbg('frac ' + frac.toFixed(3)); continue; }
        var q = hullQuad(filled.mask, w, h) || quadFromMask(filled.mask, w, h);
        if (!q) { dbg('no quad'); continue; }
        if (window.__AC_MASKS) window.__AC_MASKS.push({ name: tries[t].join('/') + ' r' + rad, w: w, h: h, m: Array.prototype.slice.call(filled.mask), q: q });
        var qa = polyArea(q), fill = filled.n / (qa || 1);
        var angles = [angleAt(q[3], q[0], q[1]), angleAt(q[0], q[1], q[2]), angleAt(q[1], q[2], q[3]), angleAt(q[2], q[3], q[0])];
        var angOk = angles.every(function (a) { return a > 55 && a < 125; });
        if (!angOk || fill < 0.78 || fill > 1.12) { dbg('ang ' + angles.map(Math.round) + ' fill ' + fill.toFixed(2)); continue; }
        // reject shapes that run into the photo's edge (the artwork should have background around it)
        var mgx = w * 0.015, mgy = h * 0.015;
        var touches = q.some(function (p) { return p[0] < mgx || p[0] > w - mgx || p[1] < mgy || p[1] > h - mgy; });
        if (touches && !opts.allowTouch) { dbg('touch ' + JSON.stringify(q.map(function (p) { return p.map(Math.round); }))); continue; }
        // the outline must sit on real edges (a painting's border is a strong edge)
        var es = 0, en = 0;
        for (var e = 0; e < 4; e++) {
          var a0 = q[e], a1 = q[(e + 1) % 4], steps = 60;
          for (var st = 2; st < steps - 2; st++) {
            var fx = a0[0] + (a1[0] - a0[0]) * st / steps, fy = a0[1] + (a1[1] - a0[1]) * st / steps, mx = 0;
            for (var oy = -2; oy <= 2; oy++) for (var ox = -2; ox <= 2; ox++) {
              var px = Math.round(fx) + ox, py = Math.round(fy) + oy;
              if (px > 0 && py > 0 && px < w - 1 && py < h - 1 && G[py * w + px] > mx) mx = G[py * w + px];
            }
            es += mx; en++;
          }
        }
        var edgeScore = (es / Math.max(1, en)) / edgeT;
        if (edgeScore < 0.9) { dbg('edge ' + edgeScore.toFixed(2)); continue; }
        dbg('OK fill ' + fill.toFixed(2) + ' edge ' + edgeScore.toFixed(2));
        var score = Math.min(fill, 1 / fill) + (tries[t][0] === 'e' ? 1 : 0); // prefer edge-based results
        if (!best || best.full || score > best.score) {
          best = { quad: q.map(function (p) { return [p[0] / A.k, p[1] / A.k]; }), full: false, score: score, frac: frac };
        }
        }
      }
      if (!best) return null;
      if (!best.full) {
        // pull corners in slightly so no background sliver remains
        var cx = 0, cy = 0; best.quad.forEach(function (p) { cx += p[0] / 4; cy += p[1] / 4; });
        best.quad = best.quad.map(function (p) { return [p[0] + (cx - p[0]) * 0.022, p[1] + (cy - p[1]) * 0.022]; });
      }
      return best;
    } catch (e) { return null; }
  }

  // ---- perspective warp: solve the homography that maps output rect -> source quad ----
  function solve(A, b) { // Gaussian elimination, 8x8
    var n = b.length;
    for (var i = 0; i < n; i++) {
      var mx = i; for (var r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[mx][i])) mx = r;
      var tmp = A[i]; A[i] = A[mx]; A[mx] = tmp; var tb = b[i]; b[i] = b[mx]; b[mx] = tb;
      for (var r2 = i + 1; r2 < n; r2++) {
        var f = A[r2][i] / A[i][i];
        for (var c = i; c < n; c++) A[r2][c] -= f * A[i][c];
        b[r2] -= f * b[i];
      }
    }
    var x = new Array(n);
    for (var i2 = n - 1; i2 >= 0; i2--) { var s = b[i2]; for (var c2 = i2 + 1; c2 < n; c2++) s -= A[i2][c2] * x[c2]; x[i2] = s / A[i2][i2]; }
    return x;
  }
  function homography(src, dst) { // maps src points -> dst points
    var A = [], b = [];
    for (var i = 0; i < 4; i++) {
      var x = src[i][0], y = src[i][1], u = dst[i][0], v = dst[i][1];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    var hh = solve(A, b);
    return hh.concat([1]);
  }
  function warp(img, quad, maxSide) {
    maxSide = maxSide || 2000;
    var W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
    var dist = function (a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); };
    var ow = (dist(quad[0], quad[1]) + dist(quad[3], quad[2])) / 2;
    var oh = (dist(quad[0], quad[3]) + dist(quad[1], quad[2])) / 2;
    var k = Math.min(1, maxSide / Math.max(ow, oh));
    ow = Math.max(8, Math.round(ow * k)); oh = Math.max(8, Math.round(oh * k));
    // source pixels (cap the source at 3000px long side to bound memory on phones)
    var sk = Math.min(1, 3000 / Math.max(W, H)), sw = Math.round(W * sk), sh = Math.round(H * sk);
    var sc = document.createElement('canvas'); sc.width = sw; sc.height = sh;
    var sx = sc.getContext('2d', { willReadFrequently: true }); sx.drawImage(img, 0, 0, sw, sh);
    var S = sx.getImageData(0, 0, sw, sh).data;
    var q = quad.map(function (p) { return [p[0] * sk, p[1] * sk]; });
    var Hm = homography([[0, 0], [ow, 0], [ow, oh], [0, oh]], q);
    var out = document.createElement('canvas'); out.width = ow; out.height = oh;
    var ox = out.getContext('2d'), O = ox.createImageData(ow, oh), D = O.data;
    for (var y = 0; y < oh; y++) {
      for (var x = 0; x < ow; x++) {
        var den = Hm[6] * x + Hm[7] * y + 1;
        var fx = (Hm[0] * x + Hm[1] * y + Hm[2]) / den, fy = (Hm[3] * x + Hm[4] * y + Hm[5]) / den;
        var x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0;
        if (x0 < 0) { x0 = 0; ax = 0; } if (y0 < 0) { y0 = 0; ay = 0; }
        if (x0 >= sw - 1) { x0 = sw - 2; ax = 1; } if (y0 >= sh - 1) { y0 = sh - 2; ay = 1; }
        var i00 = (y0 * sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4, o = (y * ow + x) * 4;
        for (var c = 0; c < 3; c++) {
          D[o + c] = (S[i00 + c] * (1 - ax) + S[i10 + c] * ax) * (1 - ay) + (S[i01 + c] * (1 - ax) + S[i11 + c] * ax) * ay;
        }
        D[o + 3] = 255;
      }
    }
    ox.putImageData(O, 0, 0);
    return out;
  }

  // ---- background check for 3D pieces: is the border a plain, solid color? ----
  function backgroundCheck(img) {
    try {
      var A = analysisData(img), w = A.w, h = A.h, d = A.d, ring = Math.max(3, Math.round(Math.min(w, h) * 0.06));
      var px = [];
      for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
        var top = y < ring, left = x < ring, right = x >= w - ring, bottom = y >= h - ring;
        if (!(top || left || right)) continue;             // bottom edge is usually the table, skip it
        if (bottom && !(left || right)) continue;
        var i = (y * w + x) * 4; px.push([d[i], d[i + 1], d[i + 2]]);
      }
      function med(ch) { var s = px.map(function (p) { return p[ch]; }).sort(function (a, b) { return a - b; }); return s[s.length >> 1]; }
      var m = [med(0), med(1), med(2)], close = 0;
      px.forEach(function (p) { if (Math.hypot(p[0] - m[0], p[1] - m[1], p[2] - m[2]) < 34) close++; });
      var score = close / px.length;
      // and the ring should be smooth (few strong edges)
      var G = gradMag(A), edgy = 0, cnt = 0;
      for (var y2 = 1; y2 < h - 1; y2++) for (var x2 = 1; x2 < w - 1; x2++) {
        var inRing = y2 < ring || x2 < ring || x2 >= w - ring;
        if (!inRing || (y2 >= h - ring && x2 >= ring && x2 < w - ring)) continue;
        cnt++; if (G[y2 * w + x2] > 60) edgy++;
      }
      var smooth = 1 - edgy / Math.max(1, cnt);
      return { solid: score >= 0.72 && smooth >= 0.9, score: score, smooth: smooth, color: m };
    } catch (e) { return { solid: true, score: 1 }; }
  }

  // Trim plain bands left at the edges after straightening (white canvas sides, a strip of table).
  // A band = edge lines that are uniform and clearly different from the artwork just inside them.
  function trimBands(canvas) {
    var w = canvas.width, h = canvas.height, x = canvas.getContext('2d', { willReadFrequently: true });
    var d = x.getImageData(0, 0, w, h).data;
    function lineStats(horiz, idx) {
      var n = horiz ? w : h, r = 0, g = 0, b = 0, rr = 0, gg = 0, bb = 0, step = Math.max(1, Math.floor(n / 200)), c = 0;
      for (var t = 0; t < n; t += step) {
        var i = horiz ? (idx * w + t) * 4 : (t * w + idx) * 4;
        r += d[i]; g += d[i + 1]; b += d[i + 2]; rr += d[i] * d[i]; gg += d[i + 1] * d[i + 1]; bb += d[i + 2] * d[i + 2]; c++;
      }
      r /= c; g /= c; b /= c;
      var sd = Math.sqrt(Math.max(0, (rr / c - r * r + gg / c - g * g + bb / c - b * b) / 3));
      return { m: [r, g, b], sd: sd };
    }
    function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }
    function scan(horiz, fromEnd) {
      var n = horiz ? h : w, max = Math.floor(n * 0.08), ref = lineStats(horiz, fromEnd ? n - 1 : 0);
      var inner = lineStats(horiz, fromEnd ? n - 1 - Math.floor(n * 0.12) : Math.floor(n * 0.12));
      if (ref.sd > 26 || dist(ref.m, inner.m) < 40) return 0;
      var k = 0;
      for (; k < max; k++) {
        var st = lineStats(horiz, fromEnd ? n - 1 - k : k);
        if (st.sd > 30 || dist(st.m, ref.m) > 38) break;
      }
      return k >= max ? 0 : k; // whole 8% uniform? probably artwork, don't trim
    }
    var top = scan(true, false), bottom = scan(true, true), left = scan(false, false), right = scan(false, true);
    if (!(top || bottom || left || right)) return canvas;
    var pad = 2, nx = left ? left + pad : 0, ny = top ? top + pad : 0;
    var nw = w - nx - (right ? right + pad : 0), nh = h - ny - (bottom ? bottom + pad : 0);
    if (nw < w * 0.8 || nh < h * 0.8) return canvas;
    var o = document.createElement('canvas'); o.width = nw; o.height = nh;
    o.getContext('2d').drawImage(canvas, nx, ny, nw, nh, 0, 0, nw, nh);
    return o;
  }
  function warpAndTrim(img, quad, maxSide) { return trimBands(warp(img, quad, maxSide)); }

  // Full pipeline: find + straighten, then look again inside the result to shave off any
  // leftover margin (unpainted canvas edge, a canvas side seen at an angle, a strip of table).
  function frame(img, maxSide) {
    var d1 = detectArtwork(img);
    if (!d1 || d1.full) return null;
    var c = warp(img, d1.quad, maxSide || 2400);
    var d2 = detectArtwork(c, { allowTouch: true });
    if (d2 && !d2.full && d2.frac >= 0.7) c = warp(c, d2.quad, maxSide || 2400);
    return trimBands(c);
  }

  window.CCAuto = { detectArtwork: detectArtwork, frame: frame, warp: warpAndTrim, warpRaw: warp, trimBands: trimBands, backgroundCheck: backgroundCheck };
})();
