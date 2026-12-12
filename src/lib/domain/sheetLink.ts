/**
 * The live link to the shared expense sheet (design D§4). Pure functions over the
 * year tabs the sheet's script reports (`src/lib/sheetlink/protocol.ts`): reading
 * rows, the cells Magpie writes for its own rows, and a hash that is identical
 * whether computed from what Magpie would write or from what the sheet displays,
 * so "the sheet still holds what Magpie wrote" is one string comparison.
 */
import type { CellValue, TabState } from '../sheetlink/protocol';
import { isSheetHeader, money, parseDate, type SheetColumns, type SheetRow } from './sheet';
import type { Cents, IsoDate, Transaction } from './types';
import { fnv1a } from './ynab';

/** One dated row of a year tab, in the user's terms (mine, theirs, the partner's percent). */
export interface LinkedSheetRow extends Omit<SheetRow, 'key'> {
  /** The row's Magpie ID; '' when unstamped or a repeat of an ID already seen above it. */
  id: string;
  year: string;
  /** 1-based sheet row. */
  row: number;
  /** `cellsHash` of the row as displayed; also the content key the CSV import used. */
  hash: string;
  carryOver: boolean;
}

/** The values a row is compared by, normalised: cents, ISO date, the partner's percent, trimmed text. */
export interface RowContent {
  date: IsoDate; mine: Cents; theirs: Cents; percent: number; where: string; what: string;
}

/** Equal for equal content, however it was formatted. The same tuple `parseSheet` keys rows by. */
export function cellsHash(c: RowContent): string {
  return fnv1a([c.date, c.mine, c.theirs, c.percent, c.where.trim(), c.what.trim()].join('|'));
}

/**
 * The dated rows of one tab, row 2 down (the carry-over row is returned flagged, so callers
 * can ignore it explicitly). A repeated ID (a row copied by hand) keeps its ID on the first
 * occurrence only; later ones read as unstamped and are listed in `duplicateIds`.
 */
export function readTab(tab: TabState, mineFirst: boolean): { rows: LinkedSheetRow[]; cols: SheetColumns; duplicateIds: string[] } {
  const cols = isSheetHeader(tab.header);
  if (!cols) throw new Error(`The ${tab.year} tab does not look like the shared expense sheet.`);
  const rows: LinkedSheetRow[] = [];
  const seen = new Set<string>();
  const duplicateIds: string[] = [];
  for (const r of tab.rows) {
    const date = parseDate((r.cells[cols.date] ?? '').trim());
    if (!date) continue;
    let id = r.id;
    if (id && seen.has(id)) { duplicateIds.push(id); id = ''; }
    if (id) seen.add(id);
    const first = money(r.cells[cols.paid[0]]);
    const second = money(r.cells[cols.paid[1]]);
    const pctRaw = parseFloat((r.cells[cols.percent] ?? '').replace('%', '').trim() || '0');
    const secondPct = Number.isFinite(pctRaw) ? pctRaw : 0;
    const where = (r.cells[cols.where] ?? '').trim();
    const what = (r.cells[cols.what] ?? '').trim();
    const content: RowContent = {
      date, mine: mineFirst ? first : second, theirs: mineFirst ? second : first,
      percent: mineFirst ? secondPct : 100 - secondPct, where, what,
    };
    rows.push({ ...content, id, year: tab.year, row: r.row, hash: cellsHash(content), carryOver: /carry.?over/i.test(where) });
  }
  return { rows, cols, duplicateIds };
}

/** The content Magpie writes for a transaction it owns: the user paid the bank amount, the partner nothing. */
export function contentFor(tx: Transaction, percent: number, payeeName: string, categoryName: string): RowContent {
  return { date: tx.date, mine: -tx.amount, theirs: 0, percent, where: payeeName.trim(), what: categoryName.trim() };
}

/**
 * The cells for a Magpie-owned row (D§4.5). Money goes as dollars, which the script writes as
 * given; spending is positive and a refund negative. The percent column holds the second
 * named person's share, so it flips when the user is named second.
 */
export function cellsFor(tx: Transaction, percent: number, payeeName: string, categoryName: string, cols: SheetColumns, mineFirst: boolean): [number, CellValue][] {
  const c = contentFor(tx, percent, payeeName, categoryName);
  const [mineCol, theirsCol] = mineFirst ? cols.paid : [cols.paid[1], cols.paid[0]];
  return [
    [cols.date, { date: c.date }],
    ...([[mineCol, c.mine / 100], [theirsCol, c.theirs / 100]] as [number, CellValue][]).sort((a, b) => a[0] - b[0]),
    [cols.percent, mineFirst ? c.percent : 100 - c.percent],
    [cols.where, c.where],
    [cols.what, c.what],
  ];
}
