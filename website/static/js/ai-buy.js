// /ai/buy: the iPhone's code from the link in Ask or the add-on (?phone=7F3KQ9M2), and the payment link
// with it. Stripe keeps the code as the checkout's client_reference_id, and /api/ai-key puts it in the
// key. People never see it: the page only says that the key is for that iPhone. Without one in the
// address, nothing can be bought, and the page says where to start.
(function () {
  'use strict';
  var CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

  /** The code in the address, in its stored form, or null. The same rules as the add-on and api/_lib/ai-key.js. */
  function cleanCode(text) {
    var code = String(text == null ? '' : text).replace(/\s+/g, '').replace(/-/g, '').toUpperCase()
      .replace(/O/g, '0').replace(/[IL]/g, '1');
    if (code.length !== 8) return null;
    for (var i = 0; i < code.length; i++) if (CROCKFORD.indexOf(code[i]) < 0) return null;
    return code;
  }

  /** A payment link with the phone code added (Stripe takes client_reference_id from the address). */
  function payLink(base, code) {
    if (!/^https:\/\/buy\.stripe\.com\//.test(base || '') || !code) return null;
    return base + (base.indexOf('?') < 0 ? '?' : '&') + 'client_reference_id=' + encodeURIComponent(code);
  }

  /** What the page says instead of selling, once Ask is closing. */
  function closingWords(day) {
    return 'Keys are no longer sold, because Ask closes on ' + day + '. A key you already have works until then.';
  }

  function show(root, code, closes) {
    var links = { phone: root.getAttribute('data-link-phone') };
    var open = !closes && !!payLink(links.phone, 'X');
    if (closes) root.querySelector('[data-closed]').textContent = closingWords(closes);
    root.querySelector('[data-for-phone]').hidden = !code;
    root.querySelector('[data-no-phone]').hidden = !!code;
    root.querySelector('[data-closed]').hidden = open;
    var buttons = root.querySelectorAll('[data-buy]');
    for (var i = 0; i < buttons.length; i++) {
      var button = buttons[i];
      var href = open ? payLink(links[button.getAttribute('data-buy')], code) : null;
      if (href) {
        button.setAttribute('href', href);
        button.removeAttribute('aria-disabled');
      } else {
        button.setAttribute('href', '#');
        button.setAttribute('aria-disabled', 'true');
      }
    }
  }

  function start() {
    var root = document.querySelector('[data-ai-buy]');
    if (!root) return;
    var code = cleanCode(new URLSearchParams(location.search).get('phone'));
    show(root, code);
    // Nothing is sold once Ask is closing. If that can't be asked, the page sells as usual.
    fetch('/api/ask/status').then(function (res) { return res.json(); }).then(function (said) {
      if (said && said.words) show(root, code, said.words);
    }).catch(function () {});
    root.addEventListener('click', function (event) {
      var button = event.target.closest('[data-buy]');
      if (button && button.getAttribute('aria-disabled') === 'true') event.preventDefault();
    });
  }

  if (typeof module !== 'undefined') module.exports = { cleanCode: cleanCode, payLink: payLink, show: show, closingWords: closingWords };
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
  }
})();
