// Canvas Card — "Share my card": builds an Instagram-story picture (1080 × 1920) of a card,
// right on the device (nothing is uploaded), then opens the phone's share sheet or downloads it.
(function () {
  var W = 1080, H = 1920;
  var FRAMES = {
    'Print':        ['#e9e6df', '#cfcac0'],
    'Original':     ['#f4f1ea', '#d9d3c6'],
    'Exhibit':      ['#ff9ad5', '#ffd36e', '#9cff9e', '#7fd6ff', '#b493ff'],
    'Collection':   ['#8e93a2', '#f4f5f8', '#a3a8b5', '#ffffff', '#9298a6'],
    'Museum Piece': ['#9c7424', '#f3dd9a', '#b48a2e', '#fff1c2', '#a9802a'],
    'One of One':   ['#8e93a2', '#f4f5f8', '#a3a8b5', '#ffffff', '#9298a6']
  };
  function loadImg(src) {
    return new Promise(function (res, rej) { var i = new Image(); i.onload = function () { res(i); }; i.onerror = rej; i.src = src; });
  }
  function rr(x, c, y, w, h, r) {
    c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
  }
  function fitText(c, text, maxW, size, font) {
    var s = size; c.font = font.replace('{s}', s);
    while (c.measureText(text).width > maxW && s > 24) { s -= 2; c.font = font.replace('{s}', s); }
    return s;
  }
  function spaced(c, text, x, y, spacing) { // centered letter-spaced text
    var chars = text.split(''), w = chars.reduce(function (a, ch) { return a + c.measureText(ch).width + spacing; }, -spacing);
    var cx = x - w / 2;
    c.textAlign = 'left';
    chars.forEach(function (ch) { c.fillText(ch, cx, y); cx += c.measureText(ch).width + spacing; });
    c.textAlign = 'center';
  }

  function storyCanvas(p) {
    var hrs = CC.totalHours(p), lvl = CC.levelForHours(hrs).name;
    var fontsReady = (document.fonts && document.fonts.load) ? Promise.all([
      document.fonts.load('600 60px "Cormorant Garamond"'), document.fonts.load('italic 500 48px "Cormorant Garamond"'),
      document.fonts.load('500 30px "Jost"'), document.fonts.load('500 44px "Caveat"')
    ]).catch(function () {}) : Promise.resolve();
    return Promise.all([CC.imgResolve(p.image).then(loadImg), loadImg('cc-design/assets/canvas-card-mark.svg').catch(function () { return null; }), fontsReady])
      .then(function (r) {
        var art = r[0], mark = r[1];
        var cv = document.createElement('canvas'); cv.width = W; cv.height = H;
        var c = cv.getContext('2d');
        // background
        var g = c.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#1d1828'); g.addColorStop(1, '#0e0c14');
        c.fillStyle = g; c.fillRect(0, 0, W, H);
        var glow = c.createRadialGradient(W / 2, 900, 60, W / 2, 900, 820);
        glow.addColorStop(0, 'rgba(150,120,225,0.38)'); glow.addColorStop(1, 'rgba(150,120,225,0)');
        c.fillStyle = glow; c.fillRect(0, 0, W, H);
        c.textAlign = 'center'; c.textBaseline = 'alphabetic';
        // brand
        if (mark) { c.save(); c.shadowColor = 'rgba(190,160,255,0.9)'; c.shadowBlur = 28; c.drawImage(mark, W / 2 - 34, 110, 68, 68); c.restore(); }
        c.fillStyle = '#f2efe8'; c.font = '500 34px "Jost", sans-serif';
        spaced(c, 'CANVAS CARD', W / 2, 240, 9);
        // card
        var cw = 760, ch = Math.round(cw * 88 / 63), cx = (W - cw) / 2, cy = 300;
        c.save(); c.shadowColor = 'rgba(0,0,0,0.6)'; c.shadowBlur = 60; c.shadowOffsetY = 26;
        var stops = FRAMES[lvl] || FRAMES.Print, fg = c.createLinearGradient(cx, cy, cx + cw, cy + ch);
        stops.forEach(function (col, i) { fg.addColorStop(i / (stops.length - 1), col); });
        rr(cx, c, cy, cw, ch, 40); c.fillStyle = fg; c.fill(); c.restore();
        var b = 14; rr(cx + b, c, cy + b, cw - 2 * b, ch - 2 * b, 30); c.fillStyle = '#1b1724'; c.fill();
        // artwork (cover-fit into the art window)
        var ax = cx + 44, ay = cy + 44, aw = cw - 88, ah = Math.round(ch * 0.66);
        var sc = Math.max(aw / art.width, ah / art.height), sw = aw / sc, sh = ah / sc;
        c.save(); rr(ax, c, ay, aw, ah, 16); c.clip();
        c.drawImage(art, (art.width - sw) / 2, (art.height - sh) / 2, sw, sh, ax, ay, aw, ah); c.restore();
        // text on the card
        var ty = ay + ah + 92;
        c.fillStyle = '#f7f4ee';
        fitText(c, p.title || 'Untitled', aw - 20, 64, '600 {s}px "Cormorant Garamond", Georgia, serif');
        c.fillText(p.title || 'Untitled', W / 2, ty);
        c.fillStyle = '#cdbcf5'; c.font = '500 28px "Jost", sans-serif';
        spaced(c, (lvl + ' \u00b7 ' + hrs + (hrs === 1 ? ' hour' : ' hours')).toUpperCase(), W / 2, ty + 62, 5);
        if (p.signature) {
          c.fillStyle = '#e9e4da'; fitText(c, p.signature, aw - 40, 52, '500 {s}px "Caveat", cursive');
          c.fillText(p.signature, W / 2, ty + 140);
        }
        if (lvl === 'One of One') {
          c.save(); c.beginPath(); c.arc(cx + cw - 92, ay + ah - 48, 40, 0, Math.PI * 2);
          c.fillStyle = 'rgba(240,242,246,0.92)'; c.fill(); c.fillStyle = '#5b6070'; c.font = '600 30px "Cormorant Garamond", serif';
          c.fillText('1/1', cx + cw - 92, ay + ah - 38); c.restore();
        }
        // footer
        c.fillStyle = '#f2efe8'; c.font = 'italic 500 54px "Cormorant Garamond", Georgia, serif';
        c.fillText('Every hour counts.', W / 2, 1600);
        c.fillStyle = '#cdbcf5'; c.font = '500 36px "Jost", sans-serif';
        spaced(c, 'MADE ON CANVASCARD.AI', W / 2, 1685, 6);
        c.fillStyle = 'rgba(242,239,232,0.6)'; c.font = '400 30px "Jost", sans-serif';
        c.fillText('Turn your art into a collectible trading card', W / 2, 1745);
        return cv;
      });
  }

  function share(p) {
    // Inside the iPhone app: hand the picture to the native share sheet
    if (window.CC_IN_APP && typeof window.CCNativeShare === 'function') {
      return storyCanvas(p).then(function (cv) {
        var ok = window.CCNativeShare({ dataUrl: cv.toDataURL('image/png'), filename: 'canvas-card.png', text: 'My Canvas Card \u2728 Made on canvascard.ai' });
        return ok ? 'shared' : 'cancelled';
      });
    }
    return storyCanvas(p).then(function (cv) {
      return new Promise(function (res) { cv.toBlob(function (bl) { res(bl); }, 'image/png'); });
    }).then(function (blob) {
      var name = 'canvas-card-' + String(p.title || 'my-card').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '.png';
      var file = null;
      try { file = new File([blob], name, { type: 'image/png' }); } catch (e) {}
      if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
        return navigator.share({ files: [file], title: p.title || 'My Canvas Card', text: 'My Canvas Card \u2728 Made on canvascard.ai' })
          .then(function () { return 'shared'; })
          .catch(function (e) { return e && e.name === 'AbortError' ? 'cancelled' : download(blob, name); });
      }
      return download(blob, name);
    });
  }
  function download(blob, name) {
    var url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    return 'downloaded';
  }

  window.CCShare = { storyCanvas: storyCanvas, share: share };
})();
