// Canvas Card — shared auth nav. Injects Log In / account chip into the nav + menu.
(function () {
  function getUsers() { try { return JSON.parse(localStorage.getItem('cc_users') || '{}'); } catch (e) { return {}; } }
  var sessionEmail = localStorage.getItem('cc_session');
  var user = sessionEmail ? getUsers()[sessionEmail] : null;
  var onAuthPage = /auth\.html/.test(location.pathname);

  // --- Nav button / account dropdown ---
  var navRight = document.querySelector('.nav-right');
  if (navRight) {
    if (user) {
      var wrap = document.createElement('div');
      wrap.style.cssText = 'position:relative;display:inline-block;';
      var mq = document.createElement('style');
      mq.textContent = '@media (max-width: 640px) { .nav-right .cc-account-chip { display: inline-flex !important; padding: 8px 12px; font-size: 14px; } }';
      document.head.appendChild(mq);
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'cc-btn cc-btn-ghost cc-account-chip';
      chip.setAttribute('aria-haspopup', 'true');
      chip.setAttribute('aria-expanded', 'false');
      chip.textContent = '\u25CF ' + user.name + ' \u25BE';
      chip.style.whiteSpace = 'nowrap';
      chip.style.color = '#C9B8E8';
      chip.style.borderColor = '#C9B8E8';
      chip.style.cursor = 'pointer';
      chip.style.background = 'transparent';
      chip.style.fontFamily = 'Jost, sans-serif';
      wrap.appendChild(chip);

      var panel = document.createElement('div');
      panel.style.cssText = 'display:none;position:absolute;top:calc(100% + 8px);right:0;min-width:180px;max-width:calc(100vw - 24px);' +
        'background:#201E27;border:1px solid rgba(255,255,255,0.16);border-radius:10px;padding:6px;z-index:1000;' +
        'box-shadow:0 12px 32px rgba(0,0,0,0.5);font-family:Jost,sans-serif;';
      function ddItem(label, href, onClick) {
        var a = document.createElement('a');
        a.href = href;
        a.textContent = label;
        a.style.cssText = 'display:block;padding:10px 14px;border-radius:7px;color:#FFFFFF;text-decoration:none;' +
          'font-size:15px;line-height:1.3;';
        a.addEventListener('mouseenter', function () { a.style.background = 'rgba(201,184,232,0.14)'; a.style.color = '#C9B8E8'; });
        a.addEventListener('mouseleave', function () { a.style.background = 'transparent'; a.style.color = '#FFFFFF'; });
        if (onClick) a.addEventListener('click', onClick);
        panel.appendChild(a);
        return a;
      }
      ddItem('My Collection', 'my-collection.html?v=5');
      ddItem('My Orders', 'orders.html?v=1');
      ddItem('My Account', 'account.html');
      var rule = document.createElement('div');
      rule.style.cssText = 'height:1px;background:rgba(255,255,255,0.12);margin:6px 8px;';
      panel.appendChild(rule);
      ddItem('Log Out', '#', function (e) {
        e.preventDefault();
        localStorage.removeItem('cc_session');
        location.reload();
      });
      wrap.appendChild(panel);

      function setOpen(open) {
        panel.style.display = open ? 'block' : 'none';
        chip.setAttribute('aria-expanded', open ? 'true' : 'false');
      }
      chip.addEventListener('click', function (e) {
        e.stopPropagation();
        setOpen(panel.style.display === 'none');
      });
      document.addEventListener('click', function (e) {
        if (!wrap.contains(e.target)) setOpen(false);
      });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') setOpen(false);
      });
      navRight.insertBefore(wrap, navRight.firstChild);
    } else if (!onAuthPage) {
      var el = document.createElement('a');
      el.className = 'cc-btn cc-btn-ghost';
      el.style.whiteSpace = 'nowrap';
      el.textContent = 'Log In';
      el.href = 'auth.html';
      navRight.insertBefore(el, navRight.firstChild);
    }
  }

  // --- Cart icon + badge (self-contained; works without cc-cards.js) ---
  function cartCount() {
    var email = localStorage.getItem('cc_session');
    var key = email ? 'cc_cart_' + email : 'cc_cart_guest';
    try {
      return JSON.parse(localStorage.getItem(key) || '[]')
        .reduce(function (n, x) { return n + (x.qty || 0); }, 0);
    } catch (e) { return 0; }
  }
  if (navRight && !onAuthPage) {
    var cartLink = document.createElement('a');
    cartLink.href = 'cart.html?v=3';
    cartLink.setAttribute('aria-label', 'Cart');
    cartLink.title = 'Cart';
    cartLink.style.cssText = 'position:relative;display:inline-flex;align-items:center;justify-content:center;' +
      'width:40px;height:40px;color:#FFFFFF;text-decoration:none;';
    cartLink.innerHTML =
      '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M5.5 8.5h13l-1 12h-11l-1-12z"/><path d="M9 8.5V7a3 3 0 0 1 6 0v1.5"/></svg>' +
      '<span class="cc-cart-badge" style="display:none;position:absolute;top:1px;right:-2px;min-width:17px;height:17px;padding:0 4px;' +
      'border-radius:9px;background:#cdbcf5;color:#201E27;font-family:Jost,sans-serif;font-size:11px;font-weight:600;' +
      'line-height:17px;text-align:center;"></span>';
    var newProjBtn = navRight.querySelector('a.cc-btn-primary');
    navRight.insertBefore(cartLink, newProjBtn ? newProjBtn.nextSibling : navRight.firstChild);
    var badge = cartLink.querySelector('.cc-cart-badge');
    function refreshBadge() {
      var n = cartCount();
      badge.textContent = n > 99 ? '99+' : n;
      badge.style.display = n > 0 ? 'block' : 'none';
    }
    refreshBadge();
    document.addEventListener('cc-cart-changed', refreshBadge);
    window.addEventListener('storage', refreshBadge);
  }

  // --- Logged in: swap "Join the Waitlist" buttons for "New Project" ---
  if (user) {
    document.querySelectorAll('.menu-waitlist').forEach(function (w) {
      w.textContent = 'New Project';
      w.href = 'canvascard-new-project.html?v=12';
    });
    document.querySelectorAll('a').forEach(function (a) {
      if (/join the waitlist/i.test(a.textContent) && !a.classList.contains('menu-waitlist')) {
        a.textContent = 'Start a Project';
        a.href = 'canvascard-new-project.html?v=12';
      }
    });
  }

  // --- Menu entries ---
  var menuList = document.querySelector('.menu-panel ul');
  if (menuList && !menuList.querySelector('a[href^="faq.html"]')) {
    var lf = document.createElement('li'); var af = document.createElement('a');
    af.href = 'faq.html'; af.textContent = 'FAQ'; lf.appendChild(af); menuList.appendChild(lf);
  }
  if (menuList && !user) {
    var li = document.createElement('li');
    var a2 = document.createElement('a');
    a2.href = 'auth.html';
    a2.textContent = 'Log In / Sign Up';
    li.appendChild(a2);
    menuList.appendChild(li);
  }

  // --- Footer: help email + legal links (every page) ---
  (function () {
    var f = document.querySelector('footer.cc-footer');
    if (!f || f.querySelector('.f-help')) return;
    var st = document.createElement('style');
    st.textContent = '.f-help{margin-top:14px;font-size:0.92rem;color:var(--cc-bone-bright,#e9e4f0)}' +
      '.f-help a,.f-legal a{color:var(--cc-lavender,#c9b8e8)}' +
      '.f-legal{margin-top:8px;font-size:0.8rem;letter-spacing:0.06em}.f-legal a{margin:0 8px;text-decoration:none}';
    document.head.appendChild(st);
    var h = document.createElement('p');
    h.className = 'f-help';
    h.innerHTML = 'Questions? See the <a href="faq.html">FAQ</a> or email <a href="mailto:sydney@canvascard.ai">sydney@canvascard.ai</a>';
    var l = document.createElement('div');
    l.className = 'f-legal';
    l.innerHTML = '<a href="faq.html">FAQ</a>\u00b7<a href="terms.html">Terms &amp; Community Rules</a>\u00b7<a href="privacy.html">Privacy Policy</a>';
    f.appendChild(h); f.appendChild(l);
  })();

  // --- App mode: register the service worker (installable app; never caches /api or creator) ---
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () {}); });
  }

  // --- Glitch reporter: send browser errors to Canvas Card so they get fixed ---
  (function () {
    var sent = 0, seen = {};
    function report(kind, message, where, stack) {
      try {
        message = String(message || '').slice(0, 400);
        if (!message || sent >= 5 || seen[message]) return;
        if (/ResizeObserver loop|Script error\.?$/.test(message)) return; // harmless browser noise
        seen[message] = 1; sent++;
        var body = JSON.stringify({ kind: kind, message: message, where: String(where || '').slice(0, 200), stack: String(stack || '').slice(0, 800), page: location.pathname + location.search.slice(0, 60) });
        if (navigator.sendBeacon) navigator.sendBeacon('/api/report', new Blob([body], { type: 'application/json' }));
        else fetch('/api/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body, keepalive: true }).catch(function () {});
      } catch (e) {}
    }
    window.addEventListener('error', function (e) {
      if (e && e.target && e.target !== window && (e.target.src || e.target.href)) {
        var u = e.target.src || e.target.href;
        if (/\/cc-design\/|\.js|\.css/.test(u)) report('load', 'Failed to load ' + u.replace(location.origin, ''), e.target.tagName);
        return;
      }
      report('error', e && e.message, (e && e.filename ? e.filename.replace(location.origin, '') : '') + ':' + (e && e.lineno), e && e.error && e.error.stack);
    }, true);
    window.addEventListener('unhandledrejection', function (e) {
      var r = e && e.reason;
      report('promise', (r && r.message) || String(r), '', r && r.stack);
    });
    window.CCReport = report;
  })();
})();
