import { describe, expect, test } from 'vitest';
import { cellsFor, cellsHash, readTab } from './sheetLink';
import { isSheetHeader } from './sheet';
import { cells, ID_COL, LINK_HEADER, tab } from './sheetLinkFixture';
import type { Transaction } from './types';

const cols = isSheetHeader(LINK_HEADER)!;

function tx(over: Partial<Transaction> = {}): Transaction {
  return {
    id: 't1', updatedAt: 1, deleted: false, accountId: 'card', date: '2026-12-03', memo: '', amount: -2899,
    cleared: 'cleared', status: 'ok', source: { kind: 'ofx', batchId: 'b' },
    shared: { accountId: 'partner', percent: 35 }, lines: [], ...over,
  };
}

describe('readTab', () => {
  test('readTab parses ids, skips the header and carry-over, flags carryOver', () => {
    const t = tab('2026', [
      cells('Dec 3, 2026', '$28.99', '$0.00', '35', 'Grocer', 'Groceries', 'mg_t1'),
      cells('Dec 5, 2026', '$0.00', '$60.00', '35', 'Pet Store', 'Pets', 'sh_a'),
      cells('Dec 6, 2026', '$10.00', '$0.00', '35', 'Hardware', '', ''),
    ]);
    const { rows, duplicateIds } = readTab(t, true);
    expect(duplicateIds).toEqual([]);
    expect(rows.map((r) => [r.id, r.row, r.carryOver])).toEqual([['', 2, true], ['mg_t1', 3, false], ['sh_a', 4, false], ['', 5, false]]);
    expect(rows[1]).toMatchObject({ year: '2026', date: '2026-12-03', mine: 2899, theirs: 0, percent: 35, where: 'Grocer', what: 'Groceries' });
    expect(rows[2]).toMatchObject({ mine: 0, theirs: 6000 });
  });
  test('percent and paid columns follow mineFirst', () => {
    const t = tab('2026', [cells('Dec 3, 2026', '$28.99', '$0.00', '35', 'Grocer', '', 'x')]);
    expect(readTab(t, false).rows[1]).toMatchObject({ mine: 0, theirs: 2899, percent: 65 });
  });
  test('duplicate ids: the second occurrence gets id \'\' and is listed in duplicateIds', () => {
    const t = tab('2026', [
      cells('Dec 3, 2026', '$28.99', '$0.00', '35', 'Grocer', '', 'mg_t1'),
      cells('Dec 3, 2026', '$28.99', '$0.00', '35', 'Grocer', '', 'mg_t1'),
    ]);
    const { rows, duplicateIds } = readTab(t, true);
    expect(rows.map((r) => r.id)).toEqual(['', 'mg_t1', '']);
    expect(duplicateIds).toEqual(['mg_t1']);
  });
  test('a row whose date was cleared is not a row', () => {
    const t = tab('2026', [cells('', '$28.99', '$0.00', '35', 'Grocer', '', 'mg_t1')]);
    expect(readTab(t, true).rows.map((r) => r.id)).toEqual(['']);
  });
});

describe('cellsFor and cellsHash', () => {
  test('cellsFor writes date, the user\'s Paid column per mineFirst, 0 for the partner, percent, payee, category', () => {
    expect(cellsFor(tx(), 35, 'Grocer', 'Groceries', cols, true)).toEqual([
      [0, { date: '2026-12-03' }], [1, 28.99], [2, 0], [3, 35], [4, 'Grocer'], [5, 'Groceries'],
    ]);
    // The user named second: their Paid is the second column and the percent column is the first person's (the user's) share.
    expect(cellsFor(tx(), 35, 'Grocer', 'Groceries', cols, false)).toEqual([
      [0, { date: '2026-12-03' }], [1, 0], [2, 28.99], [3, 65], [4, 'Grocer'], [5, 'Groceries'],
    ]);
  });
  test('a refund writes a negative Paid', () => {
    expect(cellsFor(tx({ amount: 1500 }), 35, 'Grocer', 'Groceries', cols, true)[1]).toEqual([1, -15]);
  });
  test('cellsHash of cellsFor equals the hash readTab computes for the same row read back', () => {
    const written = cellsHash({ date: '2026-12-03', mine: 2899, theirs: 0, percent: 35, where: 'Grocer', what: 'Groceries' });
    const t = tab('2026', [cells('Dec 3, 2026', '$28.99', '$0.00', '35', ' Grocer ', 'Groceries', 'mg_t1')]);
    expect(readTab(t, true).rows[1]!.hash).toBe(written);
    const refund = cellsHash({ date: '2026-12-03', mine: -1500, theirs: 0, percent: 35, where: 'Grocer', what: '' });
    expect(readTab(tab('2026', [cells('Dec 3, 2026', '-$15.00', '$0.00', '35', 'Grocer', '', 'x')]), true).rows[1]!.hash).toBe(refund);
    expect(written).not.toBe(refund);
  });
  test('the ID column constant matches the fixture header', () => {
    expect(LINK_HEADER[ID_COL]).toBe('Magpie ID');
  });
});
