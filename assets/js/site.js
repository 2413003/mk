/* One MK service site: prices, upcoming sessions and the sign-up form.
   The words live in the page; dates, prices and where sign-ups go live in that site's config.js. */
(function (M) {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function each(sel, fn) { Array.prototype.forEach.call(document.querySelectorAll(sel), fn); }

  // ---------- prices: shown only once set in config.js ----------
  each('[data-price]', function (p) { var v = M.prices[p.dataset.price]; if (v) { p.textContent = v; p.hidden = false; } });

  // ---------- upcoming sessions: shown only once set in config.js ----------
  var picked = null, live = M.live();
  function when(o) { return M.longDate(o.date) + ', ' + M.timeRange(o.session) + ', ' + o.session.place; }
  if (live && $('session-list')) {
    var list = $('session-list'), month = -1, next = null;
    $('sessions').hidden = false;
    M.upcoming(8).forEach(function (o) {
      if (!next && !o.cancelled) next = o;
      if (o.date.getMonth() !== month) { month = o.date.getMonth(); list.appendChild(el('li', 'month', M.MONTHS[month])); }
      var li = el('li', 'row' + (o.cancelled ? ' is-off' : '')), d = el('span', 'row-date'), main = el('span', 'row-main');
      d.appendChild(el('span', '', M.DAYS[o.date.getDay()].slice(0, 3))); d.appendChild(el('strong', '', o.date.getDate()));
      main.appendChild(el('strong', '', o.session.place));
      main.appendChild(el('span', '', o.cancelled ? 'Cancelled: ' + o.cancelled : o.session.title + ', ' + M.timeRange(o.session)));
      if (o.session.address && !o.cancelled) main.appendChild(el('span', '', o.session.address));
      li.appendChild(d); li.appendChild(main);
      if (!o.cancelled) {
        var a = el('a', 'btn small', o.session.book ? 'Book' : 'Join'); a.setAttribute('aria-label', a.textContent + ' ' + when(o));
        a.href = o.session.book || '#join';
        if (!o.session.book) a.addEventListener('click', function () { picked = when(o); $('picked').textContent = picked; $('picked').hidden = false; });
        li.appendChild(a);
      }
      list.appendChild(li);
    });
    each('[data-cta]', function (a) { a.textContent = 'See upcoming sessions'; });
    each('[data-before-live]', function (n) { n.hidden = true; });
    each('[data-when-live]', function (n) { n.hidden = false; });
    if (next) {
      each('[data-next-when]', function (n) { n.textContent = M.longDate(next.date) + ', ' + M.timeRange(next.session); });
      each('[data-next-where]', function (n) { n.textContent = next.session.place; });
    }
    if ($('join-h')) $('join-h').textContent = 'Join a session';
    if ($('join-p')) $('join-p').textContent = 'Tell us a little about yourself and we’ll save you a place.';
  }

  // ---------- sign-up ----------
  var form = $('join');
  if (!form) return;
  var out = $('join-after'), send = $('join-send'), direct = !!M.signupUrl, emailBox = $('join-email');
  var emailIn = emailBox ? emailBox.querySelector('input') : null;
  if (emailBox) emailBox.hidden = !direct;
  send.textContent = direct ? 'Put my name down' : 'Write my email';
  if ($('join-how')) $('join-how').hidden = direct;

  // Every field or fieldset marked data-label becomes one line of the message, in page order.
  function rows() {
    var list = picked ? ['Session: ' + picked] : [];
    Array.prototype.forEach.call(form.querySelectorAll('[data-label]'), function (n) {
      if (n.closest('[hidden]')) return;
      var v;
      if (n.tagName === 'FIELDSET') v = Array.prototype.filter.call(n.querySelectorAll('input'), function (i) { return i.checked; }).map(function (i) { return i.value; }).join(', ');
      else if (n.type === 'checkbox') v = n.checked ? 'Yes' : '';
      else v = n.value.trim();
      if (v) list.push(n.dataset.label + ': ' + v);
    });
    return list;
  }
  function message() {
    var ask = live ? (M.askLive || 'I’d like to join a session.') : (M.ask || 'I’d like to join the first session.');
    return 'Hi ' + M.name + ',\n\n' + ask + '\n\n' + rows().join('\n') + '\n\nThanks';
  }
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var err = $('join-err'), first = form.querySelector('[data-required]'), need = null;
    if (first && !first.value.trim()) need = [first.dataset.required, first];
    else if (direct && emailIn && !/^\S+@\S+\.\S+$/.test(emailIn.value.trim())) need = ['Add an email address so we can reply.', emailIn];
    err.hidden = !need;
    if (need) { err.textContent = need[0]; need[1].focus(); return; }
    var text = message(), who = first ? first.value.trim() : '';
    if (direct) {
      send.disabled = true; send.textContent = 'Sending…';
      fetch(M.signupUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ service: M.name, email: emailIn ? emailIn.value.trim() : '', message: text }) })
        .then(function (r) { if (!r.ok) throw new Error(r.status); form.reset(); send.textContent = 'You’re on the list'; })
        .catch(function () { send.disabled = false; send.textContent = 'Put my name down'; fallback(text, 'That didn’t send. Copy your message and email it to '); });
      return;
    }
    fallback(text, 'Email app not opening? Copy your message and send it to ');
    location.href = 'mailto:' + M.address() + '?subject=' + encodeURIComponent(M.name + (who ? ': ' + who : '')) + '&body=' + encodeURIComponent(text);
  });
  function fallback(text, lead) {
    out.hidden = false; $('join-lead').textContent = lead + M.address();
    var copy = $('join-copy');
    copy.textContent = 'Copy message';
    copy.onclick = function () {
      var done = function () { copy.textContent = 'Copied'; };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, manual); else manual();
      function manual() { var t = document.createElement('textarea'); t.value = text; t.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(t); t.select(); try { if (document.execCommand('copy')) done(); } catch (x) { /* leave the button as it was */ } t.remove(); }
    };
  }
})(window.MK);
