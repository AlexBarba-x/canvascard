// Canvas Card — waitlist helper (shared). CCWaitlist.join({ email, name, source, interest })
// resolves to { ok, already?, error? }. CCWaitlist.checkoutOpen() resolves to true/false.
(function () {
  function join(d) {
    return fetch('/api/waitlist', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d || {})
    }).then(function (r) { return r.json(); })
      .catch(function () { return { ok: false, error: 'Couldn\u2019t reach Canvas Card \u2014 please try again in a moment.' }; });
  }
  function checkoutOpen() {
    return fetch('/api/config').then(function (r) { return r.json(); })
      .then(function (j) { return !!(j && j.checkoutOpen); })
      .catch(function () { return false; });
  }
  window.CCWaitlist = { join: join, checkoutOpen: checkoutOpen };
})();
