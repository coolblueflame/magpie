/**
 * The payee a receipt photo is from, suggested from the payees Magpie already knows. The store's
 * name is usually printed at the top, often as a logo OCR cannot read, so the header is compared
 * with each payee's name, its bank descriptors, and the header lines remembered from receipts
 * saved to it before. A payee is never invented from OCR text: a garbled name would become a
 * junk payee. As with the other fields, a confident wrong payee is the failure to avoid.
 */
import type { Field, OcrLine } from './receiptText';

/** What readPayee needs of one payee. */
export interface PayeeHint {
  id: string;
  name: string;
  /** Normalised bank descriptors that resolve to the payee. */
  aliases: string[];
  /** Header lines remembered from its receipts, as receiptKeys gives them. */
  learned: string[];
  /** How many rows use it; breaks ties. */
  uses: number;
}

/** The longest header looked at when no price is read. */
const HEADER_MAX = 15;
/** A price: digits, a decimal point or comma, two digits, and not more digits (a phone number's groups). */
const PRICE = /(?<![\d.])\d+[.,]\d\d(?![\d.])/;

/** Words that say nothing about which store printed a receipt. */
const STOP = new Set([
  'the', 'and', 'for', 'you', 'your', 'our', 'inc', 'ltd', 'com', 'www', 'store', 'sale', 'sales', 'purchase',
  'transaction', 'record', 'receipt', 'total', 'subtotal', 'welcome', 'thank', 'thanks', 'customer', 'copy',
  'approved', 'card', 'debit', 'credit', 'visa', 'mastercard', 'interac', 'member', 'tel', 'phone', 'fax',
  'ave', 'avenue', 'drive', 'street', 'road', 'blvd', 'west', 'east', 'north', 'south', 'gst', 'hst', 'pst',
  'type', 'trans', 'date', 'time', 'cashier', 'register', 'pos', 'restaurant', 'server', 'table', 'guest',
  'order', 'employee', 'clerk', 'operator', 'check', 'take', 'out',
  'saskatoon', 'toronto', 'regina', 'vancouver', 'calgary', 'montreal', 'edmonton', 'winnipeg', 'ottawa', 'halifax',
  'canada', 'canadian', 'alberta', 'saskatchewan', 'manitoba', 'ontario', 'quebec', 'british', 'columbia',
  'nova', 'scotia', 'brunswick', 'newfoundland', 'labrador', 'prince', 'edward', 'island', 'yukon', 'nunavut',
]);
/**
 * A payee name's first word this long, printed exactly, is distinctive enough to suggest it with a
 * warning. Only the name's own first word: bank descriptors end in town names.
 */
const DISTINCTIVE = 6;
/** The most payees a warning names. */
const NAMED = 3;

/**
 * The identifying words of a line: letter words of three or more letters and numbers of three to
 * six digits (store numbers, street numbers, phone groups), minus STOP and years. A word that is
 * mostly letters has OCR's digit-for-letter swaps put back ("C0RNER"); one that is mostly digits
 * loses its letters ("W152").
 */
function wordsOf(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    const letters = raw.replace(/[^a-z]/g, '').length;
    const w = letters * 2 >= raw.length
      ? raw.replace(/0/g, 'o').replace(/1/g, 'l').replace(/5/g, 's').replace(/8/g, 'b')
      : raw.replace(/[a-z]/g, '');
    const ok = /^[a-z]+$/.test(w) ? w.length >= 3 && !STOP.has(w) : w.length >= 3 && w.length <= 6 && !/^(19|20)\d\d$/.test(w);
    if (ok) out.push(w);
  }
  return out;
}

/** Letters only, lower case: how a name glued to stray marks is found ("Wcornergrocer"). */
const lettersOf = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');

/** Ratcliff/Obershelp similarity of two short words, as difflib's ratio. */
function ratio(a: string, b: string): number {
  const matches = (x: string, y: string): number => {
    let best = 0, bi = 0, bj = 0;
    for (let i = 0; i < x.length; i++) {
      for (let j = 0; j < y.length; j++) {
        let k = 0;
        while (i + k < x.length && j + k < y.length && x[i + k] === y[j + k]) k++;
        if (k > best) { best = k; bi = i; bj = j; }
      }
    }
    return best ? best + matches(x.slice(0, bi), y.slice(0, bj)) + matches(x.slice(bi + best), y.slice(bj + best)) : 0;
  };
  return a.length + b.length ? (2 * matches(a, b)) / (a.length + b.length) : 1;
}

/**
 * The lines printed above the first price: store name, address, phone, store number.
 * @returns At most HEADER_MAX lines' text.
 */
