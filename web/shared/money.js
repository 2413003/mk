// Money is always a whole number of minor units (1.00 = 100). These helpers only format and parse.
// This build runs on demo credits; a licensed deployment swaps the currency in server config.

export const DEMO_CURRENCY = { code: 'DEMO', name: 'demo credits', unit: 'cr', symbol: '' };

export function fmt(minor, { sign = false } = {}) {
  const n = Math.round(Number(minor) || 0);
  const abs = Math.abs(n);
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = String(abs % 100).padStart(2, '0');
  const lead = n < 0 ? '−' : sign && n > 0 ? '+' : '';
  return `${lead}${whole}.${frac}`;
}

// "12", "12.5", "1,250.75" → minor units. Anything else → NaN.
export function parseAmount(text) {
  const m = String(text ?? '').trim().replace(/,/g, '').match(/^(\d{1,9})(?:\.(\d{1,2}))?$/);
  if (!m) return NaN;
  return Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0'));
}

export function fmtMult(multE4, digits = 2) {
  const v = multE4 / 10000;
  const text = v >= 1000 ? Math.round(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',') : v.toFixed(digits);
  return `${text}×`;
}

export const fmtOdds = (priceE3) => (priceE3 / 1000).toFixed(2);
export const fmtPct = (fraction, digits = 2) => `${(fraction * 100).toFixed(digits)}%`;

export function fmtDuration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}
