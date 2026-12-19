// Fairness: the player's seeds, and a checker that re-derives any result on this device.
// Nothing here asks the server what the result was; it is worked out again from the seeds.

import { html, useState, useEffect } from '../../vendor/htm-preact.js';
import { makeRng, commit, crashPointE2 } from '../../shared/fair.js';
import { GAMES, GAME_ORDER, CRASH, settleInstant, payoutOf } from '../../shared/games.js';
import { fmt, fmtMult } from '../../shared/money.js';
import { state, set, call, toast, useStore } from '../state.js';
import { Field, describeBet, dateOf } from '../ui.js';
import { SignIn } from './account.js';

const CHECKABLE = GAME_ORDER.filter((id) => id !== 'crash');

// Re-derive a bet from scratch. Returns rows of [label, value] to show.
function rederive({ game, serverSeed, clientSeed, nonce, params, stake, cfg }) {
  const at = makeRng(serverSeed, clientSeed, Number(nonce));
  const G = GAMES[game];
  if (G.kind === 'instant') {
    const out = settleInstant(game, at, params, stake, cfg);
    return {
      payout: out.payout,
      rows: [...Object.entries(G.reveal(at, out.params, cfg)).map(([k, v]) => [k, String(v)]), ['multiplier', fmtMult(out.multE4)], ['returned', fmt(out.payout)]],
    };
  }
  const p = G.normalize(params || {});
  return { payout: null, rows: Object.entries(G.reveal(at, p, cfg)).map(([k, v]) => [k, String(v)]) };
}

function BetCheck({ target, stamp }) {
  const s = useStore();
  const [bet, setBet] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    setBet(null); setError(null);
    call('casino.bet', { id: target.id }).then(setBet).catch((err) => setError(err.message));
  }, [target.id, stamp]); // look again whenever the seed pair changes: retiring a pair reveals its seed
  if (error) return html`<p class="note alert">${error}</p>`;
  if (!bet) return html`<p class="empty">Fetching that bet.</p>`;
  const cfg = s.config.games[bet.game];
  const f = bet.fair;
  let derived = null, problem = null;
  if (f.serverSeed) {
    try { derived = rederive({ game: bet.game, serverSeed: f.serverSeed, clientSeed: f.clientSeed, nonce: f.nonce, params: bet.params, stake: bet.baseStake, cfg }); } catch (err) { problem = err.message; }
  }
  const hashOk = f.serverSeed ? commit(f.serverSeed) === f.hash : null;
  const payoutOk = derived && derived.payout !== null ? derived.payout === bet.payout : null;
  return html`<section class="section">
    <h2>Checking bet ${bet.id.slice(-6).toUpperCase()}</h2>
    <dl class="kv stack">
      <dt>Game</dt><dd>${GAMES[bet.game].name}</dd>
      <dt>Recorded result</dt><dd>${describeBet(bet)}</dd>
      <dt>Stake and return</dt><dd>${fmt(bet.stake)} staked, ${fmt(bet.payout)} returned</dd>
      <dt>Seed hash shown before the bet</dt><dd class="mono">${f.hash}</dd>
      <dt>Your client seed</dt><dd class="mono">${f.clientSeed}</dd>
      <dt>Bet number on this seed</dt><dd>${f.nonce}</dd>
    </dl>
    ${f.serverSeed ? html`
      <div class=${`note ${hashOk && payoutOk !== false ? '' : 'alert'}`}>
        <b>${hashOk ? 'The revealed seed matches the hash you were shown before betting.' : 'The revealed seed does not match the hash. Contact support.'}</b>
        ${problem ? html`<span>${problem}</span>` : null}
        ${payoutOk === true ? html`<span>Worked out again on this device, the return is ${fmt(derived.payout)}: the same as recorded.</span>` : null}
        ${payoutOk === false ? html`<span>Worked out again on this device, the return is ${fmt(derived.payout)}, which differs from the record. Contact support.</span>` : null}
      </div>
      ${derived ? html`<dl class="kv stack">${derived.rows.map(([k, v]) => html`<dt key=${k} style="text-transform:capitalize">${k}</dt><dd class="mono">${v}</dd>`)}</dl>` : null}
      ${derived && derived.payout === null ? html`<p class="small muted">For this game the seeds fix the cards or tiles in order, shown above. Compare them with the round on your counterfoil.</p>` : null}`
    : html`<div class="note">
        <b>This bet's server seed is still in use, so it is still secret.</b>
        <span>Start a new seed pair below. That reveals the old seed, and this bet can then be checked in full.</span>
      </div>`}
    <button type="button" class="linkish small" style="justify-self:start" onClick=${() => set({ verify: null })}>Close this check</button>
  </section>`;
}

