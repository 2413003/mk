// Joining, signing in, the account page, the cashier and the safer-gambling tools.

import { html, useState, useEffect, useRef } from '../../vendor/htm-preact.js';
import { fmt, parseAmount, fmtDuration } from '../../shared/money.js';
import { state, set, call, applyMe, refresh, toast, go, now, useStore, useTick, setBalance } from '../state.js';
import { Field, AmountField, Dialog, Seg, dateOf, off } from '../ui.js';

const until = (ms) => new Date(ms).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function useForm(initial) {
  const [values, setValues] = useState(initial);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const bind = (key) => ({ value: values[key], onInput: (e) => setValues({ ...values, [key]: e.target.value }) });
  const submit = (fn) => async (e) => {
    e?.preventDefault();
    if (busy) return;
    setBusy(true); setError(null);
    try { await fn(values); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  return { values, setValues, bind, submit, error, busy };
}

// ---- Join and sign in ----
export function Join() {
  const s = useStore();
  const profile = s.config.profile;
  const f = useForm({ email: '', password: '', displayName: '', dob: '', acceptTerms: false });
  const join = f.submit(async (v) => {
    applyMe(await call('auth.register', { ...v, country: profile.countries[0] }));
    state.stream?.reopen();
    go('account');
  });
  return html`<form class="formpage" onSubmit=${join}>
    <div class="head"><h1>Open an account</h1><p>For people aged ${profile.minAge} or over in ${profile.name}. You will confirm your identity before you can deposit or play.</p></div>
    <${Field} id="join-email" label="Email"><input id="join-email" class="input" type="email" autocomplete="email" required ...${f.bind('email')} /><//>
    <${Field} id="join-name" label="Name shown on your account"><input id="join-name" class="input" autocomplete="nickname" required minlength="2" maxlength="40" ...${f.bind('displayName')} /><//>
    <${Field} id="join-dob" label="Date of birth"><input id="join-dob" class="input" type="date" autocomplete="bday" required ...${f.bind('dob')} /><//>
    <${Field} id="join-secret" label="Password" hint="At least 10 characters"><input id="join-secret" class="input" type="password" autocomplete="new-password" required minlength="10" ...${f.bind('password')} /><//>
    <label class="check"><input type="checkbox" id="join-terms" checked=${f.values.acceptTerms} onChange=${(e) => f.setValues({ ...f.values, acceptTerms: e.target.checked })} />
      <span>I am ${profile.minAge} or over and accept the <a href="#rules">house rules</a>.</span></label>
    ${f.error ? html`<p class="warn small" role="alert">${f.error}</p>` : null}
    <button class="btn" type="submit" disabled=${f.busy}>Open account</button>
    <p class="small muted">Already have one? <a href="#signin">Sign in</a></p>
  </form>`;
}

export function SignIn() {
  const f = useForm({ email: '', password: '' });
  const signIn = f.submit(async (v) => {
    applyMe(await call('auth.signin', v));
    state.stream?.reopen();
    go('home');
  });
  return html`<form class="formpage" onSubmit=${signIn}>
    <div class="head"><h1>Sign in</h1></div>
    <${Field} id="in-email" label="Email"><input id="in-email" class="input" type="email" autocomplete="email" required ...${f.bind('email')} /><//>
    <${Field} id="in-secret" label="Password"><input id="in-secret" class="input" type="password" autocomplete="current-password" required ...${f.bind('password')} /><//>
    ${f.error ? html`<p class="warn small" role="alert">${f.error}</p>` : null}
    <button class="btn" type="submit" disabled=${f.busy}>Sign in</button>
    <p class="small muted">New here? <a href="#join">Open an account</a></p>
  </form>`;
}

export async function signOut() {
  try { await call('auth.signout'); } catch { /* signing out locally is enough */ }
  set({ user: null, session: null, crash: state.crash ? { ...state.crash, myBet: null } : null });
  state.stream?.reopen();
  go('home');
}

// ---- Account ----
function Verify() {
  const s = useStore();
  const f = useForm({ fullName: '', address: '', postcode: '' });
  const send = f.submit(async (v) => { applyMe(await call('identity.verify', v)); toast('Identity confirmed.'); });
  return html`<form class="section" onSubmit=${send}>
    <h2>Confirm your identity</h2>
    ${s.config.demo ? html`<p class="note"><b>Demo check.</b> This build does not run a real identity check; it only asks for the details a real one would need. Do not enter real personal details here.</p>` : null}
    <div class="two">
      <${Field} id="kyc-name" label="Full name"><input id="kyc-name" class="input" autocomplete="off" required ...${f.bind('fullName')} /><//>
      <${Field} id="kyc-post" label="Postcode"><input id="kyc-post" class="input" autocomplete="off" required ...${f.bind('postcode')} /><//>
    </div>
    <${Field} id="kyc-addr" label="Address"><input id="kyc-addr" class="input" autocomplete="off" required ...${f.bind('address')} /><//>
    ${f.error ? html`<p class="warn small" role="alert">${f.error}</p>` : null}
    <button class="btn" type="submit" disabled=${f.busy} style="justify-self:start">Confirm identity</button>
  </form>`;
}

function Marketing() {
  const s = useStore();
  const { channels, products } = s.config.profile.marketing;
  const [prefs, setPrefs] = useState(s.user.marketing || {});
  const flip = async (channel, product) => {
    const next = { ...prefs, [channel]: { ...(prefs[channel] || {}), [product]: !prefs[channel]?.[product] } };
    setPrefs(next);
    try { const out = await call('limits.marketing', { prefs: next }); setPrefs(out.marketing); } catch (err) { toast(err.message, 'bad'); }
  };
  return html`<section class="section">
    <h2>Offers and news</h2>
    <p class="muted small">Everything is off until you turn it on. Choose what you want to hear about and how.</p>
    <div class="tablewrap"><table>
      <thead><tr><th>Send by</th>${products.map((p) => html`<th key=${p}>${p === 'casino' ? 'Casino' : 'Betting'}</th>`)}</tr></thead>
      <tbody>${channels.map((ch) => html`<tr key=${ch}><td style="text-transform:capitalize">${ch}</td>
        ${products.map((p) => html`<td key=${p}><input type="checkbox" id=${`mk-${ch}-${p}`} aria-label=${`${p} offers by ${ch}`} checked=${!!prefs[ch]?.[p]} onChange=${() => flip(ch, p)} style="width:20px;height:20px;accent-color:var(--ink)" /></td>`)}
      </tr>`)}</tbody>
    </table></div>
  </section>`;
}

export function Account() {
  const s = useStore();
  const { user, config } = s;
  if (!user) return html`<${SignIn} />`;
  const verified = user.kycStatus === 'verified';
  return html`<div class="head"><h1>${user.displayName}</h1><p>${user.email}</p></div>
    <section class="section">
      <dl class="kv" style="max-width:420px">
        <dt>Identity</dt><dd>${verified ? 'Confirmed' : 'Not confirmed yet'}</dd>
        <dt>Balance</dt><dd>${fmt(user.balance)} ${config.currency.unit}</dd>
        <dt>Member since</dt><dd>${dateOf(user.createdAt)}</dd>
      </dl>
      <div class="choices">
        <a class="btn quiet slim" href="#cashier">Cashier</a>
        <a class="btn quiet slim" href="#limits">Limits and breaks</a>
        <a class="btn quiet slim" href="#fairness">Fairness</a>
        <a class="btn quiet slim" href="#rules">House rules</a>
        ${user.role === 'admin' ? html`<a class="btn quiet slim" href="#operator">Operator desk</a>` : null}
      </div>
    </section>
    ${verified ? null : html`<${Verify} />`}
    <${Marketing} />
    ${config.mode === 'preview' ? null : html`<section class="section"><button type="button" class="btn quiet" style="justify-self:start" onClick=${signOut}>Sign out</button></section>`}`;
}

// ---- Cashier ----
function LimitPrompt({ onDone, returnTo }) {
  const [amount, setAmount] = useState('');
  const [period, setPeriod] = useState('week');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn) => {
    setBusy(true); setError(null);
    try { await fn(); await refresh(); onDone(); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  const save = () => {
    const minor = parseAmount(amount);
    if (Number.isNaN(minor) || minor <= 0) { setError('Enter a limit such as 50.00.'); return; }
    run(() => call('limits.set', { kind: 'deposit', period, amount: minor }));
  };
  return html`<${Dialog} title="Set a deposit limit first" describedBy="first-limit-why" returnTo=${returnTo}>
    <p id="first-limit-why">Before your first deposit, choose the most you want to be able to add. You can lower it at any time; raising it takes 24 hours.</p>
    <${Seg} label="Limit period" value=${period} onChange=${setPeriod} options=${[['day', 'Per day'], ['week', 'Per week'], ['month', 'Per month']]} />
    <${AmountField} id="first-limit" label="The most I can add" value=${amount} onInput=${setAmount} error=${error} />
    <div class="actions">
      <button type="button" class="btn" ...${off(busy, save)}>Save this limit</button>
      <button type="button" class="btn quiet" ...${off(busy, () => run(() => call('limits.decline')))}>I do not want a limit</button>
    </div>
  <//>`;
}

export function Cashier() {
  const s = useStore();
  const { user, config } = s;
  const [amount, setAmount] = useState('50.00');
  const [out, setOut] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [prompt, setPrompt] = useState(false);
  const [lines, setLines] = useState(null);
  const addButton = useRef(null); // where the keyboard goes back to when the limit prompt closes
  const load = () => call('cashier.statement').then(setLines).catch(() => setLines([]));
  useEffect(() => { if (user) load(); }, [user?.id, user?.balance]);
  if (!user) return html`<${SignIn} />`;

  const deposit = async () => {
    const minor = parseAmount(amount);
    if (Number.isNaN(minor)) { setError('Enter an amount such as 50.00.'); return; }
    setBusy(true); setError(null);
    try {
      const res = await call('cashier.deposit', { amount: minor });
      setBalance(res.balance);
      toast(`${fmt(minor)} added.`);
    } catch (err) {
      if (err.code === 'SET_LIMIT_FIRST') setPrompt(true);
      else if (err.code === 'VERIFY_FIRST') { toast(err.message, 'bad'); go('account'); }
      else setError(err.message);
    } finally { setBusy(false); }
  };
  const withdraw = async () => {
    const minor = parseAmount(out);
    if (Number.isNaN(minor)) { setError('Enter an amount to take out.'); return; }
    setBusy(true); setError(null);
    try { const res = await call('cashier.withdraw', { amount: minor }); setBalance(res.balance); setOut(''); toast(`${fmt(minor)} taken out.`); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };

  const typeName = { deposit: 'Added', withdrawal: 'Taken out', stake: 'Stake', return: 'Return', refund: 'Refund', adjustment: 'Adjustment' };
  return html`<div class="head"><h1>Cashier</h1><p>Your balance is <b class="num">${fmt(user.balance)}</b> ${config.currency.name}.</p></div>
    ${config.demo ? html`<p class="note"><b>Demo credits only.</b> Credits have no cash value. Adding them costs nothing and taking them out pays nothing. No card or bank details are asked for anywhere in this build.</p>` : null}
    ${prompt ? html`<${LimitPrompt} returnTo=${addButton} onDone=${() => { setPrompt(false); }} />` : null}
    <div class="two">
      <section class="section">
        <h2>Add credits</h2>
        <div class="amounts">${[2500, 5000, 10000, 25000].map((v) => html`<button type="button" key=${v} class="btn quiet slim" onClick=${() => setAmount(fmt(v))}>${v / 100}</button>`)}</div>
        <${AmountField} id="deposit-amount" label="Amount" value=${amount} onInput=${setAmount} hint=${`From ${fmt(config.cashier.minDeposit)} to ${fmt(config.cashier.maxDeposit)}`} />
        <button type="button" class="btn" ref=${addButton} disabled=${busy} onClick=${deposit} style="justify-self:start">Add credits</button>
        <p class="small muted"><a href="#limits">Review your deposit limits</a></p>
      </section>
      <section class="section">
        <h2>Take credits out</h2>
        <${AmountField} id="withdraw-amount" label="Amount" value=${out} onInput=${setOut} hint="A withdrawal cannot be cancelled back into play." />
        <button type="button" class="btn quiet" disabled=${busy || !out} onClick=${withdraw} style="justify-self:start">Take out</button>
      </section>
    </div>
    ${error ? html`<p class="warn small" role="alert">${error}</p>` : null}
    <section class="section">
      <h2>Statement</h2>
      ${!lines ? html`<p class="empty">Loading your statement.</p>` : lines.length ? html`<div class="tablewrap"><table>
        <thead><tr><th>When</th><th>What</th><th class="r">Amount</th><th class="r">Balance</th></tr></thead>
        <tbody>${lines.map((l) => html`<tr key=${l.id}><td>${dateOf(l.at)}</td><td>${typeName[l.type] || l.type}${l.memo ? `, ${l.memo}` : ''}</td><td class=${`r ${l.amount > 0 ? 'gain' : ''}`}>${fmt(l.amount, { sign: true })}</td><td class="r">${fmt(l.balanceAfter)}</td></tr>`)}</tbody>
      </table></div>` : html`<p class="empty">Nothing yet. Every movement on your balance will be listed here.</p>`}
    </section>`;
}

// ---- Limits, reminders, breaks ----
const PERIOD = { day: 'Per day', week: 'Per week', month: 'Per month' };

function LimitRow({ kind, period, row, onChange }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useTick(30000, row.pendingAt != null);
  const run = async (name, body) => {
    setBusy(true); setError(null);
    try { const res = await call(name, { kind, period, ...body }); onChange(res.limits, res.change); setText(''); } catch (err) { setError(err.message); } finally { setBusy(false); }
  };
  const save = () => {
    const minor = parseAmount(text);
    if (Number.isNaN(minor) || minor <= 0) { setError('Enter a limit such as 50.00.'); return; }
    run('limits.set', { amount: minor });
  };
  const ready = row.pendingAt != null && now() >= row.pendingAt;
  const pendingText = row.pendingAmount === -1 ? 'removing this limit' : `raising it to ${fmt(row.pendingAmount ?? 0)}`;
  const id = `limit-${kind}-${period}`;
  return html`<li class="limitrow">
    <div class="top">
      <b>${PERIOD[period]}</b>
      <span class="num">${row.amount == null ? 'No limit' : `${fmt(row.used)} of ${fmt(row.amount)} used`}</span>
    </div>
    ${row.amount != null ? html`<div class="meter" role="img" aria-label=${`${Math.round((row.used / row.amount) * 100)} percent used`}><i style=${`width:${Math.min(100, (row.used / row.amount) * 100)}%`}></i></div>` : null}
    ${row.pendingAt != null ? html`<p class="small">
      You asked for ${pendingText}. ${ready ? 'The waiting period is over.' : `It can take effect after ${until(row.pendingAt)}.`}
      ${' '}${ready ? html`<button type="button" class="linkish" disabled=${busy} onClick=${() => run('limits.confirm')}>Confirm the change</button> or ` : null}
      <button type="button" class="linkish" disabled=${busy} onClick=${() => run('limits.cancel')}>${ready ? 'cancel it' : 'Cancel the request'}</button>
    </p>` : null}
    <div class="edit">
      <div class="withunit"><input id=${id} class="input fig" inputmode="decimal" aria-label=${`New ${kind} limit ${PERIOD[period].toLowerCase()}`} placeholder=${row.amount == null ? 'Set a limit' : 'Change the limit'} value=${text} onInput=${(e) => setText(e.target.value)} /><span class="unit">${state.config.currency.unit}</span></div>
      <button type="button" class="btn slim" disabled=${busy || !text} onClick=${save}>Save</button>
    </div>
    ${row.amount != null && row.pendingAt == null ? html`<button type="button" class="linkish small" style="justify-self:start" disabled=${busy} onClick=${() => run('limits.set', { amount: null })}>Remove this limit</button>` : null}
    ${error ? html`<span class="err small warn" role="alert">${error}</span>` : null}
  </li>`;
}

export function Limits() {
  const s = useStore();
  const { user, config } = s;
  const profile = config.profile;
  const [limits, setLimits] = useState(null);
  const [confirm, setConfirm] = useState(null);
  useEffect(() => { if (user) call('limits.view').then((r) => { setLimits(r.limits); applyMe(r); }).catch(() => {}); }, [user?.id]);
  if (!user) return html`<${SignIn} />`;

  const changed = (next, change) => {
    setLimits(next);
    toast(change?.applies === 'later' ? 'Request saved. It can take effect after 24 hours.' : 'Limit updated.');
  };
  const act = async (name, body, done) => {
    try { const r = await call(name, body); applyMe(r); done?.(r); } catch (err) { toast(err.message, 'bad'); }
  };
  const hoursText = (h) => (h < 48 ? `${h} hours` : h % 168 === 0 ? `${h / 168} ${h === 168 ? 'week' : 'weeks'}` : `${h / 24} days`);
  const monthsText = (m) => (m % 12 === 0 ? `${m / 12} ${m === 12 ? 'year' : 'years'}` : `${m} months`);
  const gapText = (m) => (m < 60 ? `${m} minutes` : m === 60 ? 'hour' : `${m / 60} hours`);
  const block = user.block;
  const support = profile.support;

  return html`<div class="head"><h1>Limits and breaks</h1><p>Tools for keeping play where you want it. Lowering a limit takes effect straight away. Raising or removing one takes 24 hours and then needs you to confirm it.</p></div>
    ${block ? html`<div class="note alert"><b>${block.message}</b>${block.until ? html`<span>Until ${until(block.until)}.</span>` : null}
      ${block.code === 'EXCLUSION_ENDED' ? html`<button type="button" class="btn slim" style="justify-self:start" onClick=${() => act('limits.return', {}, () => toast('Request received. Play can resume after 24 hours.'))}>Ask to return to play</button>` : null}
      <span>You can still <a href="#cashier">take credits out</a>.</span></div>` : null}

    ${['deposit', 'loss'].filter((k) => profile.limits.kinds.includes(k)).map((kind) => html`<section class="section" key=${kind}>
      <h2>${kind === 'deposit' ? 'Deposit limits' : 'Loss limits'}</h2>
      <p class="muted small">${kind === 'deposit' ? 'The most you can add to your balance in each period.' : 'The most you can lose, after returns, in each period. A stake that could take you past it is refused.'}</p>
      ${limits ? html`<ul class="ruled">${profile.limits.periods.map((period) => html`<${LimitRow} key=${period} kind=${kind} period=${period} row=${limits[kind][period]} onChange=${changed} />`)}</ul>` : html`<p class="empty">Loading your limits.</p>`}
    </section>`)}

    <section class="section">
      <h2>Reminders</h2>
      <p class="muted small">A pause that shows how long you have played and where you stand. It stays up until you answer it. Until you do, no new game can start and no new bet is taken.</p>
      <${Seg} label="Reminder interval" value=${user.realityMinutes} onChange=${(minutes) => act('limits.reminder', { minutes }, () => toast(`A reminder will come every ${gapText(minutes)}.`))} options=${profile.realityCheck.optionsMinutes.map((m) => [m, m < 60 ? `${m} min` : `${m / 60} h`])} />
      <p class="muted small">A reminder comes every ${gapText(profile.realityCheck.defaultMinutes)} unless you choose another interval. Your choice is kept for later visits. Each reminder is timed from the start of your session, or from your answer to the one before.</p>
    </section>

    <section class="section">
      <h2>Take a break</h2>
      <p class="muted small">Stops deposits and bets for the time you choose. It cannot be ended early.</p>
      <div class="choices">${profile.timeOut.optionsHours.map((h) => html`<button type="button" key=${h} class="btn quiet slim" onClick=${() => setConfirm({ kind: 'break', hours: h, text: hoursText(h) })}>${hoursText(h)}</button>`)}</div>
    </section>

    <section class="section">
      <h2>Exclude yourself</h2>
      <p class="muted small">Closes play on this account for at least six months. When the period ends, play stays off until you ask to return and wait a further 24 hours.</p>
      <div class="choices">${profile.selfExclusion.optionsMonths.map((m) => html`<button type="button" key=${m} class="btn quiet slim" onClick=${() => setConfirm({ kind: 'exclude', months: m, text: monthsText(m) })}>${monthsText(m)}</button>`)}</div>
    </section>

    <section class="section">
      <h2>Talk to someone</h2>
      <div class="note">
        <span><b>${support.helpline.name}:</b> <span class="num">${support.helpline.phone}</span>. ${support.helpline.hours}. <a href=${support.helpline.url} rel="noopener">gamcare.org.uk</a></span>
        <span><b>${support.register.name}:</b> ${support.register.note} <a href=${support.register.url} rel="noopener">gamstop.co.uk</a></span>
      </div>
    </section>

    ${confirm ? html`<${Dialog} title=${confirm.kind === 'break' ? `Take a break for ${confirm.text}?` : `Exclude yourself for ${confirm.text}?`} describedBy="confirm-what" onClose=${() => setConfirm(null)}>
      <p id="confirm-what">${confirm.kind === 'break'
        ? 'You will not be able to deposit or bet until the break ends. You can still take credits out. This cannot be undone or shortened.'
        : 'You will be signed out now and will not be able to deposit or bet for the whole period. You can sign in to take credits out. This cannot be undone or shortened, and we will not send you offers.'}</p>
      <div class="actions">
        <button type="button" class="btn danger" onClick=${() => {
          const c = confirm; setConfirm(null);
          if (c.kind === 'break') act('limits.break', { hours: c.hours }, () => toast('Your break has started.'));
          else act('limits.exclude', { months: c.months }, async () => { await refresh(); state.stream?.reopen(); toast('You have excluded yourself.'); go('home'); });
        }}>${confirm.kind === 'break' ? 'Start my break' : 'Exclude me'}</button>
        <button type="button" class="btn quiet" onClick=${() => setConfirm(null)}>Go back</button>
      </div>
    <//>` : null}`;
}

// ---- The reminder that interrupts play ----
// It arrives unasked, often while a game button has the keyboard. So it opens with the keyboard on its
// title, not on an answer: a key already on its way presses nothing, and the answer takes a press of
// its own. It has no way to close but its answers, and nothing behind it can be used until then.
// The hold does not rest on this dialog alone. From the moment a reminder is due the server, or the
// preview engine, takes no stake on a new game or bet until it is answered (reminderHold in rules.js).
// So the dialog comes up at that moment, on a timer set for it, and a stake refused for that reason
// brings it up as well (call in state.js). The slow tick is a fallback for a device that was asleep.
export function RealityCheck() {
  const s = useStore();
  useTick(5000, !!s.session);
  const ses = s.session;
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!ses) return undefined;
    let timer = 0;
    // Wake when the reminder is due. If the clock has been corrected meanwhile and it is not due yet, wait again.
    const wake = (draw) => {
      const wait = ses.realityDueAt - now();
      if (wait > 0) timer = setTimeout(() => wake(true), Math.min(wait + 20, 2 ** 31 - 1));
      else if (draw) redraw((n) => n + 1);
    };
    wake(false);
    return () => clearTimeout(timer);
  }, [ses?.realityDueAt]);
  if (!ses || !s.user || now() < ses.realityDueAt) return null;
  const answer = async () => { try { applyMe(await call('limits.acknowledge')); } catch { /* try again on the next tick */ } };
  return html`<${Dialog} title="A moment to check in" startAt="title" describedBy="reminder-time">
    <p id="reminder-time">You have been signed in for <b>${fmtDuration(now() - ses.startedAt)}</b>.</p>
    <dl class="kv"><dt>Staked</dt><dd>${fmt(ses.staked)}</dd><dt>Returned</dt><dd>${fmt(ses.returned)}</dd><dt>Net</dt><dd>${fmt(ses.net, { sign: true })}</dd></dl>
    <div class="actions">
      <button type="button" class="btn" onClick=${answer}>Keep playing</button>
      <button type="button" class="btn quiet" onClick=${async () => { await answer(); go('limits'); }}>Limits and breaks</button>
      ${s.config.mode === 'preview' ? null : html`<button type="button" class="btn quiet" onClick=${signOut}>Sign out</button>`}
    </div>
  <//>`;
}
