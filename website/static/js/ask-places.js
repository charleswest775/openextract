// The Ask edition's places: the live count on /ask, the home page and the Mac and Windows download pages,
// and the buttons that take a place and start the download. The number is always the one /api/ask/places just gave.
// When it can't be had, the page says so and shows no number.
(function () {
  'use strict';
  var API = '/api/ask/places';
  // This browser's place ({ place, number, of, platform }), so downloading again doesn't take another
  var KEPT = 'openextract-ask-place';
  // The code this browser asks for a place with, made and kept before it asks: if the answer gets lost on
  // the way, asking again gives the place already taken, not another
  var CODE = 'openextract-ask-code';
  var CODE_SHAPE = /^[A-Za-z0-9_-]{43}$/;

  function whole(n) { return typeof n === 'number' && n >= 0 && Math.floor(n) === n; }

  /** What to show for the server's answer. Anything it didn't clearly say is 'down'. */
  function viewOf(body) {
    if (body && body.state === 'soon') return { view: 'soon' };
    if (!body || !whole(body.of) || body.of < 1) return { view: 'down' };
    if (body.state === 'full' || (body.state === 'open' && body.left === 0)) return { view: 'full', of: body.of };
    if (body.state === 'open' && whole(body.left) && body.left <= body.of) return { view: 'open', of: body.of, left: body.left };
    return { view: 'down' };
  }

  /** The count in words. */
  function countWords(v) {
    if (v.view === 'open') return v.left + ' of the first ' + v.of + ' places left';
    if (v.view === 'full') return 'All ' + v.of + ' places are taken';
    if (v.view === 'soon') return 'Opens soon';
    if (v.view === 'taken') return 'You have place ' + v.number + ' of ' + v.of;
    return 'The places can’t be checked right now';
  }

  /** A place the server gave, or null if any part of it is missing. */
  function placeOf(body, platform) {
    if (!body || typeof body.place !== 'string' || !body.place || !whole(body.number) || !whole(body.of)) return null;
    return { place: body.place, number: body.number, of: body.of, platform: platform };
  }

  /** 32 random bytes as base64url, or '' where the browser has none to give (the server makes one then). */
  function newCode() {
    try {
      var bytes = crypto.getRandomValues(new Uint8Array(32));
      return btoa(String.fromCharCode.apply(null, bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    } catch (e) { return ''; }
  }

  /** A download address to send the browser to: https, or a path on this site. */
  function goodUrl(url) { return typeof url === 'string' && /^(https:\/\/|\/(?!\/))/.test(url); }

  /** The answer as { status, body }; status 0 when there was none. */
  function ask(options, wait) {
    var stop = new AbortController();
    var timer = setTimeout(function () { stop.abort(); }, wait);
    options.signal = stop.signal;
    options.cache = 'no-store';
    return fetch(API, options)
      .then(function (res) {
        return res.json().catch(function () { return null; }).then(function (body) { return { status: res.status, body: body }; });
      })
      .catch(function () { return { status: 0, body: null }; })
      .then(function (answer) { clearTimeout(timer); return answer; });
  }

  // This browser's place, and the code it asks for one with
  var kept = null;
  var code = '';
  function readKept() {
    try {
      var saved = JSON.parse(localStorage.getItem(KEPT));
      return placeOf(saved, saved && saved.platform);
    } catch (e) { return null; }
  }
  function keep(place) {
    kept = place;
    try {
      if (place) localStorage.setItem(KEPT, JSON.stringify(place));
      else localStorage.removeItem(KEPT);
    } catch (e) { /* storage is off: the place lasts as long as this page */ }
  }

  function myCode() {
    try { code = localStorage.getItem(CODE) || code; } catch (e) { /* storage is off */ }
    if (!CODE_SHAPE.test(code)) {
      code = newCode();
      try { localStorage.setItem(CODE, code); } catch (e) { /* this page still has it */ }
    }
    return code;
  }
  function forget() {
    keep(null);
    code = '';
    try { localStorage.removeItem(CODE); } catch (e) { /* storage is off */ }
  }

  function getCount(wait) {
    return ask({}, wait || 10000).then(function (answer) { return viewOf(answer.status === 200 ? answer.body : null); });
  }

  /** The home page: the count in the panel and the card, and in the chip at the top while places are left. */
  function startHome(lines, chip) {
    getCount().then(function (v) {
      for (var i = 0; i < lines.length; i++) { lines[i].textContent = countWords(v); lines[i].hidden = false; }
      if (!chip) return;
      var left = chip.querySelector('[data-ask-chip-count]');
      if (v.view === 'open') { left.textContent = v.left + (v.left === 1 ? ' place left' : ' places left'); left.hidden = false; }
      if (v.view === 'full') chip.hidden = true;
    });
  }

  /** The home page's film: a large play button over its picture until it plays. */
  function startFilm(film, play) {
    play.hidden = false;
    film.controls = false; // until it plays: only the picture and the button
    play.addEventListener('click', function () { film.controls = true; film.play(); film.focus(); });
    film.addEventListener('play', function () { play.hidden = true; });
  }

  /** /ask: the count, the buttons and what comes after. */
  function startPage(root) {
    var count = root.querySelector('[data-ask-count]');
    var error = root.querySelector('[data-ask-error]');
    var email = root.querySelector('[data-ask-email]');
    var takeButtons = root.querySelectorAll('[data-ask-take]');
    var parts = root.querySelectorAll('[data-ask-view]');
    var busy = false;
    kept = readKept();

    function show(v) {
      count.textContent = countWords(v);
      count.hidden = false;
      root.setAttribute('data-now', v.view);
      for (var i = 0; i < parts.length; i++) {
        parts[i].hidden = parts[i].getAttribute('data-ask-view').split(' ').indexOf(v.view) < 0;
      }
    }
    function showTaken(justNow) {
      show({ view: 'taken', number: kept.number, of: kept.of });
      root.querySelector('[data-ask-new]').hidden = !justNow;
      root.querySelector('[data-ask-back]').hidden = justNow;
      var steps = root.querySelectorAll('[data-ask-steps]');
      for (var i = 0; i < steps.length; i++) steps[i].hidden = steps[i].getAttribute('data-ask-steps') !== kept.platform;
    }
    function say(words) { error.textContent = words || ''; error.hidden = !words; }

    function load() {
      say('');
      if (kept) { showTaken(false); return; }
      count.textContent = 'Checking how many places are left…';
      count.hidden = false;
      getCount().then(function (v) { if (!kept) show(v); });
    }

    function take(button) {
      if (busy) return;
      var platform = button.getAttribute('data-ask-take');
      var sent = { platform: platform };
      var had = kept || (kept = readKept()); // another tab may have taken one since
      say('');
      email.removeAttribute('aria-invalid');
      var mine = had ? had.place : myCode();
      if (mine) sent.place = mine;
      if (!had && email.value.trim()) {
        if (!email.checkValidity()) {
          email.setAttribute('aria-invalid', 'true');
          say('That email address doesn’t look right. Fix it, or leave it empty.');
          email.focus();
          return;
        }
        sent.email = email.value.trim();
      }
      setBusy(button, true);
      ask({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sent) }, 20000).then(function (answer) {
        var body = answer.body || {};
        var place = answer.status === 200 ? placeOf(body, platform) : null;
        setBusy(button, false);
        if (place && goodUrl(body.url)) {
          keep(place);
          email.value = '';
          showTaken(true);
          if (body.email_saved === false) say('Your place is safe, but your email couldn’t be saved. To hear from Charles, use the Help button in the app.');
          count.focus();
          location.assign(body.url);
          return;
        }
        var reason = body.error || {};
        if (answer.status === 409 && !had) {
          show(viewOf({ state: reason.type, of: body.of, left: body.left }));
          count.focus();
          return;
        }
        // The server doesn't know this browser's place: let go of it, so another can be taken
        if (answer.status === 400 && had) { forget(); load(); }
        say(typeof reason.message === 'string' && reason.message ? reason.message
          : 'That didn’t go through. Please try again in a few minutes.');
      });
    }
    function setBusy(button, on) {
      busy = on;
      for (var i = 0; i < takeButtons.length; i++) {
        if (on) takeButtons[i].setAttribute('aria-disabled', 'true');
        else takeButtons[i].removeAttribute('aria-disabled');
      }
      var label = button.querySelector('[data-ask-label]');
      if (on) { label.setAttribute('data-was', label.textContent); label.textContent = 'One moment…'; }
      else label.textContent = label.getAttribute('data-was');
    }

    root.addEventListener('click', function (event) {
      var button = event.target.closest('[data-ask-take]');
      if (button) take(button);
      else if (event.target.closest('[data-ask-retry]')) load();
    });
    // Coming back with the Back button shows the page as it was: ask for the count again
    window.addEventListener('pageshow', function (event) { if (event.persisted) load(); });
    // This computer's button first, and filled in
    var mine = /win/i.test(navigator.platform || navigator.userAgent) ? 'windows' : 'mac';
    for (var i = 0; i < takeButtons.length; i++) {
      var own = takeButtons[i].getAttribute('data-ask-take') === mine;
      takeButtons[i].classList.toggle('dl-row--primary', own);
      if (own) takeButtons[i].parentNode.insertBefore(takeButtons[i], takeButtons[i].parentNode.querySelector('[data-ask-take]'));
    }
    load();
  }

  /**
   * /download/mac and /download/windows: while places are left, a choice between the beta and the regular app.
   * When none are, or the count doesn't come at once, the regular download starts by itself, as it always did
   * (the page's own script sees to that if this one never runs).
   */
  function startChoice(root) {
    var platform = root.getAttribute('data-dl-choice');
    var parts = document.querySelectorAll('[data-dl-view]');
    var beta = root.querySelector('[data-dl-beta]');
    var label = beta.querySelector('[data-ask-label]');
    var error = root.querySelector('[data-ask-error]');
    var began = Date.now();
    var busy = false;
    kept = readKept();

    function show(view) {
      for (var i = 0; i < parts.length; i++) {
        parts[i].hidden = parts[i].getAttribute('data-dl-view').split(' ').indexOf(view) < 0;
      }
      document.documentElement.classList.remove('dl-wait');
    }
    function say(words) { error.textContent = words || ''; error.hidden = !words; }
    /** Counts which was picked, as a visit to a page of its own in the site's page counts. */
    function picked(which) {
      try { if (window.va) window.va('pageview', { path: '/download/' + platform + '/' + which, route: '/download/' + platform + '/' + which }); } catch (e) { /* only a count */ }
    }
    function word(v) {
      var left = root.querySelector('[data-dl-left]');
      left.textContent = kept ? 'You have place ' + kept.number + ' of ' + kept.of : v.left + (v.left === 1 ? ' place left' : ' places left');
    }

    getCount(2500).then(function (v) {
      if (kept || v.view === 'open') { word(v); show('choose'); return; }
      show('regular');
      // A moment first, so the visit is counted
      setTimeout(function () { location.assign('/download/' + platform + '/file'); }, Math.max(0, 1000 - (Date.now() - began)));
    });

    root.querySelector('[data-dl-regular]').addEventListener('click', function () {
      // The link downloads; the page says what to do with it
      picked('regular');
      setTimeout(function () { show('regular'); window.scrollTo(0, 0); }, 50);
    });
    beta.addEventListener('click', function () {
      if (busy) return;
      var had = kept || (kept = readKept());
      var sent = { platform: platform };
      var mine = had ? had.place : myCode();
      if (mine) sent.place = mine;
      busy = true;
      say('');
      beta.setAttribute('aria-disabled', 'true');
      var was = label.textContent;
      label.textContent = 'One moment…';
      ask({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sent) }, 20000).then(function (answer) {
        var body = answer.body || {};
        var place = answer.status === 200 ? placeOf(body, platform) : null;
        busy = false;
        beta.removeAttribute('aria-disabled');
        label.textContent = was;
        if (place && goodUrl(body.url)) {
          keep(place);
          document.querySelector('[data-dl-place]').textContent = 'You have place ' + place.number + ' of ' + place.of;
          document.querySelector('[data-dl-again]').href = body.url;
          picked('beta');
          show('beta');
          window.scrollTo(0, 0);
          location.assign(body.url);
          return;
        }
        if (answer.status === 409 && !had) {
          root.querySelector('[data-dl-offer]').hidden = true;
          say('The last beta place has just been taken. The regular version is right here.');
          return;
        }
        if (answer.status === 400 && had) forget();
        var reason = body.error || {};
        say(typeof reason.message === 'string' && reason.message ? reason.message : 'That didn’t go through. Please try again, or get the regular version.');
      });
    });
  }

  function start() {
    var root = document.querySelector('[data-ask-places]');
    var lines = document.querySelectorAll('[data-ask-card-count]');
    var film = document.querySelector('[data-ask-film]');
    var choice = document.querySelector('[data-dl-choice]');
    if (root) startPage(root);
    if (choice) startChoice(choice);
    if (lines.length) startHome(lines, document.querySelector('[data-ask-chip]'));
    if (film) startFilm(film, document.querySelector('[data-ask-play]'));
  }

  if (typeof module !== 'undefined') module.exports = { newCode: newCode, viewOf: viewOf, countWords: countWords, placeOf: placeOf, goodUrl: goodUrl };
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
  }
})();
