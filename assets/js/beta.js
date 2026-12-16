/* MK Beta page only. Both jobs read the page's own lists, so a service added there appears here by itself. */
(function () {
  'use strict';
  var all = function (sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); };

  // ---------- the nine dots under the headline ----------
  // Each service on the page lights one dot in its own colour (the --c on its tile or row), new services first.
  // The colours switch on one after another, once the dots have arrived.
  var dots = all('.dots i');
  all('#services .svc, #more .app').slice(0, dots.length).forEach(function (a, i) {
    var colour = a.style.getPropertyValue('--c');
    if (!colour) return;
    dots[i].style.setProperty('--c', colour);
    dots[i].style.setProperty('--t', (1 + i * 0.13).toFixed(2) + 's');
    dots[i].classList.add('on');
  });

  // ---------- the feedback form asks which service the feedback is about ----------
  // The choices are the services in the "In beta now" list. A Feedback link on a service's page arrives as
  // ?about=<its folder name>, and that service is picked.
  var box = document.getElementById('about');
  if (!box) return;
  var want = (/[?&]about=([\w-]+)/.exec(location.search) || [])[1] || '';
  function chip(name, on) {
    var label = document.createElement('label'), input = document.createElement('input'), span = document.createElement('span');
    label.className = 'chip';
    input.type = 'radio'; input.name = 'about'; input.value = name; input.checked = on;
    span.textContent = name;
    label.appendChild(input); label.appendChild(span);
    box.appendChild(label);
  }
  all('#services .svc').forEach(function (a) {
    var name = a.querySelector('strong').cloneNode(true), status = name.querySelector('em');
    if (status) status.remove();
    chip(name.textContent.trim(), !!want && a.getAttribute('href').replace(/\/$/, '').split('/').pop() === want);
  });
  chip('MK Beta itself', false);
})();
