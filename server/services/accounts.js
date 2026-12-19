// Accounts: registration with an age gate, sign-in, sessions, identity checks.

import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { sha256Hex, randomHex } from '../../web/shared/fair.js';
import { ageOn, validEmail, accountBlock, reminderMinutes } from '../../web/shared/rules.js';
import { AppError, newId, mapUser, lockUser } from '../lib/util.js';

const scryptAsync = promisify(scrypt);
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function checkPassword(password, stored) {
  const [scheme, N, r, p, saltHex, keyHex] = String(stored).split('$');
  if (scheme !== 'scrypt') return false;
  const key = await scryptAsync(password, Buffer.from(saltHex, 'hex'), keyHex.length / 2, { N: +N, r: +r, p: +p });
  return timingSafeEqual(key, Buffer.from(keyHex, 'hex'));
}

export function createAccounts({ db, clock, config, providers, audit, fair }) {
  const profile = config.profile;
  const attempts = new Map(); // sign-in attempts per address, to slow down guessing

  function throttle(key) {
    const now = Date.now();
    const list = (attempts.get(key) || []).filter((t) => now - t < 60000);
    if (list.length >= config.rateLimit.authPerMinute) {
      throw new AppError('SLOW_DOWN', 'Too many attempts. Wait a minute and try again.', { status: 429 });
    }
    list.push(now);
    attempts.set(key, list);
  }

  async function openSession(userId, ctx) {
    const token = randomHex(32);
    const now = clock.now();
    const expires = now + config.sessionHours * 3600000;
    await db.query(
      'INSERT INTO sessions (id, user_id, created_at, expires_at, last_seen, reality_at, ip, agent) VALUES ($1,$2,$3,$4,$3,$3,$5,$6)',
      [sha256Hex(token), userId, now, expires, ctx?.ip || null, (ctx?.agent || '').slice(0, 200)],
    );
    return { token, expires };
  }

  async function register(input, ctx) {
    throttle(`reg:${ctx?.ip}`);
    const email = String(input?.email || '').trim().toLowerCase();
    const displayName = String(input?.displayName || '').trim();
    const password = String(input?.password || '');
    const dob = String(input?.dob || '');
    const country = String(input?.country || '').toUpperCase();
    if (!validEmail(email)) throw new AppError('BAD_EMAIL', 'Enter a valid email address.');
    if (displayName.length < 2 || displayName.length > 40) throw new AppError('BAD_NAME', 'Enter the name you want shown on your account (2 to 40 characters).');
    if (password.length < 10) throw new AppError('WEAK_PASSWORD', 'Use a password of at least 10 characters.');
    if (!input?.acceptTerms) throw new AppError('TERMS', 'You need to accept the terms to open an account.');
    const age = ageOn(dob, clock.now());
    if (Number.isNaN(age)) throw new AppError('BAD_DOB', 'Enter your date of birth.');
    if (age < profile.minAge) {
      await audit('system', 'register.refused.underage', null, {}, ctx?.ip);
      throw new AppError('UNDERAGE', `You must be ${profile.minAge} or over to open an account.`, { status: 403 });
    }
    if (!profile.countries.includes(country)) {
      throw new AppError('NOT_AVAILABLE', `Accounts are only available to people in ${profile.name}.`, { status: 403 });
    }
    if (await providers.exclusion.isExcluded({ email, dob, displayName })) {
      throw new AppError('ON_REGISTER', 'You are on the national self-exclusion register, so we cannot open an account for you.', { status: 403 });
    }
    const existing = await db.query('SELECT 1 FROM users WHERE email = $1', [email]);
    if (existing.length) throw new AppError('EMAIL_TAKEN', 'There is already an account with that email. Sign in instead.', { status: 409 });

    const id = newId('u');
    const passHash = await hashPassword(password);
    await db.tx(async (q) => {
      await q(
        'INSERT INTO users (id, email, pass_hash, display_name, dob, country, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [id, email, passHash, displayName, dob, country, clock.now()],
      );
      await fair.create(q, id);
    });
    await audit(id, 'register', id, { country }, ctx?.ip);
    return { userId: id, session: await openSession(id, ctx) };
  }

  async function signIn(input, ctx) {
    const email = String(input?.email || '').trim().toLowerCase();
    throttle(`in:${ctx?.ip}:${email}`);
    const [row] = await db.query('SELECT * FROM users WHERE email = $1', [email]);
    const ok = row ? await checkPassword(String(input?.password || ''), row.pass_hash) : false;
    if (!ok) throw new AppError('BAD_SIGN_IN', 'That email and password do not match an account.', { status: 401 });
    if (row.status === 'closed') throw new AppError('ACCOUNT_CLOSED', 'This account is closed.', { status: 403 });
    if (await providers.exclusion.isExcluded({ email, dob: row.dob, displayName: row.display_name })) {
      await audit(row.id, 'signin.refused.register', row.id, {}, ctx?.ip);
      throw new AppError('ON_REGISTER', 'You are on the national self-exclusion register, so you cannot sign in to play.', { status: 403 });
    }
    await audit(row.id, 'signin', row.id, {}, ctx?.ip);
    return { userId: row.id, session: await openSession(row.id, ctx) };
  }

  async function signOut(token) {
    if (token) await db.query('DELETE FROM sessions WHERE id = $1', [sha256Hex(token)]);
  }

  // Resolve a cookie token to { user, session }, or null.
  async function resolve(token) {
    if (!token) return null;
    const id = sha256Hex(token);
    const now = clock.now();
    const [row] = await db.query(
      'SELECT s.id AS sid, s.created_at AS s_created, s.expires_at, s.last_seen, s.staked, s.returned, s.reality_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = $1',
      [id],
    );
    if (!row || row.expires_at < now || row.status === 'closed') return null;
    if (now - row.last_seen > 30000) await db.query('UPDATE sessions SET last_seen = $2 WHERE id = $1', [id, now]);
    return {
      user: mapUser(row),
      session: { id, startedAt: row.s_created, staked: row.staked, returned: row.returned, realityAt: row.reality_at },
    };
  }

  async function verifyIdentity(userId, input, ctx) {
    const [row] = await db.query('SELECT * FROM users WHERE id = $1', [userId]);
    const user = mapUser(row);
    if (user.kycStatus === 'verified') return { status: 'verified' };
    const result = await providers.identity.verify({ user, fullName: input?.fullName, address: input?.address, postcode: input?.postcode });
    await db.tx(async (q) => {
      await q('INSERT INTO identity_checks (id, user_id, provider, outcome, detail, created_at) VALUES ($1,$2,$3,$4,$5,$6)',
        [newId('k'), userId, providers.identity.name, result.outcome, result.detail, clock.now()]);
      await q('UPDATE users SET kyc_status = $2 WHERE id = $1', [userId, result.outcome]);
    });
    await audit(userId, 'identity.check', userId, { outcome: result.outcome, provider: providers.identity.name }, ctx?.ip);
    if (result.outcome !== 'verified') throw new AppError('NOT_VERIFIED', 'We could not confirm those details. Check them and try again.');
    return { status: 'verified', note: result.detail };
  }

  // The first admin comes from the environment; there is no sign-up path to that role.
  async function ensureAdmin() {
    const { email, password } = config.admin;
    if (!email || !password) return null;
    const [row] = await db.query('SELECT id FROM users WHERE email = $1', [email.toLowerCase()]);
    if (row) return row.id;
    const id = newId('u');
    await db.tx(async (q) => {
      await q(
        "INSERT INTO users (id, email, pass_hash, display_name, dob, country, role, kyc_status, limit_prompt_done, created_at) VALUES ($1,$2,$3,'Operator','1990-01-01',$4,'admin','verified',1,$5)",
        [id, email.toLowerCase(), await hashPassword(password), profile.countries[0], clock.now()],
      );
      await fair.create(q, id);
    });
    await audit('system', 'admin.created', id, {}, null);
    return id;
  }

  function publicUser(user, now = clock.now()) {
    const block = accountBlock(user, now, profile);
    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      role: user.role,
      kycStatus: user.kycStatus,
      balance: user.balance,
      limitPromptDone: user.limitPromptDone,
      realityMinutes: reminderMinutes(user.reminderChoice, profile), // the interval in force: their choice, or the default
      marketing: user.marketing,
      lastCycleAt: user.lastCycleAt,
      block,
      createdAt: user.createdAt,
    };
  }

  return { register, signIn, signOut, resolve, verifyIdentity, ensureAdmin, publicUser, lockUser };
}