function ManualCheck() {
  const s = useStore();
  const [v, setV] = useState({ game: 'dice', serverSeed: '', clientSeed: '', nonce: '0', params: JSON.stringify(GAMES.dice.defaults) });
  const [out, setOut] = useState(null);
  const field = (key) => ({ value: v[key], onInput: (e) => setV({ ...v, [key]: e.target.value }) });
  const run = () => {
    try {
      const params = JSON.parse(v.params || '{}');
      const cfg = s.config.games[v.game];
      const G = GAMES[v.game];
      const stake = G.stakeOf ? G.stakeOf(G.normalize(params)) : 100;
      setOut({ hash: commit(v.serverSeed), ...rederive({ game: v.game, serverSeed: v.serverSeed, clientSeed: v.clientSeed, nonce: v.nonce, params, stake, cfg }) });
    } catch (err) { setOut({ error: err instanceof SyntaxError ? 'The settings are not valid JSON.' : err.message }); }
  };
  return html`<details class="more">
    <summary>Check any result by hand</summary>
    <div class="inner" style="color:var(--ink)">
      <div class="two">
        <${Field} id="mc-game" label="Game"><select id="mc-game" class="input" value=${v.game} onChange=${(e) => setV({ ...v, game: e.target.value, params: JSON.stringify(GAMES[e.target.value].defaults) })}>${CHECKABLE.map((id) => html`<option key=${id} value=${id}>${GAMES[id].name}</option>`)}</select><//>
        <${Field} id="mc-nonce" label="Bet number (nonce)"><input id="mc-nonce" class="input fig" inputmode="numeric" ...${field('nonce')} /><//>
      </div>
      <${Field} id="mc-server" label="Server seed (revealed)"><input id="mc-server" class="input mono" autocomplete="off" ...${field('serverSeed')} /><//>
      <${Field} id="mc-client" label="Client seed"><input id="mc-client" class="input mono" autocomplete="off" ...${field('clientSeed')} /><//>
      <${Field} id="mc-params" label="Game settings" hint="As JSON. For a 1.00 stake unless the game sets its own."><input id="mc-params" class="input mono" autocomplete="off" ...${field('params')} /><//>
      <button type="button" class="btn slim" style="justify-self:start" onClick=${run}>Work it out</button>
      ${out?.error ? html`<p class="warn" role="alert">${out.error}</p>` : null}
      ${out && !out.error ? html`<dl class="kv stack"><dt>Hash of that server seed</dt><dd class="mono">${out.hash}</dd>${out.rows.map(([k, val]) => html`<dt key=${k} style="text-transform:capitalize">${k}</dt><dd class="mono">${val}</dd>`)}</dl>` : null}
    </div>
  </details>`;
}

