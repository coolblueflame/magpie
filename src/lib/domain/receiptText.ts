/**
 * The card ending, purchase date and amount charged, picked out of the lines OCR read from a
 * receipt photo, each with whether it can be trusted. OCR on thermal paper garbles characters
 * (masks of asterisks come back as x, k, %, ¥; a 6 as b; a month name a letter off), so every
 * rule accepts the garble it has met and marks the field unsure whenever a reading could mean
 * more than one thing. A wrong value marked sure is the failure to avoid: an unsure field is
 * checked by the owner, a sure one is trusted.
 */
import type { Cents, IsoDate } from './types';

/** One line of OCR output. */
export interface OcrLine { text: string; confidence: number }

/** A value read from the receipt, whether it can be trusted, why not, and other values it might be. */
export interface Field<T> {
  value: T | null;
  sure: boolean;
  /** Shown to the owner beside an unsure field. */
  why: string;
  alternatives: T[];
}

export interface ReceiptRead {
  card: Field<string>;
  date: Field<IsoDate>;
  /** The amount charged, positive cents. */
  amount: Field<Cents>;
  /** Two subtotal sections: part of the receipt was probably bought for someone else. */
  twoTotals: boolean;
}

// ── card ending ──

// A run of four or more non-digits straight before four digits is a masked card number; the
// digits allow the letters OCR makes of them.
const MASKED = /([^\d\s]{4,})\s?([0-9OoIl|\]SBTZ]{4})(?=\b|[^0-9]|$)/g;
// What OCR makes of a mask's asterisks and x's. A real mask has at least three, which keeps
// ordinary words followed by a number ("Cowtown 3366") out.
const MASK_CHARS = /[*xX#¥%&kK×•£]/g;
const NOT_A_CARD = /merchant|terminal|\btid\b|member|phone|tel|invoice|points|ref/i;
const CARD_WORDS = /card|acct|account|master|visa|amex|no\.|number|credit|debit/i;
const BRAND_DIGITS = /(master\s?card|visa|amex)\s+(\d{4})\b/i;
const fixDigits = (s: string) => s.replace(/[Oo]/g, '0').replace(/[Il|\]T]/g, '1').replace(/S/g, '5').replace(/B/g, '8').replace(/Z/g, '2');
const oneOff = (a: string, b: string) => [...a].filter((c, i) => c !== b[i]).length <= 1;

/**
 * The card ending. Sure only when it is one of `cards` and no other of them is printed.
 * @param cards The owner's stored card endings.
 */
export function readCard(lines: OcrLine[], cards: string[]): Field<string> {
  const seen = new Map<string, number>();
  const near = new Set<string>();
  for (const l of lines) {
    if (NOT_A_CARD.test(l.text)) continue;
    // On a card line OCR may break the mask with spaces ("KKK KAKHAKKA KOT 21"): close them up.
    const text = CARD_WORDS.test(l.text) ? l.text.replace(/(?<=[^\d\s])\s+(?=\S)|(?<=\d)\s+(?=\d)/g, '') : l.text;
    for (const m of text.matchAll(MASKED)) {
      if ((m[1]!.match(MASK_CHARS) ?? []).length < 3) continue;
      const d = fixDigits(m[2]!);
      if (!/^\d{4}$/.test(d)) continue;
      seen.set(d, (seen.get(d) ?? 0) + (CARD_WORDS.test(l.text) ? 2 : 1));
      if (!cards.includes(d)) for (const k of cards) if (oneOff(d, k)) near.add(k);
    }
    const b = BRAND_DIGITS.exec(l.text);
    if (b) seen.set(b[2]!, (seen.get(b[2]!) ?? 0) + 2);
  }
  const ranked = [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([d]) => d);
  const mine = ranked.filter((d) => cards.includes(d));
  if (mine.length === 1) return { value: mine[0]!, sure: true, why: 'one of your cards', alternatives: [] };
  if (mine.length > 1) return { value: mine[0]!, sure: false, why: 'two cards printed', alternatives: mine.slice(1) };
  if (near.size === 1) { const k = [...near][0]!; return { value: k, sure: false, why: `close to your card ${k}`, alternatives: [] }; }
  if (ranked.length) return { value: ranked[0]!, sure: false, why: 'not one of your cards', alternatives: ranked.slice(1) };
  return { value: null, sure: false, why: 'no card number found', alternatives: [] };
}

// ── date ──

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const NOT_PURCHASE_DATE = /return|valid|expir|contest|ends|offer|until|between|earn/i;

/** The month a word names, allowing one wrong letter in its first three ("lug" is Aug). */
function monthOf(word: string): { month: number; exact: boolean } | null {
  const w = word.slice(0, 3).toLowerCase();
  const exact = MONTHS.indexOf(w);
  if (exact >= 0) return { month: exact + 1, exact: true };
  const close = MONTHS.map((m, i) => ({ i, off: [...m].filter((c, k) => c !== w[k]).length })).filter((x) => x.off === 1);
  return close.length === 1 ? { month: close[0]!.i + 1, exact: false } : null;
}

