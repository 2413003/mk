/* MK Beta page only: the feedback form asks which service the feedback is about.
   The choices are read from the page's own "In beta now" list, so a service added to that list appears here by itself.
   A Feedback link on a service's page arrives as ?about=<its folder name> and that service is picked. */
(function () {
  'use strict';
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
  Array.prototype.forEach.call(document.querySelectorAll('#services .svc'), function (a) {
    var name = a.querySelector('strong').cloneNode(true), status = name.querySelector('em');
    if (status) status.remove();
    chip(name.textContent.trim(), !!want && a.getAttribute('href').replace(/\/$/, '').split('/').pop() === want);
  });
  chip('MK Beta itself', false);
})();
