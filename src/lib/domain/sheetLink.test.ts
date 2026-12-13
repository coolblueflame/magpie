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

// ── planner ─────────────────────────────────────────────────────────────────
import { planSheetLink, yearsToRead, type SheetLinkInput, type SheetLinkPlan } from './sheetLink';
import type { Account, Payee, ShareClaim, SheetRowLink } from './types';
import type { TabState } from '../sheetlink/protocol';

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
  test('new share upserts', () => {
    const p = planSheetLink(input({ transactions: [sharedTx()], links: [magpieLink()] }));
    expect(opsFor(p)).toEqual([
      { op: 'upsert', id: 'mg_t1', cells: cellsFor(sharedTx(), 35, 'Grocer', 'Groceries', cols, true) },
      { op: 'sort', dateCol: 0 },
    ]);
    expect(p.flags).toEqual([]);
  });
  test('a row already holding what Magpie wants records pushed and writes nothing', () => {
    const p = planSheetLink(input({ tabs: [tab('2026', [desiredRow()])], transactions: [sharedTx()], links: [magpieLink()] }));
    expect(p.changes).toEqual([]);
    expect(edit(p, 'sheetRows', 'mg_t1')).toEqual({ table: 'sheetRows', id: 'mg_t1', patch: { pushed: hashOf(desiredRow()) } });
  });
  test('edit re-upserts only when desired differs', () => {
    const same = input({ tabs: [tab('2026', [desiredRow()])], transactions: [sharedTx()], links: [magpieLink({ pushed: hashOf(desiredRow()) })] });
    expect(planSheetLink(same)).toEqual({ changes: [], edits: [], flags: [] });
    const edited = { ...same, transactions: [sharedTx({ shared: { accountId: 'partner', percent: 50 } })] };
    expect(opsFor(planSheetLink(edited)).map((o) => o.op)).toEqual(['upsert', 'sort']);
  });
  test('un-share deletes and tombstones the link', () => {
    const p = planSheetLink(input({ tabs: [tab('2026', [desiredRow()])], transactions: [sharedTx({ shared: undefined })], links: [magpieLink({ pushed: hashOf(desiredRow()) })] }));
    expect(opsFor(p)).toEqual([{ op: 'delete', id: 'mg_t1', clearCols: INPUT_COLS }, { op: 'sort', dateCol: 0 }]);
    expect(edit(p, 'sheetRows', 'mg_t1')).toEqual({ table: 'sheetRows', id: 'mg_t1', patch: { deleted: true } });
  });
  test('deleted transaction deletes', () => {
    const p = planSheetLink(input({ tabs: [tab('2026', [desiredRow()])], transactions: [], links: [magpieLink({ pushed: hashOf(desiredRow()) })] }));
    expect(opsFor(p)[0]).toEqual({ op: 'delete', id: 'mg_t1', clearCols: INPUT_COLS });
  });
  test('year move deletes then upserts', () => {
    const moved = sharedTx({ date: '2027-01-02' });
    const p = planSheetLink(input({ tabs: [tab('2026', [desiredRow()]), tab('2027', [])], transactions: [moved], links: [magpieLink({ pushed: hashOf(desiredRow()) })] }));
    expect(opsFor(p, '2026')).toEqual([{ op: 'delete', id: 'mg_t1', clearCols: INPUT_COLS }, { op: 'sort', dateCol: 0 }]);
    expect(opsFor(p, '2027')).toEqual([{ op: 'upsert', id: 'mg_t1', cells: cellsFor(moved, 35, 'Grocer', 'Groceries', cols, true) }, { op: 'sort', dateCol: 0 }]);
    expect(edit(p, 'sheetRows', 'mg_t1')).toEqual({ table: 'sheetRows', id: 'mg_t1', patch: { year: '2027', pushed: undefined } });
  });
  test('pending year without a tab', () => {
    const p = planSheetLink(input({ tabs: [tab('2026', []), tab('2027', [], { exists: false })], transactions: [sharedTx({ date: '2027-01-02' })], links: [magpieLink({ year: '2027' })] }));
    expect(p.changes).toEqual([]);
    expect(p.flags).toEqual([{ kind: 'noTab', year: '2027' }]);
  });
  test('changed in sheet flags and does not write', () => {
    const theirs = desiredRow('mg_t1', '50');
    const p = planSheetLink(input({ tabs: [tab('2026', [theirs])], transactions: [sharedTx()], links: [magpieLink({ pushed: hashOf(desiredRow()) })] }));
    expect(p.changes).toEqual([]);
    expect(p.flags).toMatchObject([{ kind: 'changedInSheet', rowId: 'mg_t1', transactionId: 't1', sheet: { percent: 50 } }]);
  });
  test('vanished flags', () => {
    const p = planSheetLink(input({ transactions: [sharedTx()], links: [magpieLink({ pushed: 'h' })] }));
    expect(p.changes).toEqual([]);
    expect(p.flags).toEqual([{ kind: 'vanished', rowId: 'mg_t1', transactionId: 't1' }]);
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
    expect(edit(p, 'sheetRows', 'sh_a')).toEqual({ table: 'sheetRows', id: 'sh_a', patch: { owner: 'magpie', transactionId: 't9', pushed: hashOf(typed) } });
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
    expect(created).toMatchObject({ create: { accountId: 'partner', date: '2026-12-05', amount: -3900, externalId: 'sheet:sh_p', memo: 'Pets', status: 'new' } });
    expect(edit(p, 'sheetRows', 'sh_p')).toEqual({ table: 'sheetRows', id: 'sh_p', create: { year: '2026', owner: 'sheet', transactionId: created.id, seen: hashOf(row) } });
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
    expect(edit(p, 'transactions', 't8')).toEqual({ table: 'transactions', id: 't8', patch: { date: '2026-12-06', amount: -5200, lines: [{ amount: -5200, memo: '', categoryId: 'c9' }], status: 'new' } });
    expect(edit(p, 'sheetRows', 'sh_p')).toEqual({ table: 'sheetRows', id: 'sh_p', patch: { seen: hashOf(after) } });
  });
  test('partner row deleted flags', () => {
    const old = tx({ id: 't8', accountId: 'partner', amount: -3900, shared: undefined });
    const p = planSheetLink(input({ transactions: [old], links: [{ ...st, id: 'sh_p', year: '2026', owner: 'sheet', transactionId: 't8', seen: 'h' }] }));
    expect(p.flags).toEqual([{ kind: 'partnerRowDeleted', rowId: 'sh_p', transactionId: 't8' }]);
    expect(p.edits).toEqual([]);
  });
});