/** The date as YYYY-MM-DD when it exists on the calendar, else null. */
function iso(y: number, m: number, d: number): IsoDate | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null;
}

/** The dates one printed date could be; `fuzzy` when it came from a guess at a misread character. */
type Reading = { dates: IsoDate[]; fuzzy: boolean };

/** Every date printed on a line, each as the dates it could mean. */
function datesIn(text: string): Reading[] {
  const out: Reading[] = [];
  const add = (dates: (IsoDate | null)[], fuzzy = false) => {
    const ok = [...new Set(dates.filter((x): x is IsoDate => !!x))];
    if (ok.length) out.push({ dates: ok, fuzzy });
  };
  const t = text.replace(/[Oo](?=\d)|(?<=\d)[Oo]/g, '0');
  for (const m of t.matchAll(/\b(20\d\d)\s?[/-]\s?(\d{1,2})\s?[/-]\s?(\d{1,2})\b/g)) add([iso(+m[1]!, +m[2]!, +m[3]!)]);
  // "2026-1121": a separator lost to OCR.
  for (const m of t.matchAll(/\b(20\d\d)[/-]?(\d\d)(\d\d)\b/g)) add([iso(+m[1]!, +m[2]!, +m[3]!)], true);
  // Month first or day first: both, unless only one is a real date.
  for (const m of t.matchAll(/\b(\d{1,2})[/-](\d{1,2})[/-](20\d\d)\b/g)) add([iso(+m[3]!, +m[1]!, +m[2]!), iso(+m[3]!, +m[2]!, +m[1]!)]);
  // Two-digit years: year first, month first, or day first.
  for (const m of t.matchAll(/(?<![\d/])(\d\d)[/-](\d\d)[/-](\d\d)(?![\d/])/g)) {
    const [a, b, c] = [+m[1]!, +m[2]!, +m[3]!];
    add([iso(2000 + a, b, c), iso(2000 + c, a, b), iso(2000 + c, b, a)]);
  }
  // "Oct 22,2026"; a 6 read as b ("0b ,2026") is put back first.
  for (const m of t.replace(/(?<=\d)b\b/g, '6').matchAll(/\b([A-Za-z]{3,9})\.?\s*(\d{1,2})\s*,?\s*(20\d\d)\b/g)) {
    const mo = monthOf(m[1]!);
    if (mo) add([iso(+m[3]!, mo.month, +m[2]!)], !mo.exact);
  }
  return out;
}

/**
 * The purchase date. Only dates from two years before `today` up to `today` count; one outside
 * that means OCR misread a digit somewhere, so no date on the receipt is then sure.
 */
export function readDate(lines: OcrLine[], today: IsoDate): Field<IsoDate> {
  const oldest = `${Number(today.slice(0, 4)) - 2}${today.slice(4)}`;
  const votes = new Map<IsoDate, number>();
  const readings: Reading[] = [];
  let misread = false;
  for (const l of lines) {
    if (NOT_PURCHASE_DATE.test(l.text)) continue;
    const found = datesIn(l.text);
    // Two dates on one line is a range ("8/17/2026 - 8/26/2026"): a promotion, not the purchase.
    if (found.length > 1) continue;
    for (const r of found) {
      const ok = r.dates.filter((d) => d <= today && d >= oldest);
      if (!ok.length) { misread = true; continue; }
      readings.push({ dates: ok, fuzzy: r.fuzzy });
      for (const d of ok) votes.set(d, (votes.get(d) ?? 0) + 1 / ok.length);
    }
  }
  // The sort is stable, so on a tie the date met first wins: datesIn lists month-first before
  // day-first, the order North American terminals print.
  const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]).map(([d]) => d);
  if (!ranked.length) return { value: null, sure: false, why: misread ? 'a date on it was misread' : 'no date found', alternatives: [] };
  const best = ranked[0]!;
  const alternatives = ranked.slice(1);
  // Sure when an exact, one-way reading names the top date, no other date reads nearly as
  // often, and nothing on the receipt was misread.
  const plain = readings.some((r) => r.dates.length === 1 && r.dates[0] === best && !r.fuzzy);
  const rival = ranked.length > 1 && votes.get(ranked[1]!)! >= votes.get(best)! * 0.75;
  const why = !plain ? (alternatives.length ? `could be ${[best, ...alternatives].sort().join(' or ')}` : 'part of the date was unclear')
    : rival ? 'two dates printed' : misread ? 'a date on it was misread' : 'read';
  return { value: best, sure: plain && !rival && !misread, why, alternatives };
}

// ── amount charged ──