export function receiptHeader(lines: OcrLine[]): string[] {
  const out: string[] = [];
  for (const l of lines) {
    if (PRICE.test(l.text) || out.length >= HEADER_MAX) break;
    out.push(l.text);
  }
  return out;
}

/**
 * The header lines worth remembering on a payee, as keys of their identifying words: a line
 * needs two such words, or one of six letters or more, so stray marks and lone short words
 * ("SALE", "Gar") are left out.
 */
export function receiptKeys(header: string[]): string[] {
  const keys: string[] = [];
  for (const line of header) {
    const words = [...new Set(wordsOf(line))];
    if (words.length >= 2 || (words.length === 1 && words[0]!.length >= 6)) keys.push(words.join(' '));
  }
  return [...new Set(keys)];
}

/** How well the header names one payee: strong hits (all of a name's words, or a remembered line), and the line behind a weak one. */
interface Score { hint: PayeeHint; strong: number; weakLine: string | null }

function score(hint: PayeeHint, header: string[], headerWords: Set<string>): Score {
  let strong = 0;
  let weakLine: string | null = null;
  const first = wordsOf(hint.name)[0];
  const lead = first && first.length >= DISTINCTIVE && /^[a-z]+$/.test(first) ? first : null;
  for (const name of [hint.name, ...hint.aliases]) {
    const words = [...new Set(wordsOf(name))];
    if (!words.length) continue;
    if (words.every((w) => headerWords.has(w))) { strong++; continue; }
    if (weakLine) continue;
    const glued = lettersOf(name);
    // Weak: most of a three-word name, a name run into other letters, the name's long first word,
    // or every word within a letter of one on a line, at least one of them exact or long. A
    // fuzzy match also needs the lengths within a letter, or "HEAT" would read as "Hearth".
    const most = words.length >= 3 && words.filter((w) => headerWords.has(w)).length * 3 >= words.length * 2;
    const close = (w: string, x: string) => x === w || (w.length >= 5 && Math.abs(w.length - x.length) <= 1 && ratio(w, x) >= 0.8);
    for (const line of header) {
      const lineWords = wordsOf(line);
      const near = words.every((w) => lineWords.some((x) => close(w, x)))
        && (words.some((w) => lineWords.includes(w)) || words.some((w) => w.length >= 7));
      const inLine = glued.length >= 5 && lettersOf(line).includes(glued);
      const long = !!lead && lineWords.includes(lead);
      if (near || inLine || long || (most && words.some((w) => lineWords.includes(w)))) { weakLine = line.trim(); break; }
    }
  }
  for (const key of hint.learned) if (key.split(' ').every((w) => headerWords.has(w))) strong++;
  return { hint, strong, weakLine };
}

/**
 * The payee a receipt's header names.
 * @param header The receipt's header lines (receiptHeader), from one or more readings.
 * @param payees The payees to choose from; deleted ones left out by the caller.
 * @returns A payee id. Sure only when one payee has a strong hit and no other has one.
 */
export function readPayee(header: string[], payees: PayeeHint[]): Field<string> {
  const headerWords = new Set(header.flatMap(wordsOf));
  const scored = payees.map((p) => score(p, header, headerWords)).filter((s) => s.strong || s.weakLine)
    .sort((a, b) => b.strong - a.strong || Number(!!b.weakLine) - Number(!!a.weakLine) || b.hint.uses - a.hint.uses);
  const best = scored[0];
  if (!best) return { value: null, sure: false, why: 'no store name found', alternatives: [] };
  const rivals = scored.slice(1).filter((s) => (best.strong ? s.strong > 0 : true));
  const names = [best, ...rivals].map((s) => s.hint.name).sort();
  const listed = names.length > NAMED ? [...names.slice(0, NAMED), 'another'] : names;
  const why = rivals.length && best.strong
    ? `could be ${listed.slice(0, -1).join(', ')} or ${listed.at(-1)}`
    : best.strong ? 'read' : `read as "${best.weakLine!.slice(0, 40)}"`;
  return { value: best.hint.id, sure: best.strong > 0 && !rivals.length, why, alternatives: rivals.map((s) => s.hint.id) };
}

/** The most header lines remembered on one payee: enough for a few branches of a chain. */
export const REMEMBERED_MAX = 40;

/**
 * A payee's remembered header lines after another receipt: the old ones, then the new, each
 * once; a line seen again counts as new, and only the newest `max` are kept.
 */
export function rememberKeys(have: string[], add: string[], max = REMEMBERED_MAX): string[] {
  const added = new Set(add);
  return [...have.filter((k) => !added.has(k)), ...added].slice(-max);
}
