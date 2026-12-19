import { describe, expect, test } from 'vitest';
import { isSheetHeader, parseSheet, planClaims, planSheet } from './sheet';
import { sharedLines, shareSplit } from './shares';
import { seedData } from './seed';
import type { ShareClaim, Transaction } from './types';
import { SHEET_HEADER as HEADER } from './sheetFixture';

describe('shares', () => {
  test("split rounds the user's share half away from zero, as the sheet shows it, and sums exactly", () => {
    expect(shareSplit(10001, 35)).toEqual({ mine: 6501, theirs: 3500 });   // 6500.65 → 6501
    expect(shareSplit(10005, 35)).toEqual({ mine: 6503, theirs: 3502 });   // 6503.25 → 6503
    expect(shareSplit(999, 50)).toEqual({ mine: 500, theirs: 499 });        // 499.5 → 500
    // A half cent goes to the user's share, where the sheet's share column puts it.
    expect(shareSplit(1010, 35)).toEqual({ mine: 657, theirs: 353 });      // 656.5 → 657
    expect(shareSplit(-1010, 35)).toEqual({ mine: -657, theirs: -353 });
  });
  test('sharedLines: the simple case, both paid, p = 0, p = 100', () => {
    expect(sharedLines(-10000, 10000, 35, 'c', 'P')).toEqual([{ amount: -6500, memo: '', categoryId: 'c' }, { transferAccountId: 'P', amount: -3500, memo: '' }]);
    // The user paid 40 of a 100 total at 35%: share 65, so the user owes 25.
    expect(sharedLines(-4000, 10000, 35, 'c', 'P')).toEqual([{ amount: -6500, memo: '', categoryId: 'c' }, { transferAccountId: 'P', amount: 2500, memo: '' }]);
    expect(sharedLines(-10000, 10000, 0, 'c', 'P')).toEqual([{ amount: -10000, memo: '', categoryId: 'c' }]);
    expect(sharedLines(-10000, 10000, 100, 'c', 'P')).toEqual([{ transferAccountId: 'P', amount: -10000, memo: '' }]);
    for (const l of [sharedLines(-4000, 10000, 35, 'c', 'P')]) expect(l.reduce((s, x) => s + x.amount, 0)).toBe(-4000);
  });
});

describe('parseSheet', () => {
  const rows = [
    HEADER,
    ['Jan 1, 2026', '0', '211.75', '0', 'Carry-over from 2025', '', '', '', '', '-1284.48', '1284.48'],
    ['Apr 9, 2026', '28.99', '0', '35', 'Grocer', 'Groceries', '18.84', '10.15'],
    ['Apr 12, 2026', '0', '$60.00', '35', 'Pet Store', 'Pets', '39', '21'],
    ['Apr 15, 2026', '40', '60', '35', 'Hardware', '', '65', '35'],
    ['', '0', '0', '35', '', '', '0', '0'],
    ['Apr 20, 2026', '10', '0', '100', 'Gift for them', '', '0', '10'],
  ];
  test('header detection is structural', () => {
    expect(isSheetHeader(HEADER)).toEqual({ date: 0, paid: [1, 2], percent: 3, where: 4, what: 5 });
    expect(isSheetHeader(['Date', 'Payee', 'Amount'])).toBeNull();
  });
  test('only dated rows, no carry-over, percent is the second person\'s share', () => {
    const r = parseSheet(rows, true);
    expect(r.map((x) => [x.date, x.mine, x.theirs, x.percent, x.where, x.what])).toEqual([
      ['2026-04-09', 2899, 0, 35, 'Grocer', 'Groceries'],
      ['2026-04-12', 0, 6000, 35, 'Pet Store', 'Pets'],
      ['2026-04-15', 4000, 6000, 35, 'Hardware', ''],
      ['2026-04-20', 1000, 0, 100, 'Gift for them', ''],
    ]);
    expect(new Set(r.map((x) => x.key)).size).toBe(4);
    // If the user is the second person, the percent flips.
    expect(parseSheet(rows, false)[0]).toMatchObject({ mine: 0, theirs: 2899, percent: 65 });
    expect(() => parseSheet([['a', 'b']], true)).toThrow(/not a shared expense sheet/);
  });
});

