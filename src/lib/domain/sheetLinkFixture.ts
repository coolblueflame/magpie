/** Synthetic year tabs as the sheet's script reports them; placeholder names only. */
import type { TabState } from '../sheetlink/protocol';
import { SHEET_HEADER } from './sheetFixture';

export const LINK_HEADER = [...SHEET_HEADER, 'Magpie ID'];
export const ID_COL = LINK_HEADER.length - 1;

/** A display-value row: When, Me Paid, Them Paid, T's %, Where, What, then blanks up to the ID column. */
export function cells(when: string, mePaid: string, themPaid: string, pct: string, where: string, what: string, id = ''): string[] {
  const row = Array<string>(LINK_HEADER.length).fill('');
  [row[0], row[1], row[2], row[3], row[4], row[5]] = [when, mePaid, themPaid, pct, where, what];
  row[ID_COL] = id;
  return row;
}

export const CARRY_OVER = cells('Jan 1, 2026', '$0.00', '$211.75', '0', 'Carry-over from 2025', '');

/** Every non-empty cell but the ID, as though someone typed it: fixtures hold no formulas. */
export function typedCols(row: string[]): number[] {
  return row.flatMap((v, c) => (v && c !== ID_COL ? [c] : []));
}

/** A tab whose row 2 is the carry-over and whose data rows follow from row 3. */
export function tab(year: string, rows: string[][], opts: { exists?: boolean } = {}): TabState {
  if (opts.exists === false) return { year, exists: false, header: [], idCol: -1, rows: [] };
  const all = [CARRY_OVER, ...rows];
  return {
    year, exists: true, header: LINK_HEADER, idCol: ID_COL,
    rows: all.map((c, i) => ({ row: i + 2, id: c[ID_COL] ?? '', cells: c, typed: typedCols(c) })),
  };
}
