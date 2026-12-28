// Money and dates. No floating point anywhere: "1234.50" becomes the integer 123450 and only text comes back out.
export class Refusal extends Error { constructor(status, code, message, extra) { super(message); Object.assign(this, { status, code, extra }); } }
export const refuse = (code, message, status = 400, extra) => { throw new Refusal(status, code, message, extra); };

const EXP = { BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0, RWF: 0, UGX: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0, BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3 };
export const exponent = (currency) => EXP[currency] ?? 2;
export const MAX = 1e13;   // 100 billion in cents: far below 2^53, so sums stay exact

export function parseFixed(value, exp, field = 'amount') {
  const m = String(value ?? '').trim().match(/^(-?)(\d{1,15})(?:\.(\d*))?$/);
  if (!m || (m[3] || '').replace(/0+$/, '').length > exp) refuse('amount', `${field}: use a plain number with up to ${exp} decimals, like "${exp ? '1234.' + '5'.padEnd(exp, '0') : '1234'}"`);
  const n = Number(m[2] + (m[3] || '').slice(0, exp).padEnd(exp, '0'));
  if (n > MAX) refuse('amount', `${field}: too large`);
  return m[1] && n ? -n : n;
}
export function format(n, exp) {
  const s = String(Math.abs(n)).padStart(exp + 1, '0');
  return (n < 0 ? '-' : '') + (exp ? `${s.slice(0, -exp)}.${s.slice(-exp)}` : s);
}
/** a*b/div, rounded half away from zero, exact for any size we accept. */
export function mulDiv(a, b, div) {
  const p = BigInt(a) * BigInt(b), d = BigInt(div), neg = p < 0n, q = ((neg ? -p : p) * 2n + d) / (2n * d);
  if (q > BigInt(MAX)) refuse('amount', 'amount too large');
  return Number(neg ? -q : q);
}

const DAY = 86400000;
export const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (d, n) => iso(Date.parse(d) + n * DAY);
export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
export function realDate(s) { return /^(19|20)\d\d-\d\d-\d\d$/.test(s) && !Number.isNaN(Date.parse(s)) && iso(Date.parse(s)) === s; }
export function date(value, field = 'date') { return typeof value === 'string' && realDate(value) ? value : refuse('date', `${field}: use YYYY-MM-DD`); }
/** First day of the fiscal year that contains `d`. */
export function fiscalStart(d, month) {
  const y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7));
  return `${m >= month ? y : y - 1}-${String(month).padStart(2, '0')}-01`;
}
export const lastYear = (d) => { const y = Number(d.slice(0, 4)) - 1, r = `${y}${d.slice(4)}`; return realDate(r) ? r : `${y}-02-28`; };

export function text(v, field, max = 200, need = true) {
  if (v == null || v === '') return need ? refuse('missing', `${field} is required`) : null;
  if (typeof v !== 'string' && typeof v !== 'number') refuse('text', `${field}: must be text`);
  // eslint-disable-next-line no-control-regex
  const s = String(v).replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim();
  if (!s && need) refuse('missing', `${field} is required`);
  return s.length > max ? refuse('text', `${field}: up to ${max} characters`) : s;
}
let last = 0;
/** Sortable id: time first, then 50 random bits. */
export function id(prefix) {
  last = Math.max(Date.now(), last + 1);
  const r = crypto.getRandomValues(new Uint8Array(10));
  return `${prefix}_${last.toString(36)}${[...r].map((b) => '0123456789abcdefghjkmnpqrstvwxyz'[b & 31]).join('')}`;
}
export async function sha256(s) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join(''); }
