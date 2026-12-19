import { describe, expect, test } from 'vitest';
import { accountBalances, kindOf, ledgerRows, lineEffect, needsCategory, validateTransaction, limitToShow } from './ledger';
import { seedData } from './seed';
import type { Account, Transaction } from './types';

const acct = (id: string, onBudget: boolean): Account => ({
  id, name: id, kind: onBudget ? 'chequing' : 'investment', onBudget, closed: false,
  sortOrder: 0, note: '', updatedAt: 1, deleted: false,
});
const chq = acct('chq', true);
const card = acct('card', true);
const inv = acct('inv', false);
const loan = acct('loan', false);
const byId = new Map([chq, card, inv, loan].map((a) => [a.id, a]));

const tx = (over: Partial<Transaction>): Transaction => ({
  id: 't', accountId: 'chq', date: '2026-09-04', memo: '', amount: -100, cleared: 'cleared',
  status: 'ok', source: { kind: 'manual', batchId: 'b' }, lines: [{ categoryId: 'groc', amount: -100, memo: '' }],
  updatedAt: 1, deleted: false, ...over,
});

describe('needsCategory and lineEffect', () => {
  test('plain spend from an on-budget account', () => {
    const line = { amount: -100, memo: '' };
    expect(needsCategory(line, chq, undefined)).toBe(true);
    expect(lineEffect(line, chq, undefined)).toBe(-100);
  });
  test('plain row in an off-budget account never touches the budget', () => {
    const line = { amount: -100, memo: '' };
    expect(needsCategory(line, inv, undefined)).toBe(false);
    expect(lineEffect(line, inv, undefined)).toBe(0);
  });
  test('transfer between two on-budget accounts has no category and no effect', () => {
    const line = { transferAccountId: 'card', amount: -380, memo: '' };
    expect(needsCategory(line, chq, card)).toBe(false);
    expect(lineEffect(line, chq, card)).toBe(0);
  });
  test('transfer from on-budget to off-budget leaves the budget by the line amount', () => {
    const line = { transferAccountId: 'inv', categoryId: 'save', amount: -500, memo: '' };
    expect(needsCategory(line, chq, inv)).toBe(true);
    expect(lineEffect(line, chq, inv)).toBe(-500);
  });
  test('transfer entered on the off-budget side into the budget is negated', () => {
    const line = { transferAccountId: 'chq', categoryId: 'rta', amount: -500, memo: '' };
    expect(needsCategory(line, inv, chq)).toBe(true);
    expect(lineEffect(line, inv, chq)).toBe(500);
  });
  test('transfer between two off-budget accounts is invisible', () => {
    const line = { transferAccountId: 'loan', amount: -500, memo: '' };
    expect(needsCategory(line, inv, loan)).toBe(false);
    expect(lineEffect(line, inv, loan)).toBe(0);
  });
});

describe('validateTransaction', () => {
  test('a well-formed spend is valid', () => {
    expect(validateTransaction(tx({}), byId)).toEqual([]);
  });
  test('lines must sum to the amount', () => {
    expect(validateTransaction(tx({ lines: [{ categoryId: 'groc', amount: -90, memo: '' }] }), byId))
      .toContain('lines sum to -90, amount is -100');
  });
  test('an ok transaction needs a category where the budget is touched', () => {
    expect(validateTransaction(tx({ lines: [{ amount: -100, memo: '' }] }), byId))
      .toContain('line 1 needs a category');
  });
  test('a new transaction may leave the category empty', () => {
    expect(validateTransaction(tx({ status: 'new', lines: [{ amount: -100, memo: '' }] }), byId)).toEqual([]);
  });
  test('a category where the budget is not touched is allowed and reporting-only', () => {
    const line = { transferAccountId: 'card', categoryId: 'groc', amount: -100, memo: '' };
    expect(validateTransaction(tx({ lines: [line] }), byId)).toEqual([]);
    expect(lineEffect(line, chq, card)).toBe(0);
    const drift = { categoryId: 'invincome', amount: 1234, memo: '' };
    expect(validateTransaction(tx({ accountId: 'inv', amount: 1234, lines: [drift] }), byId)).toEqual([]);
    expect(lineEffect(drift, inv, undefined)).toBe(0);
  });
  test('a transfer to the same account and to an unknown account are rejected', () => {
    expect(validateTransaction(tx({ lines: [{ transferAccountId: 'chq', amount: -100, memo: '' }] }), byId))
      .toContain('line 1 transfers to its own account');
    expect(validateTransaction(tx({ lines: [{ transferAccountId: 'nope', amount: -100, memo: '' }] }), byId))
      .toContain('line 1 transfers to unknown account nope');
  });
  test('an unknown account is rejected', () => {
    expect(validateTransaction(tx({ accountId: 'nope' }), byId)).toContain('unknown account nope');
  });
});