// A money value needs its decimal point: "$398" is a dropped point as often as a whole amount.
const MONEY = /(?<![\d.,])\$?\s?(\d{1,4})\s?[.,]\s?(\d{2})(?![\d%])/g;
// Lines that state what the card was charged; "a?m?ount" takes "Amount" with its first letters lost.
const TENDER = /master\s?card|visa|amex|credit|debit|a?m?ount\b|tender|card\b|cad\s?\$|purchase/i;
const TOTAL = /\btotal\b/i;
const NOT_TOTAL = /sub\s?-?total|total\s*(tax|number|disc|sav|item|points)|items?\s*sold|saved|savings|points|return\s*amount|change|balance|earn/i;
const TIP = /\btip\b/i;
const cents = (m: RegExpMatchArray) => Number(m[1]) * 100 + Number(m[2]);

/**
 * The amount charged. Each tender line votes 3 for its last money value and each total line 2.
 * Sure when the winner has at least two lines behind it and no rival but a tip explains, on a
 * receipt with one subtotal section.
 */
export function readAmount(lines: OcrLine[]): Field<Cents> & { twoTotals: boolean } {
  const score = new Map<Cents, number>();
  let tip = 0;
  let subtotals = 0;
  let preScanned = false;
  for (const l of lines) {
    if (/sub\s?-?total/i.test(l.text)) subtotals++;
    if (/pre-?\s?scann/i.test(l.text)) preScanned = true;
    // "TIP :$1.50 TOTAL: $22.36": the tip is the value after the word; the rest of the line still votes.
    let text = l.text;
    const tipped = TIP.exec(text);
    if (tipped) {
      const after = text.slice(tipped.index);
      const m = [...after.matchAll(MONEY)][0];
      if (m) {
        tip = Math.max(tip, cents(m));
        text = text.slice(0, tipped.index) + after.slice(m.index! + m[0].length);
      }
    }
    const amounts = [...text.matchAll(MONEY)].map(cents).filter((c) => c > 0);
    if (!amounts.length || NOT_TOTAL.test(text)) continue;
    const weight = TENDER.test(text) ? 3 : TOTAL.test(text) ? 2 : 0;
    if (!weight) continue;
    const c = amounts[amounts.length - 1]!;
    score.set(c, (score.get(c) ?? 0) + weight);
  }
  const twoTotals = subtotals >= 2 || preScanned;
  const ranked = [...score.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  if (!ranked.length) return { value: null, sure: false, why: 'no total found', alternatives: [], twoTotals };
  const top = ranked[0]![1];
  // A tie between the charge and the bill before the tip: the charge is the larger by the tip.
  const tied = ranked.filter((r) => r[1] === top).map((r) => r[0]).sort((a, b) => b - a);
  const best = tied[0]!;
  const tipExplains = tied.length > 1 && tip > 0 && tied.slice(1).every((t) => Math.abs(best - t - tip) <= 1);
  const confirmed = top >= 4;
  const agreed = tied.length === 1 || tipExplains;
  const why = twoTotals ? 'two subtotals' : !confirmed ? 'seen once' : !agreed ? 'totals disagree' : 'read';
  return { value: best, sure: confirmed && agreed && !twoTotals, why, alternatives: ranked.map((r) => r[0]).filter((c) => c !== best), twoTotals };
}

/**
 * Everything read from one OCR pass over a receipt.
 * @param cards The owner's stored card endings.
 * @param today Dates after this, or more than two years before, are misreads.
 */
export function readReceipt(lines: OcrLine[], cards: string[], today: IsoDate): ReceiptRead {
  const { twoTotals, ...amount } = readAmount(lines);
  return { card: readCard(lines, cards), date: readDate(lines, today), amount, twoTotals };
}

/** One field from several readings: agreeing ones keep the surest, disagreeing ones are unsure. */
function mergeField<T>(fields: Field<T>[]): Field<T> {
  const found = fields.filter((f) => f.value !== null);
  if (!found.length) return fields[0]!;
  const key = (v: T | null) => JSON.stringify(v);
  if (new Set(found.map((f) => key(f.value))).size === 1) return found.find((f) => f.sure) ?? found[0]!;
  const pick = found.find((f) => f.sure) ?? found[0]!;
  const others = [...new Map(found.filter((f) => key(f.value) !== key(pick.value)).map((f) => [key(f.value), f.value!])).values()];
  return { ...pick, sure: false, why: 'the two readings disagree', alternatives: others };
}

/**
 * One answer from several readings of the same receipt (the photo as taken, and cropped to the
 * paper). Needs at least one reading.
 */
export function mergeReads(reads: ReceiptRead[]): ReceiptRead {
  return {
    card: mergeField(reads.map((r) => r.card)),
    date: mergeField(reads.map((r) => r.date)),
    amount: mergeField(reads.map((r) => r.amount)),
    twoTotals: reads.some((r) => r.twoTotals),
  };
}
