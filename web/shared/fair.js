// Fairness core: SHA-256, HMAC-SHA256 and the number stream every game result is drawn from.
// Plain synchronous JavaScript with no dependencies, so the server and the player's browser run
// exactly the same code. That is what lets a player re-check any result on their own device.

const PRIMES = (() => {
  const out = [];
  for (let n = 2; out.length < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) { prime = false; break; }
    if (prime) out.push(n);
  }
  return out;
})();
const frac32 = (x) => Math.floor((x - Math.floor(x)) * 4294967296) >>> 0;
const K = Uint32Array.from(PRIMES, (p) => frac32(Math.cbrt(p)));
const H0 = Uint32Array.from(PRIMES.slice(0, 8), (p) => frac32(Math.sqrt(p)));

const encoder = new TextEncoder();
export const utf8 = (s) => encoder.encode(s);
const bytesOf = (v) => (typeof v === 'string' ? utf8(v) : v);

export function toHex(bytes) {
  let s = '';
  for (const b of bytes) s += (b < 16 ? '0' : '') + b.toString(16);
  return s;
}

export function fromHex(hex) {
  const out = new Uint8Array(hex.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function sha256(input) {
  const msg = bytesOf(input);
  const len = msg.length;
  const total = ((len + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(total);
  buf.set(msg);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(total - 8, Math.floor(len / 0x20000000));
  view.setUint32(total - 4, (len << 3) >>> 0);

  const h = Uint32Array.from(H0);
  const w = new Uint32Array(64);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15], y = w[i - 2];
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, h[i]);
  return out;
}

export function hmacSha256(key, message) {
  let k = bytesOf(key);
  const m = bytesOf(message);
  if (k.length > 64) k = sha256(k);
  const inner = new Uint8Array(64 + m.length);
  const outer = new Uint8Array(96);
  for (let i = 0; i < 64; i++) {
    const b = k[i] || 0;
    inner[i] = b ^ 0x36;
    outer[i] = b ^ 0x5c;
  }
  inner.set(m, 64);
  outer.set(sha256(inner), 64);
  return sha256(outer);
}

export const sha256Hex = (input) => toHex(sha256(input));

// The commitment shown to the player before they bet: a hash of the server seed.
export const commit = (serverSeed) => sha256Hex(serverSeed);

export function randomHex(bytes = 32) {
  const b = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(b);
  return toHex(b);
}

// One bet = one (server seed, client seed, nonce) triple. at(i) returns the i-th number in [0, 1)
// for that bet. Numbers come in blocks of eight from HMAC-SHA256(serverSeed, "clientSeed:nonce:block").
export function makeRng(serverSeed, clientSeed, nonce) {
  const blocks = [];
  return function at(i) {
    const block = i >> 3;
    while (blocks.length <= block) {
      blocks.push(hmacSha256(serverSeed, `${clientSeed}:${nonce}:${blocks.length}`));
    }
    const b = blocks[block];
    const o = (i & 7) * 4;
    return b[o] / 256 + b[o + 1] / 65536 + b[o + 2] / 16777216 + b[o + 3] / 4294967296;
  };
}

// Crash rounds use a hash chain instead of per-player seeds, because every player shares the round.
// Each round's seed hashes to the seed of the round before it, so the whole run is fixed in advance.
export function crashPointE2(roundSeed, salt, edgeBp, capE2) {
  const hex = toHex(hmacSha256(roundSeed, salt));
  const u = parseInt(hex.slice(0, 13), 16) / 2 ** 52;
  const raw = Math.floor((10000 - edgeBp) / (100 * (1 - u)));
  return Math.max(100, Math.min(capE2, raw));
}

export function buildChain(rootSecret, length) {
  const chain = new Array(length + 1);
  chain[0] = rootSecret;
  for (let i = 1; i <= length; i++) chain[i] = sha256Hex(chain[i - 1]);
  return chain; // chain[length] is published first; round k uses chain[length - 1 - k]
}