describe('accountBalances', () => {
  test('own rows, transfers on both sides, cleared vs working, tombstones ignored', () => {
    const rows: Transaction[] = [
      tx({ id: 'a', amount: 1000, lines: [{ categoryId: 'rta', amount: 1000, memo: '' }] }),
      tx({ id: 'b', amount: -380, cleared: 'uncleared',
        lines: [{ transferAccountId: 'card', amount: -380, memo: '', farCleared: 'cleared' }] }),
      tx({ id: 'c', accountId: 'card', amount: -200, lines: [{ categoryId: 'groc', amount: -200, memo: '' }] }),
      tx({ id: 'd', amount: -999, deleted: true }),
    ];
    const b = accountBalances([chq, card, inv, loan], rows);
    expect(b.get('chq')).toEqual({ working: 620, cleared: 1000 });
    expect(b.get('card')).toEqual({ working: 180, cleared: 180 });
    expect(b.get('inv')).toEqual({ working: 0, cleared: 0 });
  });
  test('as of a date, rows dated after it count on neither side', () => {
    const rows: Transaction[] = [
      tx({ id: 'a', date: '2026-09-01', amount: 1000, lines: [{ categoryId: 'rta', amount: 1000, memo: '' }] }),
      tx({ id: 'b', date: '2026-09-20', amount: -380, lines: [{ transferAccountId: 'card', amount: -380, memo: '', farCleared: 'cleared' }] }),
    ];
    expect(accountBalances([chq, card], rows, '2026-09-10').get('chq')).toEqual({ working: 1000, cleared: 1000 });
    expect(accountBalances([chq, card], rows, '2026-09-10').get('card')).toEqual({ working: 0, cleared: 0 });
    expect(accountBalances([chq, card], rows, '2026-09-20').get('card')!.working).toBe(380);
  });
});

describe('ledgerRows', () => {
  const s = seedData('2026-09');
  test('the card ledger shows the incoming transfer as a far row and runs to the balance', () => {
    const rows = ledgerRows('acc_card', s.transactions);
    const far = rows.find((r) => r.far)!;
    expect(far).toMatchObject({ txId: 'seed_t10', id: 'seed_t10:0', ownerAccountId: 'acc_chq', amount: 38000, cleared: 'cleared', kind: { type: 'transfer', accountId: 'acc_chq' } });
    expect(rows[0]!.running).toBe(accountBalances(s.accounts, s.transactions).get('acc_card')!.working);
    expect(rows.map((r) => r.date)).toEqual([...rows.map((r) => r.date)].sort().reverse());
    expect(rows.find((r) => r.txId === 'seed_t15')).toMatchObject({ status: 'new', kind: { type: 'category' }, payeeId: 'pay_grocer' });
  });
  test('an owner ledger shows the transfer once with its category, and the off-budget side sees it too', () => {
    const chq = ledgerRows('acc_chq', s.transactions);
    expect(chq.filter((r) => r.txId === 'seed_t6')).toHaveLength(1);
    expect(chq.find((r) => r.txId === 'seed_t6')!.kind).toEqual({ type: 'transfer', accountId: 'acc_inv', categoryId: 'cat_save' });
    const inv = ledgerRows('acc_inv', s.transactions);
    expect(inv).toHaveLength(1);
    expect(inv[0]).toMatchObject({ far: true, amount: 50000, running: 50000 });
  });
  test('tombstones are skipped and a split is labelled by its line count', () => {
    const split: Transaction = { ...s.transactions[0]!, id: 'sp', lines: [{ categoryId: 'a', amount: 100, memo: '' }, { categoryId: 'b', amount: 300, memo: '' }], amount: 400 };
    const rows = ledgerRows('acc_chq', [split, { ...s.transactions[1]!, deleted: true }]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.kind).toEqual({ type: 'split', lines: 2 });
  });
});

describe('limitToShow', () => {
  test('keeps the window when the row is already shown or absent', () => {
    expect(limitToShow(0, 100, 100)).toBe(100);
    expect(limitToShow(99, 100, 100)).toBe(100);
    expect(limitToShow(-1, 100, 100)).toBe(100);
    expect(limitToShow(150, 300, 100)).toBe(300);
  });
  test('widens to the page that holds the row', () => {
    expect(limitToShow(100, 100, 100)).toBe(200);
    expect(limitToShow(250, 100, 100)).toBe(300);
    expect(limitToShow(299, 100, 100)).toBe(300);
  });
});

describe('kindOf', () => {
  const groc = { categoryId: 'cat_groc', amount: -650, memo: '' };
  const toPartner = { transferAccountId: 'acc_p', amount: -350, memo: '' };
  test('a split shows as one', () => {
    expect(kindOf([groc, { categoryId: 'cat_fun', amount: -350, memo: '' }])).toEqual({ type: 'split', lines: 2 });
  });
  test('a row shared with a person shows as the category it books the user\'s part to', () => {
    expect(kindOf([groc, toPartner], { accountId: 'acc_p' })).toEqual({ type: 'category', categoryId: 'cat_groc' });
  });
  test('a share whose lines hold more than the user\'s part and the partner\'s still shows as a split', () => {
    expect(kindOf([groc, { categoryId: 'cat_fun', amount: -100, memo: '' }, toPartner], { accountId: 'acc_p' })).toEqual({ type: 'split', lines: 3 });
  });
  test('a share the partner paid all of shows as the transfer it is', () => {
    expect(kindOf([toPartner], { accountId: 'acc_p' })).toEqual({ type: 'transfer', accountId: 'acc_p' });
  });
  test('a transfer to some other account is not taken for the partner\'s part', () => {
    expect(kindOf([groc, { ...toPartner, transferAccountId: 'acc_sav' }], { accountId: 'acc_p' })).toEqual({ type: 'split', lines: 2 });
  });
});
