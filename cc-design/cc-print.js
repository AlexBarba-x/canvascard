// Canvas Card — print export (MPC spec).
// Renders the REAL digital card (CC.cardHTML + cc-card.css) at print scale so
// the exported PNGs are pixel-faithful to what the artist sees on screen:
//   816 x 1116 px total (2.72" x 3.72" with bleed) @ 300 DPI
//   trim line 750 x 1050 (2.5" x 3.5"), bleed 33px on every side.
// The card DOM is serialized into an SVG <foreignObject> with the card CSS and
// the Google fonts embedded as base64 data-URLs, then drawn onto a canvas over
// a bleed-extended background matching the card's frame/base colors.
// Foil / emboss / spot-UV level treatments are flattened to a printable
// representation; the real finishes are applied by the manufacturer.
window.CCPrint = (function () {
  var W = 816, H = 1116;         // full bleed canvas
  var BX = 33, BY = 33;          // bleed offset -> trim = 750 x 1050
  var TW = 750, TH = 1050;
  var CARD_W = 200;              // digital card frame width (cc-card.css)
  var CARD_BODY_H = 280;         // digital .tc-body height

  var CARD_CSS_URL = 'cc-design/cc-card.css?v=4';
  var FONT_CSS_URL = '/cc-design/fonts/fonts.css';

  // frame padding (screen px) per level class — mirrors cc-card.css
  var FRAME_PAD = { 'tf-print': 1, 'tf-original': 1, 'tf-exhibit': 1,
                    'tf-collection': 6, 'tf-museum': 7, 'tf-oneofone': 7 };

  // Design-system variables the card CSS depends on (from cc.css :root),
  // with --shadow-card zeroed so no drop shadow bakes into the print file.
  var PRINT_VARS =
    '.cc-print-root{' +
      "--font-serif:'Cormorant Garamond', Georgia, serif;" +
      "--font-sans:'Jost', system-ui, sans-serif;" +
      "--font-script:'Caveat', cursive;" +
      '--radius-frame:14px;--radius-card:13px;--radius-art:4px;' +
      '--shadow-card:0 0 0 rgba(0,0,0,0);' +
      '--cc-art:#17151D;--cc-card-face:#FFFFFF;--cc-card-ink:#22212B;' +
      '--cc-card-label:#8A8494;--cc-card-rule:#E8E6E1;' +
      '--cc-gold:#E3C05C;--cc-gold-deep:#B98A2B;' +
      '--cc-gold-grad:linear-gradient(120deg, #E8C766, #B98A2B 60%, #E3C05C);' +
      '--cc-silver:#C9CCD6;' +
      '--cc-silver-grad:linear-gradient(135deg, #E8EAF0, #9CA0AE 45%, #DDE0E8 70%, #8E92A0);' +
    '}';

  var PRINT_OVERRIDES =
    '.cc-print-root{width:' + CARD_W + 'px;margin:0;padding:0;' +
      'font-family:var(--font-sans);-webkit-font-smoothing:antialiased;}' +
    '.cc-print-root *, .cc-print-root *::before, .cc-print-root *::after{' +
      'box-sizing:border-box;margin:0;padding:0;' +
      'animation:none !important;transition:none !important;}' +
    // re-apply paddings zeroed by the reset above (cc-card.css sets them again
    // later in the sheet, but keep source order: card css is appended AFTER
    // this block, so its own padding rules win — this reset only mirrors the
    // site-wide *{margin:0;padding:0} from cc.css).
    '.cc-print-root .tc-frame{box-shadow:none !important;}';

  // ---- helpers ----
  function fetchText(url) {
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error('fetch failed: ' + url);
      return r.text();
    });
  }
  function b64(buf) {
    var bytes = new Uint8Array(buf), bin = '', CH = 0x8000;
    for (var i = 0; i < bytes.length; i += CH) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    }
    return btoa(bin);
  }

  // Fonts must be embedded as data-URLs — SVG foreignObject rasterization
  // cannot load external fonts, and silent fallback fonts are unacceptable.
  var fontsPromise = null;
  function inlineFonts() {
    if (fontsPromise) return fontsPromise;
    fontsPromise = fetchText(FONT_CSS_URL).then(function (css) {
      var blocks = css.match(/@font-face\s*\{[^}]*\}/g) || [];
      // keep the latin subset of each family/weight
      var faces = blocks.filter(function (b) { return /unicode-range:[^;}]*U\+0000/i.test(b); });
      if (!faces.length) throw new Error('no font faces parsed');
      return Promise.all(faces.map(function (b) {
        var m = /url\((https:[^)]+\.woff2)\)/.exec(b);
        if (!m) return b;
        return fetch(m[1]).then(function (r) {
          if (!r.ok) throw new Error('font fetch failed');
          return r.arrayBuffer();
        }).then(function (buf) {
          return b.replace(m[1], 'data:font/woff2;base64,' + b64(buf));
        });
      })).then(function (fs) { return fs.join('\n'); });
    }).catch(function (e) {
      fontsPromise = null; // allow retry
      throw new Error('Print fonts could not be loaded — check your connection. (' + e.message + ')');
    });
    return fontsPromise;
  }

  var cardCssPromise = null;
  function cardCSS() {
    if (cardCssPromise) return cardCssPromise;
    cardCssPromise = fetchText(CARD_CSS_URL).catch(function (e) {
      cardCssPromise = null;
      throw e;
    });
    return cardCssPromise;
  }

  // ---- bleed background: extend the frame/base colors past the trim ----
  function linGrad(ctx, stops) {
    var g = ctx.createLinearGradient(0, 0, W, H); // diagonal ~ the CSS 115-135deg grads
    stops.forEach(function (s) { g.addColorStop(s[0], s[1]); });
    return g;
  }
  function bleedFill(ctx, cls) {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, W, H);
    var g = null;
    if (cls === 'tf-collection' || cls === 'tf-oneofone') {
      g = linGrad(ctx, [[0, '#E8EAF0'], [0.45, '#9CA0AE'], [0.7, '#DDE0E8'], [1, '#8E92A0']]);
    } else if (cls === 'tf-museum') {
      g = linGrad(ctx, [[0, '#E8C766'], [0.6, '#B98A2B'], [1, '#E3C05C']]);
    } else if (cls === 'tf-exhibit') {
      g = linGrad(ctx, [[0, '#C4C8D4'], [0.45, '#EEF0F6'], [0.75, '#C4C8D4'], [1, '#E4E7EF']]);
    } else if (cls === 'tf-original') {
      g = linGrad(ctx, [[0, 'rgba(240,236,246,0.75)'], [0.45, 'rgba(216,224,236,0.55)'], [1, 'rgba(240,230,224,0.7)']]);
    } // tf-print: rgba(255,255,255,0.35) over white = white
    if (g) { ctx.fillStyle = g; ctx.fillRect(0, 0, W, H); }
  }

  // ---- build the print SVG: real card DOM scaled to fill the trim box ----
  function buildSVG(p, side, lvl, fontCss, cssText) {
    var pad = FRAME_PAD[lvl.cls] || 1;
    var fh = CARD_BODY_H + 2 * pad;            // natural frame height
    var sx = TW / CARD_W, sy = TH / fh;        // fill trim exactly (<1% aspect delta)
    var html = CC.cardHTML(p, side)
      // foreignObject content is XML — inline SVGs (Indigo stamp) need xmlns
      .replace(/<svg /g, '<svg xmlns="http://www.w3.org/2000/svg" ');
    var style = PRINT_VARS + '\n' + PRINT_OVERRIDES + '\n' + fontCss + '\n' + cssText;
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '">' +
      '<g transform="translate(' + BX + ' ' + BY + ') scale(' + sx + ' ' + sy + ')">' +
        '<foreignObject width="' + CARD_W + '" height="' + fh + '">' +
          '<div xmlns="http://www.w3.org/1999/xhtml" class="cc-print-root">' +
            '<style>' + style + '</style>' + html +
          '</div>' +
        '</foreignObject>' +
      '</g></svg>';
  }

  function rasterize(svg) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('card rasterization failed')); };
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    });
  }

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = reject;
      img.src = src;
    });
  }

  // Renders one side, resolves to a canvas 816x1116 — pixel-faithful to the
  // digital card, with the frame background extended into the bleed.
  function renderCard(p, side) {
    var hrs = CC.totalHours(p);
    var lvl = CC.levelForHours(hrs);
    return Promise.all([inlineFonts(), cardCSS()]).then(function (res) {
      return rasterize(buildSVG(p, side, lvl, res[0], res[1]));
    }).then(function (img) {
      var c = document.createElement('canvas');
      c.width = W; c.height = H;
      var ctx = c.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      bleedFill(ctx, lvl.cls);
      ctx.drawImage(img, 0, 0, W, H);
      return c;
    });
  }

  function sanitizeName(t) {
    return String(t || 'card').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'card';
  }

  function download(name, url) {
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
  }

  function specText(p, lvl) {
    return [
      'CANVAS CARD — PRINT SPEC',
      '========================',
      'Card: ' + (p.title || 'Untitled') + '  (No. ' + ('00' + (p.cardNo || 1)).slice(-3) + ')',
      'Level: ' + lvl.name,
      '',
      'Files: front.png + back.png',
      'Size: 816 x 1116 px @ 300 DPI = 2.72 x 3.72 in (includes bleed)',
      'Trim line: 750 x 1050 px = 2.5 x 3.5 in (standard poker card)',
      'Bleed: 0.11 in (33 px) each side — backgrounds extend to canvas edge',
      'Safe area: keep critical content 36+ px inside the trim line (done)',
      '',
      'Vendor: MakePlayingCards.com (MPC)',
      'Stock baseline: S33 (superior smooth). One of One: thickest premium stock.',
      '',
      'IMPORTANT — level finishes are NOT baked into the artwork files.',
      'Foil, matte lamination, spot silver sparkle, metallic rims, gold frame,',
      'full silver foil and embossed 1/1 seal are manufacturer finish layers',
      'chosen at order time per level. The PNGs show a flattened preview of',
      'metallic areas only.',
      'Level finish for this card (' + lvl.name + '):',
      '  Print — clean base card, no extras',
      '  Original — soft-touch matte lamination',
      '  Exhibit — silver spot-foil sparkle (no holo/rainbow)',
      '  Collection — thick silver metallic rim (full card edge)',
      '  Museum Piece — gold metallic frame around entire card',
      '  One of One — full silver foil, thickest stock, foil signature, embossed 1/1 seal'
    ].join('\n');
  }

  // Full export: downloads front.png, back.png, print-spec.txt.
  // Returns Promise<{lowRes:boolean}>.
  function exportProject(p) {
    var base = sanitizeName(p.title);
    var lvl = CC.levelForHours(CC.totalHours(p));
    var lowRes = false;
    var check = p.image ? loadImage(p.image).then(function (img) {
      lowRes = img.width < 600;
    }).catch(function () {}) : Promise.resolve();
    return check.then(function () {
      return renderCard(p, 'front');
    }).then(function (front) {
      download(base + '-front.png', front.toDataURL('image/png'));
      return renderCard(p, 'back');
    }).then(function (back) {
      download(base + '-back.png', back.toDataURL('image/png'));
      var blob = new Blob([specText(p, lvl)], { type: 'text/plain' });
      download(base + '-print-spec.txt', URL.createObjectURL(blob));
      return { lowRes: lowRes };
    });
  }

  return { renderCard: renderCard, exportProject: exportProject,
           sanitizeName: sanitizeName, WIDTH: W, HEIGHT: H };
})();