describe('planSheetLink: housekeeping', () => {
  test('before cutover and carry-over ignored', () => {
    const p = planSheetLink(input({ cutoverMonth: '2026-12', tabs: [tab('2026', [cells('Nov 3, 2026', '$28.99', '$0.00', '35', 'Grocer', '', 'sh_a')])] }));
    expect(p).toEqual({ changes: [], edits: [], flags: [] });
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
  test('idempotent: planning the post-apply state yields no ops and no edits', () => {
    const typed = cells('Dec 3, 2026', '$28.99', '$0.00', '35', 'Grocer', 'Groceries', 'sh_a');
    const partnerRow = cells('Dec 5, 2026', '$0.00', '$60.00', '35', 'Pet Store', 'Pets', 'sh_p');
    const first = input({ tabs: [tab('2026', [typed, partnerRow])] });
    const p1 = planSheetLink(first);
    const created = <T>(table: string) => p1.edits.filter((e) => e.table === table && 'create' in e).map((e) => ({ ...st, id: e.id, ...(e as { create: object }).create }) as T);
    const second = { ...first, transactions: created<Transaction>('transactions'), claims: created<ShareClaim>('claims'), links: created<SheetRowLink>('sheetRows'), payees: [...payees, ...created<Payee>('payees')] };
    expect(planSheetLink(second)).toEqual({ changes: [], edits: [], flags: [] });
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
    expect(opsFor(p)).toEqual([{ op: 'delete', id: 'mg_t1', clearCols: INPUT_COLS }, { op: 'sort', dateCol: 0 }]);
    expect(p.edits).toEqual([]);
  });
  test('a live Magpie link does not clear its row', () => {
    const p = planSheetLink(input({ tabs: [tab('2026', [desiredRow()])], transactions: [sharedTx()], links: [magpieLink({ pushed: hashOf(desiredRow()) })] }));
    expect(opsFor(p)).toEqual([]);
  });
  test('a partner row whose link was tombstoned stays dismissed: no transaction is created again', () => {
    const row = cells('Dec 5, 2026', '$0.00', '$60.00', '35', 'Pet Store', 'Pets', 'sh_p');
    const p = planSheetLink(input({ tabs: [tab('2026', [row])], links: [{ ...st, id: 'sh_p', year: '2026', owner: 'sheet', transactionId: 't8', seen: hashOf(row), deleted: true }] }));
    expect(p.edits).toEqual([]);
    expect(opsFor(p)).toEqual([]);
  });
});
