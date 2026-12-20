// One small store for the whole app. Components call useStore() and re-render when anything changes;
// fast-moving visuals (the crash curve, countdowns) keep their own local clocks instead.

import { useReducer, useEffect, useState } from '../vendor/htm-preact.js';
import { syncLeg } from '../shared/sportsmodel.js';

const listeners = new Set();

export const state = {
  api: null,
  config: null,
  user: null,
  session: null,
  skew: 0,            // server clock minus this device's clock
  route: 'home',
  toasts: [],
  dialog: null,
  nextAt: 0,          // server time at which the next casino game may start
  slip: { legs: [], kind: 'single', stake: '5.00', open: false },
  board: null,        // sportsbook board
  crash: null,        // { round, history, myBet }
  verify: null,       // a bet handed to the fairness checker
  openRound: null,    // an unfinished round in some other game
  said: '',           // the line screen readers are given: one live region in the frame shows it
};

export function set(patch) {
  Object.assign(state, patch);
  for (const l of [...listeners]) l();
}

export function useStore() {
  const [, bump] = useReducer((n) => n + 1, 0);
  useEffect(() => { listeners.add(bump); return () => listeners.delete(bump); }, []);
  return state;
}

export const now = () => Date.now() + state.skew;

// Re-render on a timer while `active`, for countdowns.
export function useTick(ms, active = true) {
  const [, bump] = useReducer((n) => n + 1, 0);
  useEffect(() => {
    if (!active) return undefined;
    const t = setInterval(bump, ms);
    return () => clearInterval(t);
  }, [ms, active]);
}

export function applyMe(data) {
  if (!data) return;
  const patch = {};
  if ('user' in data) patch.user = data.user;
  if ('session' in data) patch.session = data.session;
  if (data.config) patch.config = data.config;
  if (data.now) patch.skew = data.now - Date.now();
  set(patch);
}

export async function call(name, body) {
  try {
    return await state.api.call(name, body);
  } catch (err) {
    if (err.code === 'NOT_SIGNED_IN' && state.user) { set({ user: null, session: null }); go('signin'); }
    // A stake was refused because a reminder is waiting for its answer. Put the reminder on screen now,
    // whatever this device's clock says.
    if (heldByReminder(err) && state.session) set({ session: { ...state.session, realityDueAt: Math.min(err.dueAt ?? 0, now()) } });
    throw err;
  }
}

// Was this call refused because a reminder is waiting? The reminder is then on screen (see call), and it
// is the whole message: a page shows no error line of its own for it, which would only be left behind
// once the reminder is answered.
export const heldByReminder = (err) => err?.code === 'REMINDER_DUE';

export async function refresh() {
  applyMe(await state.api.call('auth.me'));
}

export function setBalance(balance) {
  if (state.user && balance != null) set({ user: { ...state.user, balance } });
}

export function bumpSession(staked, returned) {
  const s = state.session;
  if (s) set({ session: { ...s, staked: s.staked + staked, returned: s.returned + returned, net: s.net + returned - staked } });
}

export function toast(text, kind = 'ok') {
  const id = Math.random();
  set({ toasts: [...state.toasts, { id, text, kind }] });
  setTimeout(() => set({ toasts: state.toasts.filter((t) => t.id !== id) }), 4500);
}

export function go(route) {
  if (location.hash.slice(1) !== route) location.hash = route;
  else set({ route });
}

// Read a line out through the frame's one live region. Each result is said once: games clear the line
// when a game starts, so the same words can be heard again after the next one.
export function say(text) {
  if (state.said !== text) set({ said: text });
}

export const openDialog = (dialog) => set({ dialog });
export const closeDialog = () => set({ dialog: null });

// Can this player stake right now? If not, say why and take them to where they can fix it.
export function readyToPlay() {
  const { user, config } = state;
  if (!user) { go(config.mode === 'preview' ? 'home' : 'join'); return false; }
  if (user.block) { toast(user.block.message, 'bad'); go('limits'); return false; }
  if (config.profile.verifyBeforePlay && user.kycStatus !== 'verified') {
    toast('Confirm your age and identity before you play.', 'bad');
    go('account');
    return false;
  }
  return true;
}

// ---- Bet slip ----
const sameLeg = (a, b) => a.eventId === b.eventId && a.market === b.market && a.selection === b.selection;

export function toggleLeg(leg) {
  const { slip } = state;
  const exists = slip.legs.some((l) => sameLeg(l, leg));
  const legs = exists ? slip.legs.filter((l) => !sameLeg(l, leg)) : [...slip.legs, leg].slice(-8);
  const canAcca = legs.length >= 2 && new Set(legs.map((l) => l.eventId)).size === legs.length;
  set({ slip: { ...slip, legs, kind: canAcca ? slip.kind : 'single', notice: null } });
}
export const inSlip = (leg) => state.slip.legs.some((l) => sameLeg(l, leg));
export const patchSlip = (patch) => set({ slip: { ...state.slip, ...patch } });

// Keep the slip in step with the board: fresh prices, and note anything that is paused for a moment or
// has closed (syncLeg in the sports model tells the two apart).
export function syncSlip() {
  const { slip, board } = state;
  if (!board || !slip.legs.length) return;
  const legs = slip.legs.map((leg) => syncLeg(board, leg));
  const changed = legs.some((leg, i) => leg.open !== slip.legs[i].open || leg.paused !== !!slip.legs[i].paused || leg.priceE3 !== slip.legs[i].priceE3);
  if (changed) set({ slip: { ...slip, legs } });
}

// A tiny per-device memory for conveniences such as the last stake. Never relied on.
export const remember = {
  get(key, fallback) { try { const v = localStorage.getItem(`cf:${key}`); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(`cf:${key}`, JSON.stringify(value)); } catch { /* storage is optional */ } },
};

export function useRemembered(key, fallback) {
  const [value, setValue] = useState(() => remember.get(key, fallback));
  return [value, (v) => { setValue(v); remember.set(key, v); }];
}
