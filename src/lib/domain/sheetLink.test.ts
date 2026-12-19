import { describe, expect, test } from 'vitest';
import { cellsFor, cellsHash, readTab, writesAsHers, writesAsPayment } from './sheetLink';
import { isSheetHeader } from './sheet';
import { autoPayeeId } from './payees';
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
  test('a memo goes after the category, or alone when there is no category', () => {
    expect(cellsFor(tx({ memo: ' chips for movie night ' }), 35, 'Grocer', 'Groceries', cols, true)[5]).toEqual([5, 'Groceries - chips for movie night']);
    expect(cellsFor(tx({ memo: 'chips' }), 35, 'Grocer', '', cols, true)[5]).toEqual([5, 'chips']);
    expect(cellsFor(tx({ memo: '  ' }), 35, 'Grocer', 'Groceries', cols, true)[5]).toEqual([5, 'Groceries']);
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

// ── planner ─────────────────────────────────────────────────────────────────
import { planSheetLink, yearsToRead, type SheetLinkInput, type SheetLinkPlan } from './sheetLink';
import type { Account, Payee, ShareClaim, SheetRowLink } from './types';
import type { SheetOp, TabState } from '../sheetlink/protocol';

const st = { updatedAt: 1, editedAt: 1, deleted: false };
const accounts: Account[] = [
  { ...st, id: 'card', name: 'Card', kind: 'credit', onBudget: true, closed: false, sortOrder: 0, note: '' },
  { ...st, id: 'partner', name: 'Partner', kind: 'person', onBudget: true, closed: false, sortOrder: 1, note: '' },
];
const payees: Payee[] = [{ ...st, id: 'p1', name: 'Grocer', aliases: [], note: '' }];
const INPUT_COLS = [0, 1, 2, 3, 4, 5];

/** A shared card row of $28.99 at 35%, categorised Groceries. */
function sharedTx(over: Partial<Transaction> = {}): Transaction {
  return tx({ id: 't1', payeeId: 'p1', lines: [{ amount: -1884, memo: '', categoryId: 'c1' }, { transferAccountId: 'partner', amount: -1015, memo: '' }], ...over });
}
const magpieLink = (over: Partial<SheetRowLink> = {}): SheetRowLink => ({ ...st, id: 'mg_t1', year: '2026', owner: 'magpie', transactionId: 't1', ...over });
const desiredRow = (id = 'mg_t1', pct = '35') => cells('Dec 3, 2026', '$28.99', '$0.00', pct, 'Grocer', 'Groceries', id);
const hashOf = (c: string[]) => readTab(tab('2026', [c]), true).rows[1]!.hash;

function input(over: Partial<SheetLinkInput> = {}): SheetLinkInput {
  let n = 0;
  return {
    tabs: [tab('2026', [])], mineFirst: true, personAccountId: 'partner', cutoverMonth: '2026-09',
    transactions: [], claims: [], links: [], payees, accountsById: new Map(accounts.map((a) => [a.id, a])),
    payeeName: (id) => payees.find((p) => p.id === id)?.name ?? '', categoryName: (id) => (id === 'c1' ? 'Groceries' : ''),
    now: 1000, ids: () => `id${++n}`, ...over,
  };
}
const opsFor = (p: SheetLinkPlan, year = '2026') => p.changes.find((c) => c.year === year)?.ops ?? [];
const edit = (p: SheetLinkPlan, table: string, id: string) => p.edits.find((e) => e.table === table && e.id === id);

describe('planSheetLink: rows Magpie owns', () => {
  const D = hashOf(desiredRow());
  const wrote = (p: SheetLinkPlan) => edit(p, 'sheetRows', 'mg_t1');
  test('new share upserts and reports what it wrote', () => {
    const p = planSheetLink(input({ transactions: [sharedTx()], links: [magpieLink()] }));
    expect(opsFor(p)).toEqual([
      { op: 'upsert', id: 'mg_t1', cells: cellsFor(sharedTx(), 35, 'Grocer', 'Groceries', cols, true) },
      { op: 'sort', dateCol: 0 },
    ]);
    expect(p.upserted).toEqual({ mg_t1: D });
    expect(p.flags).toEqual([]);
  });
  test('after the write, the row as read back becomes pushed and what was meant becomes wrote', () => {
    const shown = desiredRow('mg_t1');
    shown[4] = 'GROCER';   // the sheet shows it differently from what was written
    const p = planSheetLink(input({ tabs: [tab('2026', [shown])], transactions: [sharedTx()], links: [magpieLink()], justWritten: { mg_t1: D } }));
    expect(p.changes).toEqual([]);
    expect(wrote(p)).toEqual({ table: 'sheetRows', id: 'mg_t1', patch: { pushed: hashOf(shown), wrote: D } });
    // ...and from then on nothing is written again, though the sheet never shows exactly what was meant.
    const next = planSheetLink(input({ tabs: [tab('2026', [shown])], transactions: [sharedTx()], links: [magpieLink({ pushed: hashOf(shown), wrote: D })] }));
    expect(next).toEqual({ changes: [], edits: [], flags: [], upserted: {} });
  });
  test('a row already holding what Magpie wants records both hashes and writes nothing', () => {
    const p = planSheetLink(input({ tabs: [tab('2026', [desiredRow()])], transactions: [sharedTx()], links: [magpieLink()] }));
    expect(p.changes).toEqual([]);
    expect(wrote(p)).toEqual({ table: 'sheetRows', id: 'mg_t1', patch: { pushed: D, wrote: D } });
  });
  test('a row written before memos went to the sheet is rewritten once with its memo; one with no memo is left alone', () => {
    const withMemo = sharedTx({ memo: 'chips' });
    const p = planSheetLink(input({ tabs: [tab('2026', [desiredRow()])], transactions: [withMemo], links: [magpieLink({ pushed: D, wrote: D })] }));
    expect(opsFor(p)).toEqual([
      { op: 'upsert', id: 'mg_t1', cells: cellsFor(withMemo, 35, 'Grocer', 'Groceries', cols, true), expect: expect.any(Array) },
      { op: 'sort', dateCol: 0 },
    ]);
    expect(p.flags).toEqual([]);
    const none = planSheetLink(input({ tabs: [tab('2026', [desiredRow()])], transactions: [sharedTx()], links: [magpieLink({ pushed: D, wrote: D })] }));
    expect(none).toEqual({ changes: [], edits: [], flags: [], upserted: {} });
  });
  test('an edit in Magpie re-upserts; an unchanged transaction does not', () => {
    const same = input({ tabs: [tab('2026', [desiredRow()])], transactions: [sharedTx()], links: [magpieLink({ pushed: D, wrote: D })] });
    expect(planSheetLink(same)).toEqual({ changes: [], edits: [], flags: [], upserted: {} });
    const edited = { ...same, transactions: [sharedTx({ shared: { accountId: 'partner', percent: 50 } })] };
    expect(opsFor(planSheetLink(edited)).map((o) => o.op)).toEqual(['upsert', 'sort']);
  });
  test('changed in the sheet flags and does not write', () => {
    const theirs = desiredRow('mg_t1', '50');
    const p = planSheetLink(input({ tabs: [tab('2026', [theirs])], transactions: [sharedTx()], links: [magpieLink({ pushed: D, wrote: D })] }));
    expect(p.changes).toEqual([]);
    expect(p.flags).toMatchObject([{ kind: 'changedInSheet', rowId: 'mg_t1', transactionId: 't1', sheet: { percent: 50 } }]);
  });
  test('changed in the sheet to exactly what Magpie wants is recorded, not flagged', () => {
    const edited = sharedTx({ shared: { accountId: 'partner', percent: 50 } });
    const p = planSheetLink(input({ tabs: [tab('2026', [desiredRow('mg_t1', '50')])], transactions: [edited], links: [magpieLink({ pushed: D, wrote: D })] }));
    expect(p.flags).toEqual([]);
    expect(p.changes).toEqual([]);
    expect(wrote(p)).toMatchObject({ patch: { pushed: hashOf(desiredRow('mg_t1', '50')) } });
  });
  test('vanished flags', () => {
    const p = planSheetLink(input({ transactions: [sharedTx()], links: [magpieLink({ pushed: 'h', wrote: D })] }));
    expect(p.changes).toEqual([]);
    expect(p.flags).toEqual([{ kind: 'vanished', rowId: 'mg_t1', transactionId: 't1' }]);
  });
  test('un-share clears the row and forgets the hashes but keeps the link', () => {
    const p = planSheetLink(input({ tabs: [tab('2026', [desiredRow()])], transactions: [sharedTx({ shared: undefined })], links: [magpieLink({ pushed: D, wrote: D })] }));
    expect(opsFor(p)).toMatchObject([{ op: 'delete', id: 'mg_t1', clearCols: INPUT_COLS }, { op: 'sort', dateCol: 0 }]);
    expect(wrote(p)).toEqual({ table: 'sheetRows', id: 'mg_t1', patch: { pushed: undefined, wrote: undefined } });
  });
  test('writes to a row Magpie read carry the cells as read, so the script skips a row changed since', () => {
    const shown = desiredRow();
    const cleared = planSheetLink(input({ tabs: [tab('2026', [shown])], transactions: [sharedTx({ shared: undefined })], links: [magpieLink({ pushed: hashOf(shown), wrote: hashOf(shown) })] }));
    expect(opsFor(cleared)[0]).toEqual({ op: 'delete', id: 'mg_t1', clearCols: INPUT_COLS, expect: INPUT_COLS.map((c) => [c, shown[c]]) });
    const edited = planSheetLink(input({ tabs: [tab('2026', [shown])], transactions: [sharedTx({ shared: { accountId: 'partner', percent: 50 } })], links: [magpieLink({ pushed: hashOf(shown), wrote: hashOf(shown) })] }));
    const up = opsFor(edited)[0] as Extract<SheetOp, { op: 'upsert' }>;
    expect(up.expect).toEqual(up.cells.map(([c]) => [c, shown[c]]));
    // A new row has nothing to compare against.
    expect(opsFor(planSheetLink(input({ transactions: [sharedTx()], links: [magpieLink()] })))[0]).not.toHaveProperty('expect');
  });
  test('shared again after an un-share (an undo, a re-share) writes the row again', () => {
    const p = planSheetLink(input({ transactions: [sharedTx()], links: [magpieLink()] }));
    expect(opsFor(p).map((o) => o.op)).toEqual(['upsert', 'sort']);
  });
  test('a deleted transaction clears its row and keeps the link for an undo', () => {
    const p = planSheetLink(input({ tabs: [tab('2026', [desiredRow()])], transactions: [], links: [magpieLink({ pushed: D, wrote: D })] }));
    expect(opsFor(p)[0]).toMatchObject({ op: 'delete', id: 'mg_t1', clearCols: INPUT_COLS });
    expect(wrote(p)).toEqual({ table: 'sheetRows', id: 'mg_t1', patch: { pushed: undefined, wrote: undefined } });
  });
  test('changing the sheet\'s partner account in Settings leaves rows already written alone', () => {
    const p = planSheetLink(input({ personAccountId: 'other', tabs: [tab('2026', [desiredRow()])], transactions: [sharedTx()], links: [magpieLink({ personAccountId: 'partner', pushed: D, wrote: D })] }));
    expect(p.changes).toEqual([]);
    expect(p.edits).toEqual([]);
  });
  test('year move: clear the old row and write the new one; the link moves only once the new row exists', () => {
    const moved = sharedTx({ date: '2027-01-02' });
    const base = { tabs: [tab('2026', [desiredRow()]), tab('2027', [])], transactions: [moved], links: [magpieLink({ pushed: D, wrote: D })] };
    const p = planSheetLink(input(base));
    expect(opsFor(p, '2026')).toMatchObject([{ op: 'delete', id: 'mg_t1', clearCols: INPUT_COLS }, { op: 'sort', dateCol: 0 }]);
    expect(opsFor(p, '2027')).toEqual([{ op: 'upsert', id: 'mg_t1', cells: cellsFor(moved, 35, 'Grocer', 'Groceries', cols, true) }, { op: 'sort', dateCol: 0 }]);
    expect(p.edits).toEqual([]);
    // A failed apply changes nothing locally, so the next cycle plans the same move again.
    expect(planSheetLink(input(base)).changes).toEqual(p.changes);
    const newRow = cells('Jan 2, 2027', '$28.99', '$0.00', '35', 'Grocer', 'Groceries', 'mg_t1');
    const after = planSheetLink(input({ ...base, tabs: [tab('2026', []), tab('2027', [newRow])], justWritten: { mg_t1: p.upserted.mg_t1! } }));
    expect(after.changes).toEqual([]);
    expect(wrote(after)).toEqual({ table: 'sheetRows', id: 'mg_t1', patch: { year: '2027', pushed: readTab(tab('2027', [newRow]), true).rows[1]!.hash, wrote: p.upserted.mg_t1 } });
  });
  test('pending year without a tab: the old row stays and nothing is written', () => {
    const p = planSheetLink(input({ tabs: [tab('2026', [desiredRow()]), tab('2027', [], { exists: false })], transactions: [sharedTx({ date: '2027-01-02' })], links: [magpieLink({ pushed: D, wrote: D })] }));
    expect(p.changes).toEqual([]);
    expect(p.flags).toEqual([{ kind: 'noTab', year: '2027' }]);
  });
  test('a percent named second reads back as the same number it was written as', () => {
    const t = sharedTx({ shared: { accountId: 'partner', percent: 66.7 } });
    const written = cellsFor(t, 66.7, 'Grocer', 'Groceries', cols, false);
    const shown = cells('Dec 3, 2026', '$0.00', '$28.99', String(written.find(([c]) => c === 3)![1]), 'Grocer', 'Groceries', 'mg_t1');
    const p = planSheetLink(input({ mineFirst: false, tabs: [tab('2026', [shown])], transactions: [t], links: [magpieLink()] }));
    expect(p.changes).toEqual([]);
  });
});

describe('planSheetLink: rows the sheet owns', () => {
  const typed = cells('Dec 3, 2026', '$28.99', '$0.00', '35', 'Grocer', 'Groceries', 'sh_a');
  const claim = (over: Partial<ShareClaim> = {}): ShareClaim => ({ ...st, id: 'k1', date: '2026-12-03', total: 2899, paid: 2899, percent: 35, description: 'Grocer', categoryHint: 'Groceries', status: 'open', ...over });

  test('a new hand-typed row becomes an open claim and a sheet link', () => {
    const p = planSheetLink(input({ tabs: [tab('2026', [typed])] }));
    expect(edit(p, 'claims', 'claim_sh_a')).toMatchObject({ create: { date: '2026-12-03', total: 2899, paid: 2899, percent: 35, description: 'Grocer', categoryHint: 'Groceries', status: 'open' } });
    expect(edit(p, 'sheetRows', 'sh_a')).toEqual({ table: 'sheetRows', id: 'sh_a', create: { year: '2026', owner: 'sheet', claimId: 'claim_sh_a', seen: hashOf(typed) } });
  });
  test('legacy claim is adopted by content key', () => {
    const legacy = claim({ id: `claim_${hashOf(typed)}:1` });
    const p = planSheetLink(input({ tabs: [tab('2026', [typed])], claims: [legacy] }));
    expect(p.edits.filter((e) => e.table === 'claims')).toEqual([]);
    expect(edit(p, 'sheetRows', 'sh_a')).toEqual({ table: 'sheetRows', id: 'sh_a', create: { year: '2026', owner: 'sheet', claimId: legacy.id, seen: hashOf(typed) } });
  });
  test('applied simple claim is taken over without a write', () => {
    const p = planSheetLink(input({
      tabs: [tab('2026', [typed])], transactions: [sharedTx({ id: 't9' })], claims: [claim({ status: 'applied', transactionId: 't9' })],
      links: [{ ...st, id: 'sh_a', year: '2026', owner: 'sheet', claimId: 'k1', seen: hashOf(typed) }],
    }));
    expect(p.changes).toEqual([]);
    const desired = hashOf(desiredRow('sh_a'));
    expect(edit(p, 'sheetRows', 'sh_a')).toEqual({ table: 'sheetRows', id: 'sh_a', patch: { owner: 'magpie', transactionId: 't9', personAccountId: 'partner', pushed: hashOf(typed), wrote: desired } });
  });
  test('a taken-over row that differs from the bank row is not rewritten until the transaction changes', () => {
    const typedOwn = cells('Dec 2, 2026', '$28.99', '$0.00', '35', 'grocery run', 'food', 'sh_a');
    const link = { ...st, id: 'sh_a', year: '2026', owner: 'magpie' as const, transactionId: 't9', personAccountId: 'partner', pushed: hashOf(typedOwn), wrote: hashOf(desiredRow('sh_a')) };
    const base = { tabs: [tab('2026', [typedOwn])], claims: [claim({ status: 'applied', transactionId: 't9' })], links: [link] };
    expect(planSheetLink(input({ ...base, transactions: [sharedTx({ id: 't9' })] })).changes).toEqual([]);
    expect(opsFor(planSheetLink(input({ ...base, transactions: [sharedTx({ id: 't9', shared: { accountId: 'partner', percent: 50 } })] }))).map((o) => o.op)).toEqual(['upsert', 'sort']);
  });
  test('both-paid row edited in sheet re-derives and marks new', () => {
    const before = cells('Dec 3, 2026', '$40.00', '$60.00', '35', 'Hardware', '', 'sh_b');
    const after = cells('Dec 3, 2026', '$40.00', '$60.00', '50', 'Hardware', '', 'sh_b');
    const t = tx({ id: 't5', amount: -4000, shared: { accountId: 'partner', percent: 35, total: 10000 }, lines: [{ amount: -6500, memo: '', categoryId: 'c1' }, { transferAccountId: 'partner', amount: 2500, memo: '' }] });
    const p = planSheetLink(input({
      tabs: [tab('2026', [after])], transactions: [t], claims: [claim({ id: 'k2', total: 10000, paid: 4000, status: 'applied', transactionId: 't5' })],
      links: [{ ...st, id: 'sh_b', year: '2026', owner: 'sheet', claimId: 'k2', transactionId: 't5', seen: hashOf(before) }],
    }));
    expect(edit(p, 'transactions', 't5')).toEqual({ table: 'transactions', id: 't5', patch: {
      lines: [{ amount: -5000, memo: '', categoryId: 'c1' }, { transferAccountId: 'partner', amount: 1000, memo: '' }],
      shared: { accountId: 'partner', percent: 50, total: 10000 }, status: 'new' } });
    expect(edit(p, 'claims', 'k2')).toMatchObject({ patch: { percent: 50 } });
    expect(edit(p, 'sheetRows', 'sh_b')).toEqual({ table: 'sheetRows', id: 'sh_b', patch: { seen: hashOf(after) } });
  });
  test('a re-derived or re-read row keeps its tax, scaled to the new amount', () => {
    const before = cells('Dec 3, 2026', '$40.00', '$60.00', '35', 'Hardware', '', 'sh_b');
    const after = cells('Dec 3, 2026', '$40.00', '$60.00', '50', 'Hardware', '', 'sh_b');
    const t = tx({ id: 't5', amount: -4000, shared: { accountId: 'partner', percent: 35, total: 10000 }, lines: [{ amount: -6500, memo: '', categoryId: 'c1', tax: { gst: 325, pst: 390 } }, { transferAccountId: 'partner', amount: 2500, memo: '' }] });
    const p = planSheetLink(input({
      tabs: [tab('2026', [after])], transactions: [t], claims: [claim({ id: 'k2', total: 10000, paid: 4000, status: 'applied', transactionId: 't5' })],
      links: [{ ...st, id: 'sh_b', year: '2026', owner: 'sheet', claimId: 'k2', transactionId: 't5', seen: hashOf(before) }],
    }));
    expect(((edit(p, 'transactions', 't5') as { patch: Partial<Transaction> }).patch).lines![0]!.tax).toEqual({ gst: 250, pst: 300 });
    const pb = cells('Dec 5, 2026', '$0.00', '$60.00', '35', 'Pet Store', 'Pets', 'sh_p');
    const pa = cells('Dec 6, 2026', '$0.00', '$80.00', '35', 'Pet Store', 'Pets', 'sh_p');
    const old = tx({ id: 't8', accountId: 'partner', date: '2026-12-05', amount: -3900, status: 'ok', shared: undefined, lines: [{ amount: -3900, memo: '', categoryId: 'c9', tax: { gst: 195, pst: 0 } }] });
    const q = planSheetLink(input({ tabs: [tab('2026', [pa])], transactions: [old], links: [{ ...st, id: 'sh_p', year: '2026', owner: 'sheet', transactionId: 't8', seen: hashOf(pb) }] }));
    expect(((edit(q, 'transactions', 't8') as { patch: Partial<Transaction> }).patch).lines![0]!.tax).toEqual({ gst: 260, pst: 0 });
  });
  test('both-paid row un-shared in Magpie flags stillInSheet', () => {
    const row = cells('Dec 3, 2026', '$40.00', '$60.00', '35', 'Hardware', '', 'sh_b');
    const p = planSheetLink(input({
      tabs: [tab('2026', [row])], transactions: [tx({ id: 't5', amount: -4000, shared: undefined })], claims: [claim({ id: 'k2', total: 10000, paid: 4000, status: 'applied', transactionId: 't5' })],
      links: [{ ...st, id: 'sh_b', year: '2026', owner: 'sheet', claimId: 'k2', transactionId: 't5', seen: hashOf(row) }],
    }));
    expect(p.flags).toMatchObject([{ kind: 'stillInSheet', rowId: 'sh_b' }]);
    expect(p.changes).toEqual([]);
  });
  test('possible duplicate flagged', () => {
    const p = planSheetLink(input({
      tabs: [tab('2026', [desiredRow(), cells('Dec 3, 2026', '$28.99', '$0.00', '35', 'Grocer', '', 'sh_c')])],
      transactions: [sharedTx()], links: [magpieLink({ pushed: hashOf(desiredRow()) })],
    }));
    expect(p.flags).toEqual([{ kind: 'possibleDuplicate', rowId: 'sh_c', claimId: 'claim_sh_c', transactionId: 't1' }]);
  });
  test('a new claim matching an unshared bank row is applied', () => {
    const card = tx({ id: 't7', shared: undefined, payeeId: 'p1', lines: [{ amount: -2899, memo: '', categoryId: 'c1' }] });
    const p = planSheetLink(input({ tabs: [tab('2026', [typed])], transactions: [card] }));
    expect(edit(p, 'transactions', 't7')).toMatchObject({ patch: { shared: { accountId: 'partner', percent: 35, total: 2899 } } });
    expect(edit(p, 'claims', 'claim_sh_a')).toMatchObject({ create: { status: 'applied', transactionId: 't7' } });
  });
  test('partner row added', () => {
    const row = cells('Dec 5, 2026', '$0.00', '$60.00', '35', 'Pet Store', 'Pets', 'sh_p');
    const p = planSheetLink(input({ tabs: [tab('2026', [row])] }));
    const created = p.edits.find((e) => e.table === 'transactions' && 'create' in e)!;
    expect(created).toMatchObject({ create: { accountId: 'partner', date: '2026-12-05', amount: -3900, externalId: 'sheet:sh_p', memo: 'Pets', status: 'new', receipt: { total: 6000, percent: 35 } } });
    expect(edit(p, 'sheetRows', 'sh_p')).toEqual({ table: 'sheetRows', id: 'sh_p', create: { year: '2026', owner: 'sheet', transactionId: created.id, seen: hashOf(row) } });
  });
  test('two devices that import the same partner row create the same transaction and payee ids', () => {
    const row = cells('Dec 5, 2026', '$0.00', '$60.00', '35', 'Pet Store', 'Pets', 'sh_p');
    const creates = (prefix: string) => {
      let n = 0;
      return planSheetLink(input({ tabs: [tab('2026', [row])], ids: () => `${prefix}${++n}` })).edits.filter((e) => 'create' in e).map((e) => `${e.table}:${e.id}`).sort();
    };
    expect(creates('deviceA_')).toEqual(creates('deviceB_'));
    expect(creates('deviceA_')).toContain('transactions:sheet_sh_p');
    // The id every background writer gives a payee it creates, so the interest sweep or a price
    // update naming the same payee writes the same row.
    expect(creates('deviceA_')).toContain(`payees:${autoPayeeId('Pet Store')}`);
  });
  test('legacy partner row is adopted by content key', () => {
    const row = cells('Dec 5, 2026', '$0.00', '$60.00', '35', 'Pet Store', 'Pets', 'sh_p');
    const old = tx({ id: 't8', accountId: 'partner', date: '2026-12-05', amount: -3900, externalId: `sheet:${hashOf(row)}:1`, shared: undefined, lines: [{ amount: -3900, memo: '' }] });
    const p = planSheetLink(input({ tabs: [tab('2026', [row])], transactions: [old] }));
    expect(p.edits).toEqual([{ table: 'sheetRows', id: 'sh_p', create: { year: '2026', owner: 'sheet', transactionId: 't8', seen: hashOf(row) } }]);
  });
  test('partner row edited updates and marks new', () => {
    const before = cells('Dec 5, 2026', '$0.00', '$60.00', '35', 'Pet Store', 'Pets', 'sh_p');
    const after = cells('Dec 6, 2026', '$0.00', '$80.00', '35', 'Pet Store', 'Pets', 'sh_p');
    const old = tx({ id: 't8', accountId: 'partner', date: '2026-12-05', amount: -3900, status: 'ok', shared: undefined, lines: [{ amount: -3900, memo: '', categoryId: 'c9' }] });
    const p = planSheetLink(input({ tabs: [tab('2026', [after])], transactions: [old], links: [{ ...st, id: 'sh_p', year: '2026', owner: 'sheet', transactionId: 't8', seen: hashOf(before) }] }));
    expect(edit(p, 'transactions', 't8')).toEqual({ table: 'transactions', id: 't8', patch: { date: '2026-12-06', amount: -5200, lines: [{ amount: -5200, memo: '', categoryId: 'c9' }], status: 'new', receipt: { total: 8000, percent: 35 } } });
    expect(edit(p, 'sheetRows', 'sh_p')).toEqual({ table: 'sheetRows', id: 'sh_p', patch: { seen: hashOf(after) } });
  });
  test('an unchanged partner row records its total and percent on the transaction once, then plans nothing', () => {
    const row = cells('Dec 5, 2026', '$0.00', '$60.00', '35', 'Pet Store', 'Pets', 'sh_p');
    const old = tx({ id: 't8', accountId: 'partner', date: '2026-12-05', amount: -3900, status: 'ok', shared: undefined, lines: [{ amount: -3900, memo: '', categoryId: 'c9' }] });
    const link: SheetRowLink = { ...st, id: 'sh_p', year: '2026', owner: 'sheet', transactionId: 't8', seen: hashOf(row) };
    const first = planSheetLink(input({ tabs: [tab('2026', [row])], transactions: [old], links: [link] }));
    expect(first.edits).toEqual([{ table: 'transactions', id: 't8', patch: { receipt: { total: 6000, percent: 35 } } }]);
    const again = planSheetLink(input({ tabs: [tab('2026', [row])], transactions: [{ ...old, receipt: { total: 6000, percent: 35 } }], links: [link] }));
    expect(again.edits).toEqual([]);
  });
  describe('a receipt merged into a partner row', () => {
    const before = cells('Dec 5, 2026', '$0.00', '$60.00', '35', 'Pet Store', 'Pets', 'sh_p');
    const written = cells('Dec 5, 2026', '$0.00', '$80.00', '50', 'Pet Store', 'Pets', 'sh_p');
    // What the merge left: the user's share of the new total, split as typed.
    const merged = tx({ id: 't8', accountId: 'partner', date: '2026-12-05', amount: -4000, status: 'ok', shared: undefined,
      lines: [{ amount: -3000, memo: '', categoryId: 'c1' }, { amount: -1000, memo: '', categoryId: 'c9' }] });
    const wanting = (seen: string[], over: Partial<SheetRowLink> = {}): SheetRowLink =>
      ({ ...st, id: 'sh_p', year: '2026', owner: 'sheet', transactionId: 't8', seen: hashOf(seen), want: { total: 8000, percent: 50 }, ...over });

    test('writes the new total and percent to the row once, only if it still shows what was read', () => {
      const p = planSheetLink(input({ tabs: [tab('2026', [before])], transactions: [merged], links: [wanting(before)] }));
      expect(opsFor(p)).toEqual([{ op: 'upsert', id: 'sh_p', cells: [[2, 80], [3, 50]], expect: INPUT_COLS.map((c) => [c, before[c]]) }]);
      expect(p.upserted).toEqual({ sh_p: hashOf(written) });
      expect(p.edits).toEqual([]);
    });
    test('with the user named second, the partner paid the first column and the percent flips', () => {
      const flipped = cells('Dec 5, 2026', '$60.00', '$0.00', '65', 'Pet Store', 'Pets', 'sh_p');
      const seen = readTab(tab('2026', [flipped]), false).rows[1]!.hash;
      const p = planSheetLink(input({ mineFirst: false, tabs: [tab('2026', [flipped])], transactions: [merged], links: [wanting(flipped, { seen, want: { total: 8000, percent: 30 } })] }));
      expect(opsFor(p)).toEqual([{ op: 'upsert', id: 'sh_p', cells: [[1, 80], [3, 70]], expect: INPUT_COLS.map((c) => [c, flipped[c]]) }]);
    });
    test('once written, the row is the new baseline and the merged split stays', () => {
      const p = planSheetLink(input({ tabs: [tab('2026', [written])], transactions: [merged], links: [wanting(before)], justWritten: { sh_p: hashOf(written) } }));
      expect(opsFor(p)).toEqual([]);
      expect(p.edits).toEqual([{ table: 'sheetRows', id: 'sh_p', patch: { seen: hashOf(written), want: undefined } }]);
    });
    test('a row the partner changed first keeps their edit: the merge is dropped and the row updates as any sheet edit does', () => {
      const theirs = cells('Dec 6, 2026', '$0.00', '$70.00', '35', 'Pet Store', 'Pets', 'sh_p');
      const p = planSheetLink(input({ tabs: [tab('2026', [theirs])], transactions: [merged], links: [wanting(before)] }));
      expect(opsFor(p)).toEqual([]);
      expect(edit(p, 'transactions', 't8')).toEqual({ table: 'transactions', id: 't8', patch: { date: '2026-12-06', amount: -4550, lines: [{ amount: -4550, memo: '', categoryId: 'c1' }], status: 'new', receipt: { total: 7000, percent: 35 } } });
      expect(p.edits.filter((e) => e.table === 'sheetRows')).toEqual([{ table: 'sheetRows', id: 'sh_p', patch: { want: undefined } }, { table: 'sheetRows', id: 'sh_p', patch: { seen: hashOf(theirs) } }]);
    });
    test('a merge the sheet already shows, seen without this cycle\'s write (a lost reply, another device), is adopted and the merged lines stay', () => {
      const p = planSheetLink(input({ tabs: [tab('2026', [written])], transactions: [merged], links: [wanting(before)] }));
      expect(opsFor(p)).toEqual([]);
      expect(p.edits).toEqual([{ table: 'sheetRows', id: 'sh_p', patch: { seen: hashOf(written), want: undefined } }]);
    });
    test('a fractional percent with the user named second is recognised when it reads back', () => {
      const flipped = cells('Dec 5, 2026', '$60.00', '$0.00', '65', 'Pet Store', 'Pets', 'sh_p');
      const back = cells('Dec 5, 2026', '$80.00', '$0.00', '87.9', 'Pet Store', 'Pets', 'sh_p');
      const read = (c: string[]) => readTab(tab('2026', [c]), false).rows[1]!.hash;
      const p = planSheetLink(input({ mineFirst: false, tabs: [tab('2026', [back])], transactions: [merged], links: [wanting(flipped, { seen: read(flipped), want: { total: 8000, percent: 12.1 } })] }));
      expect(p.edits).toEqual([{ table: 'sheetRows', id: 'sh_p', patch: { seen: read(back), want: undefined } }]);
    });
    test('a percent cell typed with a % sign is written as a fraction, which the sheet shows as a percent', () => {
      const typed = cells('Dec 5, 2026', '$0.00', '$60.00', '35%', 'Pet Store', 'Pets', 'sh_p');
      const p = planSheetLink(input({ tabs: [tab('2026', [typed])], transactions: [merged], links: [wanting(typed)] }));
      expect(opsFor(p)).toEqual([{ op: 'upsert', id: 'sh_p', cells: [[2, 80], [3, 0.5]], expect: INPUT_COLS.map((c) => [c, typed[c]]) }]);
      expect(p.upserted).toEqual({ sh_p: hashOf(cells('Dec 5, 2026', '$0.00', '$80.00', '50%', 'Pet Store', 'Pets', 'sh_p')) });
    });
    test('a total and percent the row already shows need no write', () => {
      const p = planSheetLink(input({ tabs: [tab('2026', [before])], transactions: [merged], links: [wanting(before, { want: { total: 6000, percent: 35 } })] }));
      expect(opsFor(p)).toEqual([]);
      expect(p.edits).toEqual([{ table: 'sheetRows', id: 'sh_p', patch: { want: undefined } }]);
    });
  });
  test('partner row deleted flags', () => {
    const old = tx({ id: 't8', accountId: 'partner', amount: -3900, shared: undefined });
    const p = planSheetLink(input({ transactions: [old], links: [{ ...st, id: 'sh_p', year: '2026', owner: 'sheet', transactionId: 't8', seen: 'h' }] }));
    expect(p.flags).toEqual([{ kind: 'partnerRowDeleted', rowId: 'sh_p', transactionId: 't8' }]);
    expect(p.edits).toEqual([]);
  });
});

describe('planSheetLink: purchases the partner paid', () => {
  /** Her $28.99 at her 35%, entered in Magpie: the row holds the user's $18.84 share. */
  const hersTx = (over: Partial<Transaction> = {}): Transaction => tx({
    id: 'h1', accountId: 'partner', date: '2026-12-05', amount: -1884, payeeId: 'p1', shared: undefined,
    source: { kind: 'manual', batchId: 'manual' }, lines: [{ amount: -1884, memo: '', categoryId: 'c1' }],
    receipt: { total: 2899, percent: 35 }, ...over,
  });
  const hersLink = (over: Partial<SheetRowLink> = {}) => magpieLink({ id: 'mg_h1', transactionId: 'h1', personAccountId: 'partner', ...over });
  const hersRow = () => cells('Dec 5, 2026', '$0.00', '$28.99', '35', 'Grocer', 'Groceries', 'mg_h1');
  const mgCreate = (p: SheetLinkPlan) => p.edits.find((e) => e.table === 'sheetRows' && e.id === 'mg_h1' && 'create' in e);

  test('writesAsHers: in her account, with a receipt, entered in Magpie', () => {
    expect(writesAsHers(hersTx(), 'partner')).toBe(true);
    expect(writesAsHers(hersTx({ receipt: undefined }), 'partner')).toBe(false);
    expect(writesAsHers(hersTx({ externalId: 'sheet:sh_x' }), 'partner')).toBe(false);
    expect(writesAsHers(hersTx({ deleted: true }), 'partner')).toBe(false);
    expect(writesAsHers(hersTx({ accountId: 'card' }), 'partner')).toBe(false);
  });
  test('an unlinked purchase she paid gets an mg_ link, and nothing is written until it exists', () => {
    const p = planSheetLink(input({ transactions: [hersTx()] }));
    expect(mgCreate(p)).toEqual({ table: 'sheetRows', id: 'mg_h1', create: { owner: 'magpie', year: '2026', transactionId: 'h1', personAccountId: 'partner' } });
    expect(opsFor(p).filter((o) => o.op === 'upsert')).toEqual([]);
  });
  test('a linked purchase she paid is written as her row: nothing from the user, the receipt total from her', () => {
    const p = planSheetLink(input({ transactions: [hersTx()], links: [hersLink()] }));
    expect(opsFor(p)[0]).toEqual({ op: 'upsert', id: 'mg_h1', cells: [[0, { date: '2026-12-05' }], [1, 0], [2, 28.99], [3, 35], [4, 'Grocer'], [5, 'Groceries']] });
    expect(p.upserted).toEqual({ mg_h1: hashOf(hersRow()) });
    expect(mgCreate(p)).toBeUndefined();
  });
  test('rows that do not qualify are never written', () => {
    for (const t of [hersTx({ receipt: undefined }), hersTx({ externalId: 'sheet:sh_x' }), hersTx({ externalId: 'ynab:abc', receipt: undefined })]) {
      const p = planSheetLink(input({ transactions: [t] }));
      expect(mgCreate(p)).toBeUndefined();
      expect(opsFor(p).filter((o) => o.op === 'upsert')).toEqual([]);
    }
  });
  test('a pre-cutover sheet row with the same share is linked instead of written', () => {
    const row = cells('Aug 5, 2026', '$0.00', '$28.99', '35', 'Grocer', '', 'sh_a');
    const p = planSheetLink(input({ tabs: [tab('2026', [row])], transactions: [hersTx({ date: '2026-08-05' })] }));
    expect(edit(p, 'sheetRows', 'sh_a')).toEqual({ table: 'sheetRows', id: 'sh_a', create: { year: '2026', owner: 'sheet', transactionId: 'h1', seen: hashOf(row) } });
    expect(edit(p, 'transactions', 'h1')).toMatchObject({ patch: { externalId: 'sheet:sh_a' } });
    expect(mgCreate(p)).toBeUndefined();
    expect(p.edits.some((e) => e.table === 'transactions' && 'create' in e)).toBe(false);
  });
  test('a pre-cutover sheet row links on the receipt total, so a share stored at the old rounding still matches', () => {
    // 28.99 at 50%: the share now rounds to 14.50, but a row saved before that holds 14.49.
    const row = cells('Aug 5, 2026', '$0.00', '$28.99', '50', 'Grocer', '', 'sh_a');
    const p = planSheetLink(input({ tabs: [tab('2026', [row])], transactions: [hersTx({ date: '2026-08-05', amount: -1449, lines: [{ amount: -1449, memo: '', categoryId: 'c1' }], receipt: { total: 2899, percent: 50 } })] }));
    expect(edit(p, 'sheetRows', 'sh_a')).toMatchObject({ create: { transactionId: 'h1' } });
    expect(mgCreate(p)).toBeUndefined();
  });
  test('a pre-cutover sheet row never links to a YNAB row, and creates nothing', () => {
    const row = cells('Aug 5, 2026', '$0.00', '$28.99', '35', 'Grocer', '', 'sh_a');
    const ynab = tx({ id: 'y1', accountId: 'partner', date: '2026-08-05', amount: -1884, shared: undefined, externalId: 'ynab:1', source: { kind: 'ynab', batchId: 'y' }, lines: [{ amount: -1884, memo: '' }] });
    const p = planSheetLink(input({ tabs: [tab('2026', [row])], transactions: [ynab] }));
    expect(edit(p, 'sheetRows', 'sh_a')).toBeUndefined();
    expect(p.edits.filter((e) => e.table === 'transactions')).toEqual([]);
  });
  test('her later sheet row never links to a row Magpie wrote', () => {
    const later = cells('Dec 6, 2026', '$0.00', '$28.99', '35', 'Grocer', '', 'sh_b');
    const p = planSheetLink(input({ tabs: [tab('2026', [hersRow(), later])], transactions: [hersTx()], links: [hersLink({ pushed: hashOf(hersRow()), wrote: hashOf(hersRow()) })] }));
    const link = edit(p, 'sheetRows', 'sh_b') as { create: { transactionId: string } } | undefined;
    expect(link?.create.transactionId).toBeDefined();
    expect(link?.create.transactionId).not.toBe('h1');
  });
  test('a written row whose receipt is removed is cleared; a deleted one is cleared and keeps its link', () => {
    const pushed = { pushed: hashOf(hersRow()), wrote: hashOf(hersRow()) };
    for (const t of [hersTx({ receipt: undefined }), hersTx({ deleted: true })]) {
      const p = planSheetLink(input({ tabs: [tab('2026', [hersRow()])], transactions: [t], links: [hersLink(pushed)] }));
      expect(opsFor(p).map((o) => o.op)).toContain('delete');
      expect(p.edits.find((e) => e.table === 'sheetRows' && e.id === 'mg_h1' && 'patch' in e && (e.patch as { deleted?: boolean }).deleted)).toBeUndefined();
    }
  });
  test('idempotent: once written and read back, planning again does nothing', () => {
    const settled = input({ tabs: [tab('2026', [hersRow()])], transactions: [hersTx()], links: [hersLink({ pushed: hashOf(hersRow()), wrote: hashOf(hersRow()) })] });
    expect(planSheetLink(settled)).toEqual({ changes: [], edits: [], flags: [], upserted: {} });
  });
  test('a tab with a row not stamped yet holds the write back, since that row may be hers for it', () => {
    const typed = cells('Dec 5, 2026', '$0.00', '$28.99', '35', 'Grocer', '', '');
    const p = planSheetLink(input({ tabs: [tab('2026', [typed])], transactions: [hersTx()] }));
    expect(opsFor(p)[0]).toEqual({ op: 'stampIds' });
    expect(mgCreate(p)).toBeUndefined();
  });
  test('yearsToRead reads the tab of a purchase she paid that is waiting to be written', () => {
    expect(yearsToRead([hersTx({ date: '2025-11-02' })], [], '2026-12-12', 'partner')).toContain('2025');
    expect(yearsToRead([hersTx({ date: '2025-11-02', receipt: undefined })], [], '2026-12-12', 'partner')).not.toContain('2025');
  });
});

describe('planSheetLink: payments between the user and the partner', () => {
  /** The user sends the partner $500 from the card account after the cutover. */
  const payTx = (over: Partial<Transaction> = {}): Transaction => tx({
    id: 'pay1', accountId: 'card', date: '2026-12-04', amount: -50000, payeeId: 'p1', shared: undefined,
    lines: [{ transferAccountId: 'partner', amount: -50000, memo: '' }], ...over,
  });
  const payLink = (over: Partial<SheetRowLink> = {}) => magpieLink({ id: 'mg_pay1', transactionId: 'pay1', personAccountId: 'partner', ...over });
  const linkCreate = (p: SheetLinkPlan) => p.edits.find((e) => e.table === 'sheetRows' && e.id === 'mg_pay1' && 'create' in e);

  test('writesAsPayment: a whole transfer to or from the partner after the cutover, not imported from YNAB', () => {
    expect(writesAsPayment(payTx(), 'partner', '2026-09')).toBe(true);
    // Entered from her side: her account pays the user's account.
    expect(writesAsPayment(payTx({ accountId: 'partner', amount: -20000, lines: [{ transferAccountId: 'card', amount: -20000, memo: '' }] }), 'partner', '2026-09')).toBe(true);
    expect(writesAsPayment(payTx({ date: '2026-08-31' }), 'partner', '2026-09')).toBe(false);
    expect(writesAsPayment(payTx({ source: { kind: 'ynab', batchId: 'y' } }), 'partner', '2026-09')).toBe(false);
    expect(writesAsPayment(payTx({ deleted: true }), 'partner', '2026-09')).toBe(false);
    // A shared purchase carries a transfer to her too, but it is a split, not a payment.
    expect(writesAsPayment(sharedTx({ shared: { accountId: 'partner', percent: 35 } }), 'partner', '2026-09')).toBe(false);
    expect(writesAsPayment(payTx({ lines: [{ transferAccountId: 'other', amount: -50000, memo: '' }] }), 'partner', '2026-09')).toBe(false);
    expect(writesAsPayment(payTx({ lines: [{ amount: -50000, memo: '', categoryId: 'c1' }] }), 'partner', '2026-09')).toBe(false);
  });
  test('an unlinked payment gets an mg_ link once its tab is read', () => {
    expect(linkCreate(planSheetLink(input({ transactions: [payTx()] })))).toEqual(
      { table: 'sheetRows', id: 'mg_pay1', create: { owner: 'magpie', year: '2026', transactionId: 'pay1', personAccountId: 'partner' } });
    expect(linkCreate(planSheetLink(input({ tabs: [], transactions: [payTx()] })))).toBeUndefined();
    expect(linkCreate(planSheetLink(input({ transactions: [payTx(), sharedTx({ id: 'other' })], links: [payLink()] })))).toBeUndefined();
  });
  test('a payment to her is written as the user paying it all, at her 100%', () => {
    const p = planSheetLink(input({ transactions: [payTx({ memo: 'Summer money' })], links: [payLink()] }));
    expect(opsFor(p)[0]).toEqual({ op: 'upsert', id: 'mg_pay1', cells: [
      [0, { date: '2026-12-04' }], [1, 500], [2, 0], [3, 100], [4, 'Grocer'], [5, 'Payment - Summer money'],
    ] });
  });
  test('a payment from her is written as her paying it all, at her 0%, whichever side it was entered on', () => {
    const want = [[0, { date: '2026-12-04' }], [1, 0], [2, 200], [3, 0], [4, 'Grocer'], [5, 'Payment']];
    const fromHers = payTx({ accountId: 'partner', amount: -20000, lines: [{ transferAccountId: 'card', amount: -20000, memo: '' }] });
    expect(opsFor(planSheetLink(input({ transactions: [fromHers], links: [payLink()] })))[0]).toMatchObject({ op: 'upsert', cells: want });
    const intoMine = payTx({ amount: 20000, lines: [{ transferAccountId: 'partner', amount: 20000, memo: '' }] });
    expect(opsFor(planSheetLink(input({ transactions: [intoMine], links: [payLink()] })))[0]).toMatchObject({ op: 'upsert', cells: want });
  });
  test('a payment turned into something else clears its row', () => {
    const row = cells('Dec 4, 2026', '$500.00', '$0.00', '100', 'Grocer', 'Payment', 'mg_pay1');
    const recat = payTx({ lines: [{ amount: -50000, memo: '', categoryId: 'c1' }] });
    const p = planSheetLink(input({ tabs: [tab('2026', [row])], transactions: [recat], links: [payLink({ pushed: hashOf(row), wrote: hashOf(row) })] }));
    expect(opsFor(p).map((o) => o.op)).toEqual(['delete', 'sort']);
  });
  test('a payment typed into the sheet by hand as well is flagged as a likely duplicate', () => {
    const typed = cells('Dec 4, 2026', '$500.00', '$0.00', '100', 'Partner', 'E-transfer', 'sh_typed');
    const written = cells('Dec 4, 2026', '$500.00', '$0.00', '100', 'Grocer', 'Payment', 'mg_pay1');
    const p = planSheetLink(input({ tabs: [tab('2026', [written, typed])], transactions: [payTx()], links: [payLink({ pushed: hashOf(written), wrote: hashOf(written) })] }));
    expect(p.flags).toContainEqual(expect.objectContaining({ kind: 'possibleDuplicate', rowId: 'sh_typed', transactionId: 'pay1' }));
  });
  test('yearsToRead covers a payment waiting to be written, but not one before the cutover', () => {
    expect(yearsToRead([payTx({ date: '2025-12-30' })], [], '2026-12-13', 'partner', '2025-09')).toEqual(['2025', '2026']);
    expect(yearsToRead([payTx({ date: '2025-12-30' })], [], '2026-12-13', 'partner', '2026-01')).toEqual(['2026']);
  });
});

describe('planSheetLink: housekeeping', () => {
  test('before cutover and carry-over ignored', () => {
    const p = planSheetLink(input({ cutoverMonth: '2026-12', tabs: [tab('2026', [cells('Nov 3, 2026', '$28.99', '$0.00', '35', 'Grocer', '', 'sh_a')])] }));
    expect(p).toEqual({ changes: [], edits: [], flags: [], upserted: {} });
  });
  test('unstamped rows trigger stampIds', () => {
    const p = planSheetLink(input({ tabs: [tab('2026', [cells('Dec 3, 2026', '$28.99', '$0.00', '35', 'Grocer', '', '')])] }));
    expect(p.changes).toEqual([{ year: '2026', ops: [{ op: 'stampIds' }] }]);
    expect(p.edits).toEqual([]);
  });
  test('sort only when needed', () => {
    const late = cells('Dec 9, 2026', '$0.00', '$1.00', '35', 'A', '', 'sh_1');
    const early = cells('Dec 2, 2026', '$0.00', '$1.00', '35', 'B', '', 'sh_2');
    const links = [late, early].map((c) => ({ ...st, id: c[ID_COL]!, year: '2026', owner: 'sheet' as const, transactionId: 'x', seen: hashOf(c) }));
    const others = [tx({ id: 'x', accountId: 'partner', shared: undefined })];
    expect(opsFor(planSheetLink(input({ tabs: [tab('2026', [late, early])], links, transactions: others })))).toEqual([{ op: 'sort', dateCol: 0 }]);
    expect(planSheetLink(input({ tabs: [tab('2026', [early, late])], links, transactions: others })).changes).toEqual([]);
  });
  test('rows out of date order are sorted on a cycle\'s first plan only', () => {
    const late = cells('Dec 9, 2026', '$0.00', '$10.00', '35', 'A', '', 'sh_1');
    const early = cells('Dec 1, 2026', '$0.00', '$10.00', '35', 'B', '', 'sh_2');
    const links = [{ ...st, id: 'sh_1', year: '2026', owner: 'sheet' as const, transactionId: 'x1', seen: hashOf(late) }, { ...st, id: 'sh_2', year: '2026', owner: 'sheet' as const, transactionId: 'x2', seen: hashOf(early) }];
    const others = [tx({ id: 'x1', accountId: 'partner', shared: undefined }), tx({ id: 'x2', accountId: 'partner', shared: undefined })];
    expect(opsFor(planSheetLink(input({ tabs: [tab('2026', [late, early])], links, transactions: others })))).toEqual([{ op: 'sort', dateCol: 0 }]);
    expect(planSheetLink(input({ tabs: [tab('2026', [late, early])], links, transactions: others, justWritten: {} })).changes).toEqual([]);
  });
  test('idempotent: planning the post-apply state yields no ops and no edits', () => {
    const typed = cells('Dec 3, 2026', '$28.99', '$0.00', '35', 'Grocer', 'Groceries', 'sh_a');
    const partnerRow = cells('Dec 5, 2026', '$0.00', '$60.00', '35', 'Pet Store', 'Pets', 'sh_p');
    const first = input({ tabs: [tab('2026', [typed, partnerRow])] });
    const p1 = planSheetLink(first);
    const created = <T>(table: string) => p1.edits.filter((e) => e.table === table && 'create' in e).map((e) => ({ ...st, id: e.id, ...(e as { create: object }).create }) as T);
    const second = { ...first, transactions: created<Transaction>('transactions'), claims: created<ShareClaim>('claims'), links: created<SheetRowLink>('sheetRows'), payees: [...payees, ...created<Payee>('payees')] };
    expect(planSheetLink(second)).toEqual({ changes: [], edits: [], flags: [], upserted: {} });
  });
});

describe('yearsToRead: a merge waiting to be written', () => {
  test('reads the tab of a partner row with a merge waiting, whatever the year', () => {
    const link: SheetRowLink = { ...st, id: 'sh_p', year: '2025', owner: 'sheet', transactionId: 't8', seen: 'h', want: { total: 8000, percent: 50 } };
    expect(yearsToRead([], [link], '2026-02-02')).toEqual(['2025', '2026']);
    expect(yearsToRead([], [{ ...link, want: undefined }], '2026-02-02')).toEqual(['2026']);
  });
});

describe('yearsToRead', () => {
  test('the current year, plus years Magpie-owned links and their transactions need; January adds last year', () => {
    const links = [magpieLink({ year: '2025' })];
    expect(yearsToRead([sharedTx({ date: '2027-01-02' })], links, '2026-12-12')).toEqual(['2025', '2026', '2027']);
    expect(yearsToRead([], [], '2027-01-05')).toEqual(['2026', '2027']);
  });
});

void (null as unknown as TabState);

describe('planSheetLink: tombstoned links', () => {
  test('a row whose Magpie link was tombstoned (an undone share) is cleared, not adopted as a typed row', () => {
    const p = planSheetLink(input({ tabs: [tab('2026', [desiredRow()])], transactions: [tx({ id: 't1', payeeId: 'p1' })], links: [magpieLink({ deleted: true, pushed: hashOf(desiredRow()) })] }));
    expect(opsFor(p)).toMatchObject([{ op: 'delete', id: 'mg_t1', clearCols: INPUT_COLS }, { op: 'sort', dateCol: 0 }]);
    // Forgotten on the tombstone too, so a redo of the share writes the row instead of calling it missing.
    expect(p.edits).toEqual([{ table: 'sheetRows', id: 'mg_t1', patch: { pushed: undefined, wrote: undefined } }]);
  });
  test('a live Magpie link does not clear its row', () => {
    const p = planSheetLink(input({ tabs: [tab('2026', [desiredRow()])], transactions: [sharedTx()], links: [magpieLink({ pushed: hashOf(desiredRow()), wrote: hashOf(desiredRow()) })] }));
    expect(opsFor(p)).toEqual([]);
  });
  test('a partner row whose link was tombstoned stays dismissed: no transaction is created again', () => {
    const row = cells('Dec 5, 2026', '$0.00', '$60.00', '35', 'Pet Store', 'Pets', 'sh_p');
    const p = planSheetLink(input({ tabs: [tab('2026', [row])], links: [{ ...st, id: 'sh_p', year: '2026', owner: 'sheet', transactionId: 't8', seen: hashOf(row), deleted: true }] }));
    expect(p.edits).toEqual([]);
    expect(opsFor(p)).toEqual([]);
  });
});

describe('planSheetLink: a Magpie row this device has no link for', () => {
  test('is left alone, not read as a typed row (another device wrote it and its link has not synced yet)', () => {
    const p = planSheetLink(input({ tabs: [tab('2026', [desiredRow('mg_t7')])] }));
    expect(p.edits).toEqual([]);
    expect(p.changes).toEqual([]);
  });
});

describe('rows Magpie cannot read', () => {
  const problemsOf = (rows: string[][]) => readTab(tab('2026', rows), true).problems.map((p) => [p.row, p.problem, p.cell]);
  test('a row typed with a date Magpie cannot read is reported, not dropped as padding', () => {
    expect(problemsOf([cells('Sept 29', '$0.00', '$162.96', '35', 'Vet', '', 'sh_v')])).toEqual([[3, 'badDate', 'Sept 29']]);
  });
  test('a row with no date but something typed in it is reported', () => {
    expect(problemsOf([cells('', '', '$12.00', '35', 'Bakery', '')])).toEqual([[3, 'noDate', '']]);
  });
  test('amounts and percents that do not read are reported', () => {
    expect(problemsOf([
      cells('Dec 3, 2026', '$12.5o', '$0.00', '35', 'A', ''),
      cells('Dec 4, 2026', '', '', '35', 'B', ''),
      cells('Dec 5, 2026', '$5.00', '$0.00', '35ish', 'C', ''),
      cells('Dec 6, 2026', '$5.00', '$0.00', '', 'D', ''),
    ])).toEqual([[3, 'badAmount', '$12.5o'], [4, 'noAmount', ''], [5, 'badPercent', '35ish'], [6, 'noPercent', '']]);
  });
  test('a reported row is left out of the rows Magpie acts on', () => {
    expect(readTab(tab('2026', [cells('Dec 3, 2026', '$12.5o', '$0.00', '35', 'A', '', 'sh_a')]), true).rows.filter((r) => !r.carryOver)).toEqual([]);
  });
  test('rows that read cleanly, blank rows and rows of formula output only are not reported', () => {
    const t = tab('2026', [cells('Dec 3, 2026', '$5.00', '$0.00', '35%', 'A', '')]);
    // Formula output across the input columns, nothing typed: padding.
    t.rows.push({ row: 4, id: '', cells: cells('', '$0.00', '$0.00', '35', '', ''), typed: [] });
    // Something typed only outside the six input columns: not an expense row.
    t.rows.push({ row: 5, id: '', cells: cells('', '', '', '', '', ''), typed: [14] });
    expect(readTab(t, true).problems).toEqual([]);
  });
  test('rows dated before the cutover are not flagged; undated ones are, since their month is unknown', () => {
    const p = planSheetLink(input({ cutoverMonth: '2026-06', tabs: [tab('2026', [cells('Mar 3, 2026', '', '', '35', 'Old', ''), cells('', '$4.00', '', '', 'New', '')])] }));
    expect(p.flags).toEqual([{ kind: 'unreadable', year: '2026', row: 4, id: '', problem: 'noDate', cell: '', where: 'New' }]);
  });
  test('the planner raises one flag per row, naming the tab, row and what is wrong', () => {
    const p = planSheetLink(input({ tabs: [tab('2026', [cells('Sept 29', '$0.00', '$162.96', '35', 'Vet', '', 'sh_v')])] }));
    expect(p.flags).toEqual([{ kind: 'unreadable', year: '2026', row: 3, id: 'sh_v', problem: 'badDate', cell: 'Sept 29', where: 'Vet' }]);
    expect(p.edits).toEqual([]);
  });
  test('a linked row that stops reading is left alone: not missing, not deleted, not rewritten', () => {
    const broken = (id: string) => cells('Dec 3, 2026', '$28.99', '$0.00', 'abc', 'Grocer', '', id);
    const D = hashOf(desiredRow());
    const magpie = planSheetLink(input({ tabs: [tab('2026', [broken('mg_t1')])], transactions: [sharedTx({ shared: { accountId: 'partner', percent: 50 } })], links: [magpieLink({ pushed: D, wrote: D })] }));
    expect(magpie.changes).toEqual([]);
    expect(magpie.flags.map((f) => f.kind)).toEqual(['unreadable']);
    const claimLink = { ...st, id: 'sh_a', year: '2026', owner: 'sheet' as const, claimId: 'claim_sh_a', seen: 'h' };
    const openClaim: ShareClaim = { ...st, id: 'claim_sh_a', date: '2026-12-03', total: 2899, paid: 2899, percent: 35, description: 'Grocer', status: 'open' };
    const claimed = planSheetLink(input({ tabs: [tab('2026', [broken('sh_a')])], claims: [openClaim], links: [claimLink] }));
    expect(claimed.edits).toEqual([]);
    const partnerLink = { ...st, id: 'sh_p', year: '2026', owner: 'sheet' as const, transactionId: 'x1', seen: 'h' };
    const partner = planSheetLink(input({ tabs: [tab('2026', [broken('sh_p')])], transactions: [tx({ id: 'x1', accountId: 'partner', shared: undefined })], links: [partnerLink] }));
    expect(partner.flags.map((f) => f.kind)).toEqual(['unreadable']);
    expect(partner.edits).toEqual([]);
  });
});

describe("the sheet's default rows", () => {
  /** The padding row the sheet is pre-filled with: both Paid columns $0.00, the percent typed in. */
  const DEFAULT_ROW = () => cells('', '$0.00', '$0.00', '35', '', '');
  test('are padding, not rows that need fixing', () => {
    expect(readTab(tab('2026', [DEFAULT_ROW(), DEFAULT_ROW()]), true).problems).toEqual([]);
  });
  test('an undated row with an amount, a Where or a What is an entry that needs fixing; a percent alone is not', () => {
    const t = tab('2026', [cells('', '$0.00', '$12.00', '35', '', ''), cells('', '$0.00', '$0.00', '35', 'Bakery', ''), cells('', '$0.00', '$0.00', '50', '', '')]);
    expect(readTab(t, true).problems.map((p) => p.row)).toEqual([3, 4]);
  });
  test('are offered as free rows, as are rows the read skipped for holding nothing typed', () => {
    const t = tab('2026', [cells('Dec 1, 2026', '$5.00', '$0.00', '35', 'A', '', 'sh_1'), DEFAULT_ROW()]);
    t.rows.push({ row: 6, id: '', cells: cells('Dec 2, 2026', '$5.00', '$0.00', '35', 'B', '', 'sh_2'), typed: [0, 1, 2, 3, 4] });
    // Row 5 was not reported: no date, no ID, nothing typed.
    expect(readTab(t, true).free).toEqual([{ row: 4, shows: [[0, ''], [1, '$0.00'], [2, '$0.00'], [3, '35'], [4, ''], [5, '']] }, { row: 5 }]);
  });
  test('a new Magpie row names the first free row; two new rows take two different ones', () => {
    const t2 = sharedTx({ id: 't2' });
    const p = planSheetLink(input({ tabs: [tab('2026', [DEFAULT_ROW(), DEFAULT_ROW()])], transactions: [sharedTx(), t2], links: [magpieLink(), magpieLink({ id: 'mg_t2', transactionId: 't2' })] }));
    const into = opsFor(p).flatMap((o) => (o.op === 'upsert' ? [o.into] : []));
    expect(into).toEqual([
      { row: 3, shows: [[0, ''], [1, '$0.00'], [2, '$0.00'], [3, '35'], [4, ''], [5, '']] },
      { row: 4, shows: [[0, ''], [1, '$0.00'], [2, '$0.00'], [3, '35'], [4, ''], [5, '']] },
    ]);
  });
  test('with no free row a new Magpie row names none, and the script adds one', () => {
    const p = planSheetLink(input({ transactions: [sharedTx()], links: [magpieLink()] }));
    expect(opsFor(p)[0]).not.toHaveProperty('into');
  });
});
