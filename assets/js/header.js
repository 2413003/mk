/* MK site header, same behaviour as mkchess.co.uk: open and close the menu, and on phones
   slide away while scrolling down, back on any scroll up. Also fills in the contact and feedback links. */
(function (M) {
  'use strict';
  var host = document.querySelector('.mkh-host');
  if (!host) return;
  var btn = host.querySelector('[data-mkh-toggle]'), panel = document.getElementById('mkh-menu');
  var phone = window.matchMedia('(max-width: 759px)'), sheet = window.matchMedia('(max-width: 899px)'), reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  var open = false, timer = null;

  if (btn && panel) {
    var label = btn.querySelector('.mkh-label'), scrim = host.querySelector('.mkh-scrim');
    var lock = function () { document.documentElement.classList.toggle('mkh-lock', open && sheet.matches); };
    var setOpen = function (v, returnFocus) {
      if (v === open) return;
      open = v;
      btn.setAttribute('aria-expanded', v ? 'true' : 'false');
      if (label) label.textContent = v ? 'Close' : 'Menu';
      host.classList.toggle('mkh-open', v);
      lock();
      clearTimeout(timer);
      if (v) {
        host.classList.remove('mkh-up');
        panel.hidden = false; panel.scrollTop = 0;
        requestAnimationFrame(function () { requestAnimationFrame(function () { if (open) panel.classList.add('is-open'); }); });
      } else {
        panel.classList.remove('is-open');
        timer = setTimeout(function () { if (!open) panel.hidden = true; }, reduce.matches ? 0 : 200);
        if (returnFocus) btn.focus();
      }
    };
    btn.addEventListener('click', function () { setOpen(!open, false); });
    if (scrim) scrim.addEventListener('click', function () { setOpen(false, false); });
    panel.addEventListener('click', function (e) { if (e.target.closest('a')) setOpen(false, false); });
    document.addEventListener('click', function (e) { if (open && !host.contains(e.target)) setOpen(false, false); });
    document.addEventListener('keydown', function (e) {
      if (!open) return;
      if (e.key === 'Escape') { e.preventDefault(); setOpen(false, true); return; }
      if (e.key === 'Tab' && !e.shiftKey) {            // keep keyboard focus inside the open menu
        var links = panel.querySelectorAll('a');
        if (document.activeElement === links[links.length - 1]) { e.preventDefault(); btn.focus(); }
      }
    });
    if (sheet.addEventListener) sheet.addEventListener('change', lock);
  }

  var lastY = window.scrollY || 0, ticking = false;
  function onScroll() {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(function () {
      ticking = false;
      var y = Math.max(0, window.scrollY || 0);
      host.classList.toggle('mkh-scrolled', y > 2);
      if (!open) {
        if (phone.matches && y > 160 && y > lastY + 4) host.classList.add('mkh-up');
        else if (!phone.matches || y <= 160 || y < lastY - 4) host.classList.remove('mkh-up');
      }
      lastY = y;
    });
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  host.addEventListener('focusin', function () { host.classList.remove('mkh-up'); });
  onScroll();

  // Once sessions are set in config.js, every "Sessions" link goes to the list instead of the sign-up form.
  if (M.live()) document.querySelectorAll('a[data-sessions]').forEach(function (a) { a.setAttribute('href', '#sessions'); });
  // The contact address is only put together in the browser.
  if (M.mail) document.querySelectorAll('a[data-contact]').forEach(function (a) { a.setAttribute('href', 'mailto:' + M.address() + '?subject=' + encodeURIComponent(M.name)); });
  // A Feedback link on a service's page tells the MK Beta page which service it came from: the name of the service's folder.
  var folder = location.pathname.replace(/\/(index\.html)?$/, '').split('/').pop();
  document.querySelectorAll('a[data-feedback]').forEach(function (a) { a.setAttribute('href', a.getAttribute('href').replace('#', '?about=' + encodeURIComponent(folder) + '#')); });
})(window.MK);
