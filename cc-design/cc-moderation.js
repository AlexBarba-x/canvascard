// Canvas Card — text moderation (all-ages). Works in the browser (window.CCMod)
// and in Node (require). Catches common profanity, sexual terms, slurs, and
// drug words, including l33t-speak and spacing tricks ("f u c k", "sh1t").
// Words are checked as whole words, plus a short list of unambiguous roots
// that are blocked even inside other words, so harmless words like
// "Scunthorpe", "class", "grape", or "Dickens" still pass.
(function (root) {
  'use strict';
  // whole-word blocks (after normalizing)
  var WORDS = [
    'ass', 'asses', 'arse', 'asshole', 'assholes', 'bastard', 'bastards', 'bitch', 'bitches', 'bitchy', 'bollocks',
    'boob', 'boobs', 'booty', 'butthole', 'crap', 'damn', 'dammit', 'dick', 'dicks', 'dickhead', 'dildo', 'douche',
    'fag', 'fags', 'hell', 'hentai', 'hoe', 'hoes', 'horny', 'jackass', 'jerkoff', 'jizz', 'milf', 'naked', 'nude', 'nudes',
    'nsfw', 'orgasm', 'penis', 'piss', 'pissed', 'porn', 'porno', 'prick', 'pussy', 'rape', 'raped', 'rapist', 'retard',
    'retarded', 'sex', 'sexy', 'slut', 'sluts', 'tit', 'tits', 'titty', 'titties', 'twat', 'vagina', 'wank', 'wanker',
    'whore', 'whores', 'xxx', 'cock', 'cocks', 'cum', 'cumming', 'anal', 'thot', 'stfu', 'wtf', 'lmfao', 'kys',
    'weed', 'cocaine', 'meth', 'heroin', 'stoned', 'blunt', 'dyke', 'tranny', 'spic', 'chink', 'kike', 'gook', 'wetback',
    'nazi', 'hitler', 'kkk', 'killyourself', 'suicide',
    'shit', 'shits', 'shitty', 'shite', 'cunt', 'cunts', 'fuk', 'fuking', 'fukin', 'sht', 'pedo', 'pedos', 'fucker'
  ];
  // blocked even inside other words (unambiguous)
  var ROOTS = [
    'fuck', 'fck', 'phuck', 'nigger', 'nigga', 'niggr', 'faggot', 'motherf', 'bullshit', 'shithead', 'horseshit', 'shitface',
    'blowjob', 'handjob', 'pornhub', 'onlyfans', 'cumshot', 'jerkingoff', 'masturbat', 'erection', 'ejaculat',
    'whore', 'slutty', 'asshole', 'dumbass', 'jackass', 'badass', 'dipshit', 'goddamn', 'pedophil'
  ];
  var LEET = { '0': 'o', '1': 'i', '!': 'i', '|': 'i', '3': 'e', '4': 'a', '@': 'a', '5': 's', '$': 's', '7': 't', '+': 't', '8': 'b', '9': 'g', '€': 'e', '¡': 'i' };
  var wordSet = {}; WORDS.forEach(function (w) { wordSet[w] = 1; });

  function norm(s) {
    s = String(s || '').toLowerCase();
    try { s = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, ''); } catch (e) {}
    return s.replace(/[0-9!|@$€¡+]/g, function (c) { return LEET[c] || c; });
  }
  function squash(s) { return s.replace(/(.)\1{2,}/g, '$1$1'); } // "fuuuuck" -> "fuuck"

  // Returns { ok: true } or { ok: false, word } for the first problem found.
  function check(text) {
    var n = squash(norm(text));
    if (!n.trim()) return { ok: true };
    var words = n.split(/[^a-z]+/).filter(Boolean);
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      if (wordSet[w]) return { ok: false, word: w };
      var w2 = w.replace(/(.)\1+/g, '$1'); // "asss" -> "as", "shiit" -> "shit"
      if (wordSet[w2]) return { ok: false, word: w2 };
    }
    // spaced/dotted tricks: "f u c k", "s.h.i.t" -> join single letters
    var joined = n.replace(/\b([a-z])[^a-z]+(?=[a-z]\b)/g, '$1');
    var compact = n.replace(/[^a-z]/g, '');
    var compact2 = compact.replace(/(.)\1+/g, '$1');
    for (var j = 0; j < ROOTS.length; j++) {
      var r = ROOTS[j];
      if (compact.indexOf(r) >= 0 || compact2.indexOf(r) >= 0 || joined.replace(/[^a-z]/g, '').indexOf(r) >= 0) return { ok: false, word: r };
    }
    var jw = joined.split(/[^a-z]+/).filter(Boolean);
    for (var k = 0; k < jw.length; k++) if (wordSet[jw[k]]) return { ok: false, word: jw[k] };
    return { ok: true };
  }

  var api = { check: check };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CCMod = api;
})(typeof window !== 'undefined' ? window : this);