function CrashCheck() {
  const s = useStore();
  const [info, setInfo] = useState(null);
  useEffect(() => { call('crash.state').then(setInfo).catch(() => {}); }, []);
  const cfg = s.config.games.crash;
  const rows = info?.history || [];
  return html`<section class="section">
    <h2>Crash rounds</h2>
    <p class="muted small">Crash is shared, so it uses a chain of seeds fixed in advance instead of your own seed pair. Each round's seed hashes to the seed of the round before it, and the stopping point is worked out from the seed alone. Both are re-checked here on your device.</p>
    ${rows.length ? html`<div class="tablewrap"><table>
      <thead><tr><th>Round</th><th class="r">Stopped at</th><th>Seed hashes to the previous round</th><th>Stopping point re-derived</th></tr></thead>
      <tbody>${rows.slice(0, 8).map((r, i) => {
        const prev = rows[i + 1];
        const chained = prev ? commit(r.seed) === prev.seed : null;
        const same = crashPointE2(r.seed, info.salt, cfg.edgeBp, CRASH.capE2) === r.crashE2;
        return html`<tr key=${r.id}><td>${r.id}</td><td class="r">${(r.crashE2 / 100).toFixed(2)}×</td>
          <td class=${chained === false ? 'warn' : ''}>${chained === null ? 'Earlier round not listed' : chained ? 'Yes' : 'No'}</td>
          <td class=${same ? '' : 'warn'}>${same ? 'Matches' : 'Differs'}</td></tr>`;
      })}</tbody></table></div>` : html`<p class="empty">Finished rounds are listed here once some have been played.</p>`}
  </section>`;
}

export function Fairness() {
  const s = useStore();
  const [seeds, setSeeds] = useState(null);
  const [clientSeed, setClientSeed] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (s.user) call('fair.view').then(setSeeds).catch(() => {}); }, [s.user?.id]);
  if (!s.user) return html`<${SignIn} />`;

  const rotate = async () => {
    setBusy(true);
    try {
      setSeeds(await call('fair.rotate', clientSeed.trim() ? { clientSeed: clientSeed.trim() } : {}));
      setClientSeed('');
      toast('New seed pair started. The old server seed is now revealed.');
    } catch (err) { toast(err.message, 'bad'); } finally { setBusy(false); }
  };

  return html`<div class="head"><h1>Fairness</h1>
      <p>Before you bet, we commit to a secret server seed by showing you its hash. Each result is worked out from that seed, a seed you control, and a counter. When you retire the pair we reveal the secret, and you can check every bet made with it.</p></div>
    ${s.verify ? html`<${BetCheck} target=${s.verify} stamp=${seeds?.current?.hash} />` : null}
    <section class="section">
      <h2>Your current seed pair</h2>
      ${seeds?.current ? html`<dl class="kv stack">
        <dt>Server seed hash</dt><dd class="mono">${seeds.current.hash}</dd>
        <dt>Client seed</dt><dd class="mono">${seeds.current.clientSeed}</dd>
        <dt>Bets made with this pair</dt><dd>${seeds.current.nonce}</dd>
      </dl>` : html`<p class="empty">Loading your seeds.</p>`}
      <${Field} id="client-seed" label="Client seed for the next pair" hint="Optional. Leave empty to keep your current one.">
        <input id="client-seed" class="input mono" autocomplete="off" maxlength="64" value=${clientSeed} onInput=${(e) => setClientSeed(e.target.value)} />
      <//>
      <button type="button" class="btn" style="justify-self:start" disabled=${busy} onClick=${rotate}>Start a new pair and reveal the old seed</button>
    </section>
    ${seeds?.previous?.length ? html`<section class="section">
      <h2>Retired pairs</h2>
      <div class="tablewrap"><table>
        <thead><tr><th>Retired</th><th class="r">Bets</th><th>Server seed</th><th>Client seed</th></tr></thead>
        <tbody>${seeds.previous.map((p) => html`<tr key=${p.hash}><td>${dateOf(p.revealedAt)}</td><td class="r">${p.bets}</td><td class="mono">${p.serverSeed}</td><td class="mono">${p.clientSeed}</td></tr>`)}</tbody>
      </table></div>
    </section>` : null}
    <${CrashCheck} />
    <${ManualCheck} />
    <p class="note"><b>What this does and does not show.</b> The check proves a result followed from seeds fixed before you bet. It is separate from regulatory testing: before real-money play, games and their random number generation are also tested by an approved test house.</p>`;
}
