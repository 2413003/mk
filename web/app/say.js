// The words for what just happened in a game. The same sentences are printed on the counterfoil, shown under
// the stage and read out by screen readers. Plain text with no page code, so the tests read it too.
// A return of the stake or less is stated as it is and never called a win.

import { fmt, fmtOdds } from '../shared/money.js';
import { cardLabel, blackjackTotal, MINES_TILES } from '../shared/games.js';

const RANK_NAME = ['', 'ace', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'jack', 'queen', 'king'];
const SUIT_NAME = ['spades', 'hearts', 'diamonds', 'clubs'];
export const cardName = (c) => `${RANK_NAME[c.rank]} of ${SUIT_NAME[c.suit]}`;

// What happened in a bet, in a sentence.
export function describeBet(bet) {
  const r = bet.result || {};
  const p = bet.params || {};
  switch (bet.game) {
    case 'dice': return `Rolled ${r.roll?.toFixed(2)}, needing ${p.direction} ${Number(p.target).toFixed(2)}`;
    case 'limbo': return `Drew ${r.landed?.toFixed(2)}× against a ${Number(p.target).toFixed(2)}× target`;
    case 'plinko': return `Slot ${r.slot + 1} of ${p.rows + 1}, ${p.rows} rows, ${p.risk} risk`;
    case 'roulette': return `${r.number} ${r.colour === 'green' ? '' : r.colour}`.trim();
    case 'keno': return `${r.hits?.length} of ${p.picks?.length} came up`;
    case 'wheel': return `Segment ${r.segment + 1}, ${p.risk} risk`;
    case 'mines': return r.outcome === 'bust' ? `${r.mines} mines, hit one after ${r.picked?.length} safe tiles` : `${r.mines} mines, ${r.picked?.length} safe tiles turned`;
    case 'hilo': return r.outcome === 'bust' ? `Wrong on call ${r.steps}: ${r.cards?.slice(-2).map(cardLabel).join(' then ')}` : `${r.steps} right calls`;
    case 'blackjack': return r.player ? `You ${blackjackTotal(r.player).total}, dealer ${blackjackTotal(r.dealer).total}${r.doubled ? ', doubled' : ''}` : '';
    case 'crash': return bet.status === 'won' ? `Left round ${bet.roundId} at ${(bet.cashedE2 / 100).toFixed(2)}×` : `Round ${bet.roundId} stopped before you left`;
    default: return '';
  }
}

// What came back. Takes anything with a stake and a payout: a bet or a finished round.
export function verdictText(bet) {
  if (bet.payout > bet.stake) return `Returned ${fmt(bet.payout)} on a ${fmt(bet.stake)} stake`;
  if (bet.payout > 0) return `Returned ${fmt(bet.payout)} of your ${fmt(bet.stake)} stake`;
  return 'No return on this one';
}

export const BLACKJACK_OUTCOME = {
  win: 'You beat the dealer',
  blackjack: 'Blackjack, paid 3 to 2',
  push: 'A tie: your stake comes back',
  lose: 'The dealer wins this hand',
  bust: 'Over 21',
  'dealer-blackjack': 'The dealer has blackjack',
  capped: 'Paid at the table maximum',
};

const sentences = (...parts) => parts.filter(Boolean).map((p) => (/[.!?]$/.test(p) ? p : `${p}.`)).join(' ');
const netLine = (session) => (session ? `Session net ${fmt(session.net, { sign: true })}` : '');
const handTotal = (t) => (t.soft && t.total < 21 ? `soft ${t.total}` : String(t.total));

// A finished bet, read out once: what happened, what came back, and where the session now stands.
export const resultLine = (bet, session) => sentences(describeBet(bet), verdictText(bet), netLine(session));

// One move in Mines, Hi-Lo or Blackjack: what the last press did. `action` is the move just made, or
// nothing when the round has only been dealt. A move that ends the round carries the return as well.
export function roundLine(round, action, session) {
  const st = round.state;
  const open = round.status === 'open';
  const end = open ? [] : [verdictText(round), netLine(session)];
  if (action?.type === 'cashout') return sentences(...end);
  switch (round.game) {
    case 'mines': {
      if (!action) return sentences(`${st.mines} ${st.mines === 1 ? 'mine is' : 'mines are'} hidden under ${MINES_TILES} tiles`, 'Turn a tile to begin');
      const tile = `Tile ${action.tile + 1}`;
      if (st.outcome === 'bust') return sentences(`${tile} was a mine`, ...end);
      return sentences(`${tile} is safe`, open ? `Worth ${fmt(round.cashValue)} now` : '', ...end);
    }
    case 'hilo': {
      const card = cardName(st.cards[st.cards.length - 1]);
      if (!action) return sentences(`Your first card is the ${card}`, 'Call the next card');
      if (st.outcome === 'bust') return sentences(`The ${card}`, 'Wrong call', ...end);
      return sentences(`The ${card}`, `${st.steps} right, worth ${fmt(round.cashValue)} now`, ...end);
    }
    case 'blackjack': {
      const yours = handTotal(st.playerTotal);
      const dealt = `You have the ${st.player.map(cardName).join(' and the ')}, ${yours}`;
      const drew = action && action.type !== 'stand' ? `You drew the ${cardName(st.player[st.player.length - 1])}` : '';
      if (open) return action ? sentences(drew, `You have ${yours}`) : sentences(dealt, `The dealer shows the ${cardName(st.dealer[0])}`);
      const totals = st.outcome === 'bust' ? `You have ${yours}` : `You have ${yours}, the dealer has ${handTotal(st.dealerTotal)}`;
      return sentences(action ? drew : dealt, action ? totals : `The dealer has ${handTotal(st.dealerTotal)}`, BLACKJACK_OUTCOME[st.outcome], ...end);
    }
    default: return sentences(...end);
  }
}

// The bet slip while prices are paused on an event, as they are for a moment after a goal: which events,
// why nothing can be struck, and what happens next. A paused selection is only waiting, so this never
// calls it closed and never says to remove it. Empty when nothing on the slip is paused.
export function pausedLine(legs) {
  const events = [...new Set(legs.filter((l) => l.paused).map((l) => l.eventName))];
  if (!events.length) return '';
  return `Prices are paused on ${events.join(' and ')} while they are worked out again. You can place this slip when they are back.`;
}

// Read out once when a pause ends: each selection that was waiting and is open again, at the price it has
// now. `before` is the slip as it was a moment ago. Empty when nothing has come back.
export function resumedLine(before, legs) {
  const same = (a, b) => a.eventId === b.eventId && a.market === b.market && a.selection === b.selection;
  const back = legs.filter((l) => l.open !== false && !l.paused && before.some((b) => b.paused && same(b, l)));
  if (!back.length) return '';
  return `Prices are back. ${back.map((l) => `${l.selectionName} is now ${fmtOdds(l.priceE3)}`).join(', ')}.`;
}

export function waitLine(ms) {
  const s = Math.ceil(ms / 1000);
  return `The next game can start in ${s} ${s === 1 ? 'second' : 'seconds'}.`;
}
