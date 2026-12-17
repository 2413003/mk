/* One MK page: prices, upcoming sessions and its forms. Used by every service site and by the MK Beta page.
   The words live in the page; dates, prices and where sign-ups go live in that page's config.js. */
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

  // ---------- forms: sign-up, and on the MK Beta page joining and feedback ----------
  // Every <form class="join"> works the same way. Each field or fieldset marked data-label becomes one line of a message.
  // The message is posted to signupUrl if config.js sets one; otherwise it opens the visitor's email app, ready to send.
  // A form can set its own words: data-ask (the opening line), data-subject, data-send and data-done (the button when it
  // posts directly), data-empty (said when nothing is filled in), data-kind (posted along; "signup" unless set),
  // data-email="optional" (an email address is asked for but not needed) and data-question (below).
  //
  // One question after a sign-up. Once a sign-up or a join has posted, the form asks what nearly stopped the person.
  // One tap posts the answer to signupUrl as kind "question", with no name and no email. It needs somewhere to post, so
  // it never shows while signupUrl is blank, and it does not follow the feedback form. A form can set its own answers
  // with data-question="First|Second|Third", or ask nothing with data-question="off".
  //
  // When a post fails. The form says so, which a screen reader reads out, and offers the visitor's email app with the
  // same message ready to send, as well as the copy button. A post that has had no answer after WAIT counts as failed,
  // so nobody is left looking at "Sending…".
  var QUESTION = 'What nearly stopped you?', shown = 0, WAIT = 20000;
  function post(kind, email, text) {
    var stop = window.AbortController ? new AbortController() : null, timer = stop ? setTimeout(function () { stop.abort(); }, WAIT) : 0;
    return fetch(M.signupUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ service: M.name, kind: kind, email: email, message: text }), signal: stop ? stop.signal : undefined })
      .then(function (r) { clearTimeout(timer); if (!r.ok) throw new Error(r.status); }, function (x) { clearTimeout(timer); throw x; });
  }
  function answers(form, kind) {
    var own = form.dataset.question;
    if (own === 'off') return [];
    if (own) return own.split('|').map(function (s) { return s.trim(); }).filter(Boolean);
    if (kind === 'feedback') return [];
    if (kind === 'join') return ['Nothing', 'Not sure what I’d get', 'Nothing I want to try yet', 'Giving my email', 'Something else'];
    return live ? ['Nothing', 'The day or time', 'The place', 'The price', 'Not sure it’s for me', 'Something else']
      : ['Nothing', 'No date or price yet', 'Not sure it’s for me', 'Giving my email', 'Something else'];
  }

  each('form.join', function (form) {
    var q = function (sel) { return form.querySelector(sel); };
    var out = q('.after'), send = q('button:not([type="button"])'), err = q('.err'), how = q('.note'), direct = !!M.signupUrl;
    var emailIn = q('input[type="email"]'), emailBox = emailIn ? emailIn.closest('.field') : null;
    var main = form.id === 'join', sendWords = form.dataset.send || 'Put my name down';
    var kind = form.dataset.kind || 'signup', choices = direct ? answers(form, kind) : [], quick = null;
    if (emailBox) emailBox.hidden = !direct;
    send.textContent = direct ? sendWords : 'Write my email';
    if (how) how.hidden = direct;
    // The question's place, under the button: empty until the sign-up has posted, and read out by a screen reader when it fills.
    if (choices.length) { quick = el('div'); quick.setAttribute('aria-live', 'polite'); send.parentNode.appendChild(quick); }

    function rows() {
      var list = main && picked ? ['Session: ' + picked] : [];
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
      var ask = form.dataset.ask || (live ? (M.askLive || 'I’d like to join a session.') : (M.ask || 'I’d like to join the first session.'));
      return 'Hi ' + M.name + ',\n\n' + ask + '\n\n' + rows().join('\n') + '\n\nThanks';
    }
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var first = q('[data-required]'), email = emailIn ? emailIn.value.trim() : '', need = null;
      if (first && !first.value.trim()) need = [first.dataset.required, first];
      else if (!rows().length) need = [form.dataset.empty || 'Fill in an answer first.', q('input, textarea')];
      else if (direct && emailIn && (email || form.dataset.email !== 'optional') && !/^\S+@\S+\.\S+$/.test(email)) need = ['Add an email address so we can reply.', emailIn];
      err.hidden = !need;
      if (need) { err.textContent = need[0]; need[1].focus(); return; }
      var text = message(), who = first ? first.value.trim() : '';
      // The email link is put together only where it is used: half an emoji in an answer cannot go into a link, and that must not stop a post.
      var mailto = function () { return 'mailto:' + M.address() + '?subject=' + encodeURIComponent((form.dataset.subject || M.name) + (who ? ': ' + who : '')) + '&body=' + encodeURIComponent(text); };
      if (direct) {
        send.disabled = true; send.textContent = 'Sending…'; out.hidden = true;
        post(kind, email, text).then(function () { form.reset(); send.textContent = form.dataset.done || 'You’re on the list'; question(); },
          function () {
            var mail = ''; try { mail = mailto(); } catch (x) { /* no link then: the copy button still carries the message */ }
            send.disabled = false; send.textContent = sendWords;
            fallback(text, mail ? 'That didn’t send. Send it from your email app instead, or copy your message and email it to ' : 'That didn’t send. Copy your message and email it to ', mail, true);
          });
        return;
      }
      fallback(text, 'Email app not opening? Copy your message and send it to ');
      location.href = mailto();
    });
    // After a failed post the block holds the answers as they were sent. Change an answer and it goes, until the next try.
    if (direct) ['input', 'change'].forEach(function (on) { form.addEventListener(on, function () { out.hidden = true; }); });
    // What to do when the message may not have gone. After a failed post it is read out, and mail is a link that opens the email app.
    function fallback(text, lead, mail, failed) {
      var copy = out.querySelector('button'), say = out.querySelector('p'), open = out.querySelector('a');
      if (failed) say.setAttribute('role', 'alert');
      if (mail && !open) {
        var row = el('div', 'btns');
        open = el('a', 'btn quiet small', 'Open my email app');
        out.appendChild(row); row.appendChild(open); row.appendChild(copy);
      }
      if (open) { open.hidden = !mail; if (mail) open.href = mail; }
      out.hidden = false; say.textContent = lead + M.address();
      copy.textContent = 'Copy message';
      copy.onclick = function () {
        var done = function () { copy.textContent = 'Copied'; };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, manual); else manual();
        function manual() { var t = document.createElement('textarea'); t.value = text; t.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(t); t.select(); try { if (document.execCommand('copy')) done(); } catch (x) { /* leave the button as it was */ } t.remove(); }
      };
    }
    function question() {
      if (!quick || quick.firstChild) return;
      var box = el('div', 'quick'), ask = el('p', '', 'One quick question: ' + QUESTION.charAt(0).toLowerCase() + QUESTION.slice(1)), opts = el('div', 'chips');
      var said = el('p', '', 'Optional. One tap sends your answer, without your name or email.');
      ask.id = 'quick-' + (++shown); opts.setAttribute('role', 'group'); opts.setAttribute('aria-labelledby', ask.id);
      choices.forEach(function (words) {
        var b = el('button', '', words);
        b.type = 'button';
        b.addEventListener('click', function () {
          var set = function (off) { Array.prototype.forEach.call(opts.querySelectorAll('button'), function (x) { x.disabled = off; }); };
          set(true); b.setAttribute('aria-pressed', 'true');
          post('question', '', QUESTION + ' ' + words).then(function () { said.textContent = 'Thanks for telling us.'; },
            function () { set(false); b.removeAttribute('aria-pressed'); said.textContent = 'That didn’t send. Tap an answer to try again.'; });
        });
        opts.appendChild(b);
      });
      box.appendChild(ask); box.appendChild(opts); box.appendChild(said); quick.appendChild(box);
    }
  });
})(window.MK);
