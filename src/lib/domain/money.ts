import type { Cents } from './types';

/** "1,234.56" / "-0.05". No symbol; the UI decides the symbol. */
export function formatCents(cents: Cents): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${grouped}.${frac}`;
}

/** Round to a whole number of cents, halves away from zero: -500.5 → -501, 500.5 → 501. Math.round would give -500. */
export function roundHalfAway(x: number): Cents {
  return Math.sign(x) * Math.round(Math.abs(x));
}

/** "$606.55" / "-$42.00". Single currency, so the symbol is fixed. */
export function formatMoney(cents: Cents): string {
  const s = formatCents(cents);
  return s.startsWith('-') ? `-$${s.slice(1)}` : `$${s}`;
}

/**
 * Text to cents by string arithmetic, never via parseFloat: 0.29 * 100 is
 * 28.999999999999996 as a float. Accepts a leading sign or accounting
 * parentheses, an optional $ and thousands separators, up to two decimals.
 * Returns null for anything else, including three decimals.
 */
export function parseCents(text: string): Cents | null {
  let s = text.trim();
  if (!s) return null;
  let neg = false;
  if (s.startsWith('(') && s.endsWith(')')) { neg = true; s = s.slice(1, -1); }
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); }
  else if (s.startsWith('+')) s = s.slice(1);
  if (s.startsWith('$')) s = s.slice(1);
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); }
  s = s.replace(/,/g, '');
  const m = /^(\d*)(?:\.(\d{0,2}))?$/.exec(s);
  if (!m || (m[1] === '' && !m[2])) return null;
  const whole = Number(m[1] || '0');
  const frac = Number((m[2] ?? '').padEnd(2, '0'));
  const cents = whole * 100 + frac;
  return neg ? -cents : cents;
}

/**
 * What a sum typed into a number field works out to: + - * / and brackets over numbers, each
 * written as an amount may be ("$1,234.56"). "500 - 200" is 300.
 * @returns null when the text is a plain number (no operator between two numbers) or not a sum,
 *   so the field reads it as usual.
 */
export function sumOf(text: string): number | null {
  const tokens = text.replace(/,/g, '').match(/\$?(?:\d+\.?\d*|\.\d+)|[-+*/()]|\S/g) ?? [];
  let i = 0, operators = 0;
  const peek = () => tokens[i];
  // expr = term (± term)*; term = factor (×÷ factor)*; factor = -factor | (expr) | number.
  function expr(): number {
    let v = term();
    while (peek() === '+' || peek() === '-') { const op = tokens[i++]; operators++; const r = term(); v = op === '+' ? v + r : v - r; }
    return v;
  }
  function term(): number {
    let v = factor();
    while (peek() === '*' || peek() === '/') { const op = tokens[i++]; operators++; const r = factor(); v = op === '*' ? v * r : v / r; }
    return v;
  }
  function factor(): number {
    const t = tokens[i++];
    if (t === '-') return -factor();
    if (t === '(') { const v = expr(); return tokens[i++] === ')' ? v : NaN; }
    return t !== undefined && /^\$?(?:\d+\.?\d*|\.\d+)$/.test(t) ? Number(t.replace('$', '')) : NaN;
  }
  const value = expr();
  return i === tokens.length && operators && Number.isFinite(value) ? value : null;
}

/** sumOf in cents, rounded to the cent ("500 - 200" is 30000); null when sumOf is. */
export function sumCents(text: string): Cents | null {
  const v = sumOf(text);
  // The nudge keeps a float like 15.969999… from rounding down a cent.
  return v === null ? null : Math.round(v * 100 + (v >= 0 ? 1e-7 : -1e-7));
}