describe('planSheet and planClaims', () => {
  const s = seedData('2026-09');
  const accountsById = new Map(s.accounts.map((a) => [a.id, a]));
  const person = { ...s.accounts[0]!, id: 'acc_partner', name: 'Partner', kind: 'person' as const, onBudget: true };
  accountsById.set('acc_partner', person);
  const state = { transactions: s.transactions, payees: s.payees, claims: [] as ShareClaim[], accountsById };
  const rows = parseSheet([
    HEADER,
    ['Sep 3, 2026', '123.45', '0', '35', 'Grocer', 'Groceries'],
    ['Sep 6, 2026', '0', '60', '35', 'Pet Store', 'Pets'],
  ], true);
  let n = 0;
  const ids = () => `id${++n}`;

  test('claims for what the user paid, person-account rows for what the partner paid', () => {
    const plan = planSheet(rows, 'acc_partner', state, 1000, ids);
    expect(plan.claims).toHaveLength(1);
    expect(plan.claims[0]).toMatchObject({ date: '2026-09-03', total: 12345, paid: 12345, percent: 35, description: 'Grocer', categoryHint: 'Groceries', status: 'open' });
    expect(plan.partnerPaid).toHaveLength(1);
    expect(plan.partnerPaid[0]).toMatchObject({ amount: -3900, descriptor: 'Pet Store', memo: 'Pets' });
    const created = plan.edits.filter((e) => 'create' in e);
    expect(created.map((e) => e.table).sort()).toEqual(['claims', 'payees', 'transactions']);
    // Idempotent: the same rows again produce nothing new once claims and rows exist.
    const claimsNow = [...state.claims, ...plan.claims];
    const txNow = [...state.transactions, { ...s.transactions[0]!, id: 'pp', accountId: 'acc_partner', externalId: plan.partnerPaid[0]!.externalId }];
    const again = planSheet(rows, 'acc_partner', { ...state, claims: claimsNow, transactions: txNow }, 1001, ids);
    expect(again.claims).toEqual([]);
    expect(again.partnerPaid).toEqual([]);
    expect(again.skipped).toBe(2);
  });

  test('rows and bank rows before the cutover are left alone', () => {
    let k = 0;
    const plan = planSheet(rows, 'acc_partner', state, 1000, () => `c${++k}`, '2026-09-05');
    expect(plan.claims).toEqual([]);
    expect(plan.partnerPaid).toEqual([]);
    expect(plan.skipped).toBe(0);
    expect(plan.beforeCutover).toBe(2);
    const open = planSheet(rows, 'acc_partner', state, 1000, () => `d${++k}`).claims;
    const r = planClaims(open, s.transactions, accountsById, 'acc_partner', () => '', '2026-10');
    expect(r.applied).toEqual([]);
  });

  test('planClaims splits the matching card row and closes the claim', () => {
    const plan = planSheet(rows, 'acc_partner', state, 1000, ids);
    const r = planClaims(plan.claims, s.transactions, accountsById, 'acc_partner', (id) => s.payees.find((p) => p.id === id)?.name ?? '');
    expect(r.applied).toEqual([{ claimId: plan.claims[0]!.id, txId: 'seed_t13' }]);
    const patch = (r.edits[0] as { patch: Partial<Transaction> }).patch;
    expect(patch.lines).toEqual([{ amount: -8024, memo: '', categoryId: 'cat_groc' }, { transferAccountId: 'acc_partner', amount: -4321, memo: '' }]);
    expect(patch.shared).toEqual({ accountId: 'acc_partner', percent: 35, total: 12345 });
    expect(patch.status).toBe('ok');
    expect(r.edits[1]).toMatchObject({ table: 'claims', patch: { status: 'applied', transactionId: 'seed_t13' } });
  });
  test('planClaims keeps the row\'s tax on the user\'s share, scaled', () => {
    const plan = planSheet(rows, 'acc_partner', state, 1000, ids);
    const taxed = s.transactions.map((t) => (t.id === 'seed_t13' ? { ...t, lines: [{ ...t.lines[0]!, tax: { gst: 600, pst: 0 } }] } : t));
    const r = planClaims(plan.claims, taxed, accountsById, 'acc_partner', (id) => s.payees.find((p) => p.id === id)?.name ?? '');
    const patch = (r.edits[0] as { patch: Partial<Transaction> }).patch;
    // 600 on 12345, moved to the share of 8024: 390.
    expect(patch.lines![0]!.tax).toEqual({ gst: 390, pst: 0 });
    expect(patch.lines![1]!.tax).toBeUndefined();
  });
});

describe('a CSV export of the linked sheet', () => {
  // Imported here, not at the top, to keep this block self-contained.
  const fixture = import('./sheetLinkFixture');
  test('rows key by their Magpie ID, the same keys the link uses; Magpie\'s own rows are skipped', async () => {
    const { LINK_HEADER, cells } = await fixture;
    const rows = parseSheet([
      LINK_HEADER,
      cells('Dec 3, 2026', '$28.99', '$0.00', '35', 'Grocer', 'Groceries', 'sh_a'),
      cells('Dec 4, 2026', '$10.00', '$0.00', '35', 'Bakery', '', 'mg_t1'),
      cells('Dec 5, 2026', '$0.00', '$60.00', '35', 'Pet Store', 'Pets', 'sh_p'),
      cells('Dec 6, 2026', '$5.00', '$0.00', '35', 'Kiosk', '', ''),
    ], true);
    expect(rows.map((r) => r.key)).toEqual(['sh_a', 'sh_p', expect.stringMatching(/^[0-9a-z]+:1$/)]);
  });
  test('importing it after the link brought the rows in adds nothing', async () => {
    const { LINK_HEADER, cells } = await fixture;
    const seed = seedData('2026-12');
    const partner = { ...seed.accounts[0]!, id: 'partner', name: 'Partner', kind: 'person' as const };
    const rows = parseSheet([LINK_HEADER, cells('Dec 3, 2026', '$28.99', '$0.00', '35', 'Grocer', '', 'sh_a'), cells('Dec 5, 2026', '$0.00', '$60.00', '35', 'Pet Store', '', 'sh_p')], true);
    const st = { updatedAt: 1, editedAt: 1, deleted: false };
    const claim: ShareClaim = { ...st, id: 'claim_sh_a', date: '2026-12-03', total: 2899, paid: 2899, percent: 35, description: 'Grocer', status: 'applied' };
    const ptx: Transaction = { ...st, id: 'sheet_sh_p', accountId: 'partner', date: '2026-12-05', memo: '', amount: -3900, cleared: 'cleared', status: 'new', externalId: 'sheet:sh_p', source: { kind: 'sheet', batchId: 'b' }, lines: [{ amount: -3900, memo: '' }] };
    const plan = planSheet(rows, 'partner', { transactions: [ptx], payees: [], claims: [claim], accountsById: new Map([[partner.id, partner]]) }, 1, () => 'x');
    expect(plan.edits).toEqual([]);
    expect(plan.skipped).toBe(2);
  });
});
