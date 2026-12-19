// The seams where licensed third parties plug in. Each provider here is a stand-in that makes the
// platform runnable on demo credits. Going live means replacing the stand-in with a contract-backed
// implementation of the same small interface; nothing else in the server needs to change.

// ---- Payments -------------------------------------------------------------------------------
// interface: charge({ user, amount }) → { ok, ref, reason? }     payout({ user, amount }) → { ok, ref, reason? }
export const demoPayments = {
  name: 'demo-credits',
  live: false,
  async charge() { return { ok: true, ref: 'demo' }; },   // credits appear; no money moves
  async payout() { return { ok: true, ref: 'demo' }; },   // credits disappear; no money moves
};

// ---- Identity and age ---------------------------------------------------------------------------
// interface: verify({ user, fullName, address, postcode }) → { outcome: 'verified' | 'rejected', detail }
// A licensed build calls an identity-verification service here and keeps its reference for audit.
export const demoIdentity = {
  name: 'demo-identity',
  live: false,
  async verify({ fullName, address, postcode }) {
    const filled = [fullName, address, postcode].every((v) => typeof v === 'string' && v.trim().length >= 2);
    return filled
      ? { outcome: 'verified', detail: 'Demo check: details were present. No real identity check was run.' }
      : { outcome: 'rejected', detail: 'Demo check: a name, address and postcode are needed.' };
  },
};

// ---- National self-exclusion register -------------------------------------------------------------
// interface: isExcluded({ email, dob, displayName, postcode }) → boolean
// In Great Britain this is the GAMSTOP check, made at registration and at each sign-in.
export const demoExclusionRegister = {
  name: 'demo-register',
  live: false,
  async isExcluded() { return false; },
};

// ---- Sports data ---------------------------------------------------------------------------------
// The sportsbook reads fixtures, scores and prices from web/shared/sportsmodel.js, a simulation with
// invented teams. A licensed build replaces that module's board with a data and odds feed.

// ---- Game outcomes -------------------------------------------------------------------------------
// Outcomes come from web/shared/fair.js (HMAC-SHA256 over committed seeds). That makes every result
// checkable by the player, but it is not by itself a regulator's approval: games and their RNG still
// need testing by an approved test house before real-money use.

export const providers = {
  payments: demoPayments,
  identity: demoIdentity,
  exclusion: demoExclusionRegister,
};
