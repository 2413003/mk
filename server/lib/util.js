import { randomHex } from '../../web/shared/fair.js';

// An error the player (or the operator) should see. Anything else is treated as a bug and hidden.
export class AppError extends Error {
  constructor(code, message, { status = 400, ...extra } = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.extra = extra;
  }
}

export const newId = (prefix) => `${prefix}_${Date.now().toString(36)}${randomHex(5)}`;

// A clock that tests can move forward, so 24-hour cooling-off periods do not take 24 hours to test.
export function createClock() {
  let offset = 0;
  return {
    now: () => Date.now() + offset,
    advance(ms) { offset += ms; },
  };
}

// Runs async jobs strictly one after another. Used where two requests must never interleave.
export function createMutex() {
  let tail = Promise.resolve();
  return (job) => {
    const run = tail.then(job, job);
    tail = run.then(() => {}, () => {});
    return run;
  };
}

export const parseJson = (text, fallback) => {
  try { return JSON.parse(text); } catch { return fallback; }
};

export function mapUser(r) {
  return {
    id: r.id,
    email: r.email,
    displayName: r.display_name,
    dob: r.dob,
    country: r.country,
    role: r.role,
    kycStatus: r.kyc_status,
    status: r.status,
    timeoutUntil: r.timeout_until,
    excludedUntil: r.excluded_until,
    returnRequestedAt: r.return_requested_at,
    limitPromptDone: !!r.limit_prompt_done,
    reminderChoice: r.reminder_minutes ?? null, // null until the player chooses: see reminderMinutes() in rules.js
    marketing: parseJson(r.marketing, {}),
    flags: parseJson(r.flags, []),
    balance: r.balance,
    lastCycleAt: r.last_cycle_at,
    createdAt: r.created_at,
  };
}

export async function lockUser(q, userId) {
  const [row] = await q('SELECT * FROM users WHERE id = $1 FOR UPDATE', [userId]);
  if (!row) throw new AppError('NOT_SIGNED_IN', 'Sign in to continue.', { status: 401 });
  return mapUser(row);
}

export function int(value, name) {
  if (!Number.isInteger(value)) throw new AppError('BAD_INPUT', `${name} must be a whole number.`);
  return value;
}
