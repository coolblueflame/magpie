/**
 * A broker's activity export (one row per deposit, trade, dividend, fee…) as import candidates,
 * keyed by its header, never by institution. Cash rows book their net amount; buys and sells
 * book nothing and say what was traded, since the account tracks a CAD total and a trade only
 * swaps cash for holdings. US-dollar cash rows are converted at the Bank of Canada's rate for
 * their date. What the holdings gained or lost is squared by the value the owner types.
 */
import { addDays } from './month';
import { parseDateWith, detectDateFormat } from './csvImport';
import type { ImportCandidate } from './importPlan';
import { parseCents } from './money';
import { fnv1a } from './ynab';
import type { Cents, IsoDate } from './types';

const COLUMNS = {
  date: 'transaction date', action: 'action', symbol: 'symbol', description: 'description', quantity: 'quantity',
  price: 'price', net: 'net amount', currency: 'currency', account: 'account #', activity: 'activity type', accountType: 'account type',
} as const;
type Column = keyof typeof COLUMNS;
const REQUIRED: Column[] = ['date', 'action', 'net', 'currency'];

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** True for the activity export's header row: it names the date, action, net amount and currency. */
export function isActivityHeader(header: string[]): boolean {
  const names = new Set(header.map(norm));
  return REQUIRED.every((c) => names.has(COLUMNS[c]));
}

interface ActivityRow { line: number; cells: Record<Column, string> }

/** The choice standing for rows with no Account # in a file whose other rows have one. */
export const NO_ACCOUNT = '(no Account #)';

/**
 * The data rows under the header, each with its 1-based line in the sheet.
 * @returns null when no row is the activity header.
 */
export function activityRows(rows: string[][]): ActivityRow[] | null {
  const at = rows.findIndex(isActivityHeader);
  if (at < 0) return null;
  const header = rows[at]!.map(norm);
  const col = Object.fromEntries((Object.keys(COLUMNS) as Column[]).map((c) => [c, header.indexOf(COLUMNS[c])])) as Record<Column, number>;
  return rows.slice(at + 1).flatMap((r, i) => {
    if (r.every((c) => !c.trim())) return [];
    const cells = Object.fromEntries((Object.keys(COLUMNS) as Column[]).map((c) => [c, col[c] < 0 ? '' : (r[col[c]] ?? '').trim()])) as Record<Column, string>;
    // A total or a note under the table has no action and no date; it is not activity.
    if (!cells.action && !/\d/.test(cells.date)) return [];
    return [{ line: at + i + 2, cells }];
  });
}

/**
 * Each Account # the file holds, in file order, with NO_ACCOUNT for rows that have none when
 * others do. A file with no Account # at all lists nothing: all its rows are one account.
 */
export function activityAccounts(rows: string[][]): string[] {
  const all = (activityRows(rows) ?? []).map((r) => r.cells.account);
  if (!all.some(Boolean)) return [];
  return [...new Set(all.map((a) => a || NO_ACCOUNT))];
}

const isUsd = (r: ActivityRow) => /^usd$/i.test(r.cells.currency);
const number = (s: string): number | null => {
  const t = s.replace(/[$,\s]/g, '');
  return t !== '' && Number.isFinite(Number(t)) ? Number(t) : null;
};

/**
 * A trade swaps cash for holdings: its activity type says so, or it names a symbol and a
 * quantity under a buy or sell action.
 */
function isTrade(r: ActivityRow): boolean {
  if (/trade/i.test(r.cells.activity)) return true;
  const qty = number(r.cells.quantity);
  return !!r.cells.symbol && !!qty && /^(buy|sell|bought|sold)/i.test(r.cells.action);
}

/** A stored day count from a plausible year (about 1955 to 2119), not a YYYYMMDD date. */
const isSerial = (s: string) => /^\d+(\.\d+)?$/.test(s) && Number(s) >= 20000 && Number(s) < 80000;

function rowDate(r: ActivityRow, textFormat: string | null, date1904: boolean): IsoDate {
  const s = r.cells.date;
  // Spreadsheet programs store a date as days since 1899-12-30, or since 1904-01-01 in old Mac workbooks.
  if (isSerial(s)) return addDays(date1904 ? '1904-01-01' : '1899-12-30', Math.floor(Number(s)));
  const iso = /^(\d{4}-\d{2}-\d{2})(?:$|[T\s])/.exec(s)?.[1];
  const date = iso ?? (textFormat ? parseDateWith(textFormat, s.split(/\s+\d{1,2}:\d{2}/)[0]!) : null);
  if (!date) throw new Error(`Row ${r.line}: cannot read the date "${s}".`);
  return date;
}

/** Cents from a stored number ("-521", "12.3400000001") or money text ("$1,234.50", "(4.95)"). */
function cents(r: ActivityRow): Cents {
  const s = r.cells.net;
  if (!s) return 0;
  const n = /^-?\d+(\.\d+)?(e-?\d+)?$/i.test(s) ? Math.round(Number(s) * 100) : parseCents(s);
  if (n === null || !Number.isFinite(n)) throw new Error(`Row ${r.line}: cannot read the net amount "${s}".`);
  return n;
}

