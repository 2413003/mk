/* MK shared helpers: dates, sessions and the contact address.
   A service site loads its own config.js first, which sets window.MK (name, sessions, cancelled, prices, signupUrl, mail). */
(function (M) {
  'use strict';
  M.name = M.name || 'MK';
  M.sessions = M.sessions || {};
  M.cancelled = M.cancelled || {};
  M.prices = M.prices || {};

  // ---------- dates ----------
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function key(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function midnight(d) { d = d || new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  M.DAYS = DAYS; M.MONTHS = MONTHS;
  M.longDate = function (d) { return DAYS[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()]; };

  // ---------- sessions (set in config.js) ----------
  var CLOSED = { '12-24': 'Christmas Eve', '12-25': 'Christmas Day', '12-26': 'Boxing Day', '12-31': "New Year's Eve", '01-01': "New Year's Day" };
  function occurs(rule, d) {
    var k = key(d), wd = d.getDay();
    if (rule.from && k < rule.from || rule.to && k > rule.to) return false;
    if (rule.type === 'dates') return rule.dates.indexOf(k) >= 0;
    if (wd !== rule.weekday) return false;
    if (rule.type === 'weekly') return true;
    if (rule.type === 'nthWeekday') return Math.ceil(d.getDate() / 7) === rule.n;
    if (rule.type === 'lastWeekday') return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7).getMonth() !== d.getMonth();
    return false;
  }
  function clock(t) { var p = t.split(':'), h = +p[0]; return (h % 12 || 12) + ':' + p[1] + (h < 12 ? 'am' : 'pm'); }
  M.timeRange = function (s) { var a = clock(s.start), b = clock(s.end); return (a.slice(-2) === b.slice(-2) ? a.slice(0, -2) : a) + '–' + b; };
  M.live = function () { return Object.keys(M.sessions).length > 0; };
  M.upcoming = function (count, now) {
    now = now || new Date();
    var out = [], d = midnight(now), time = pad(now.getHours()) + ':' + pad(now.getMinutes());
    for (var i = 0; i < 370 && out.length < count; i++, d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
      Object.keys(M.sessions).map(function (id) { return { id: id, s: M.sessions[id] }; })
        .filter(function (o) { return occurs(o.s.rule, d) && !(i === 0 && o.s.end <= time); })
        .sort(function (a, b) { return a.s.start.localeCompare(b.s.start); })
        .forEach(function (o) { out.push({ id: o.id, session: o.s, date: d, cancelled: M.cancelled[key(d) + '|' + o.id] || CLOSED[key(d).slice(5)] || '' }); });
    }
    return out.slice(0, count);
  };

  // ---------- contact: the address is only put together in the browser, so spam bots can't read it ----------
  M.address = function () {
    var h = M.mail || '', k = parseInt(h.substr(0, 2), 16), s = '';
    for (var i = 2; i < h.length; i += 2) s += String.fromCharCode(parseInt(h.substr(i, 2), 16) ^ k);
    return s;
  };
})(window.MK = window.MK || {});