function money(n: number): string {
  const decimals = (String(n).split('.')[1] ?? '').length;
  return n.toFixed(Math.max(2, Math.min(4, decimals)));
}
const usd = (c: Cents) => `US$${(Math.abs(c) / 100).toFixed(2)}`;

function tradeNote(r: ActivityRow): string {
  const qty = number(r.cells.quantity) ?? 0;
  const sold = /^(sell|sold)/i.test(r.cells.action) || (!/^(buy|bought)/i.test(r.cells.action) && qty < 0);
  const price = number(r.cells.price);
  // Rounded to 8 places so binary float noise (0.30000000000000004) never reaches the note.
  const what = `${sold ? 'Sold' : 'Bought'} ${Number(Math.abs(qty).toFixed(8))} ${r.cells.symbol || r.cells.description}`.trim();
  return price === null ? what : `${what} at ${isUsd(r) ? 'US$' : ''}${money(price)}`;
}

function dateFormatOf(rows: ActivityRow[]): string | null {
  const texts = rows.map((r) => r.cells.date).filter((s) => s && !isSerial(s) && !/^\d{4}-\d{2}-\d{2}/.test(s));
  return detectDateFormat(texts.map((s) => s.split(/\s+\d{1,2}:\d{2}/)[0]!));
}

/**
 * The rate for `date`: that day's, or the latest published before it (a weekend or holiday
 * takes the last business day's).
 * @returns null when no rate in `rates` is on or before `date`.
 */
export function rateOn(rates: Map<IsoDate, number>, date: IsoDate): number | null {
  let best: IsoDate | null = null;
  for (const d of rates.keys()) if (d <= date && (best === null || d > best)) best = d;
  return best === null ? null : rates.get(best)!;
}

function forAccount(rows: string[][], accountNo?: string): ActivityRow[] {
  const all = activityRows(rows);
  if (!all) throw new Error('That spreadsheet is not an activity export Magpie can read.');
  return accountNo ? all.filter((r) => (r.cells.account || NO_ACCOUNT) === accountNo) : all;
}

/**
 * The dates the file's US-dollar cash rows need rates for: from 10 days before the first (so
 * a weekend or holiday finds the business day before) to the last.
 * @returns null when no row needs a rate, so a CAD-only file makes no request.
 */
export function usdRange(rows: string[][], accountNo?: string, date1904 = false): { start: IsoDate; end: IsoDate } | null {
  const list = forAccount(rows, accountNo);
  const format = dateFormatOf(list);
  const dates = list.filter((r) => isUsd(r) && !isTrade(r) && cents(r) !== 0).map((r) => rowDate(r, format, date1904)).sort();
  return dates.length ? { start: addDays(dates[0]!, -10), end: dates[dates.length - 1]! } : null;
}

/**
 * Import candidates for one account's rows.
 * @param opts.accountNo Only rows with this Account #; every row when absent.
 * @param opts.rates USD/CAD rates by date, for US-dollar cash rows.
 * @param opts.date1904 The workbook counts days from 1904 (readXlsxBook says).
 * @throws Error naming the sheet row, for an unreadable date or amount, or a US-dollar cash
 *   row with no rate on or before its date.
 */
export function candidatesFromActivity(rows: string[][], opts: { accountNo?: string; rates?: Map<IsoDate, number>; batchId: string; date1904?: boolean }): ImportCandidate[] {
  const list = forAccount(rows, opts.accountNo);
  const format = dateFormatOf(list);
  const seen = new Map<string, number>();
  return list.map((r) => {
    const date = rowDate(r, format, !!opts.date1904);
    // Built from the named columns, read into one form, so the same row keeps its id when a
    // broker adds or moves columns or stores a date or number differently.
    const num = (v: string) => { const n = number(v); return n === null ? v : String(Number(n.toFixed(8))); };
    const c = r.cells;
    const base = fnv1a([date, c.action, c.symbol, c.description, num(c.quantity), num(c.price), cents(r), c.currency.toUpperCase(), c.account].join('|'));
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    let amount: Cents = 0;
    let memo = '';
    if (isTrade(r)) memo = tradeNote(r);
    else {
      amount = cents(r);
      if (isUsd(r) && amount !== 0) {
        const rate = opts.rates ? rateOn(opts.rates, date) : null;
        if (rate === null) throw new Error(`Row ${r.line}: no Bank of Canada rate for ${date}.`);
        memo = `${usd(amount)} at ${rate}`;
        amount = Math.round(amount * rate);
      }
    }
    return { externalId: `inv:${base}:${n}`, date, amount, descriptor: r.cells.description || r.cells.action, memo, source: { kind: 'csv', batchId: opts.batchId } };
  });
}
