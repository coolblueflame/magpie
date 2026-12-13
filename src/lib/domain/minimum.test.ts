import { describe, expect, test } from 'vitest';
import { lowBalances } from './minimum';
import type { Account, Transaction } from './types';

const acct = (id: string, sortOrder: number, extra: Partial<Account> = {}): Account =>
  ({ id, name: id, kind: 'chequing', onBudget: true, closed: false, sortOrder, note: '', updatedAt: 1, deleted: false, ...extra });
const tx = (id: string, accountId: string, amount: number, extra: Partial<Transaction> = {}): Transaction =>
  ({ id, accountId, date: '2026-12-01', memo: '', amount, cleared: 'uncleared', status: 'ok', source: { kind: 'manual', batchId: 'b' }, lines: [{ amount, memo: '' }], updatedAt: 1, deleted: false, ...extra });

describe('lowBalances', () => {
  test('lists open accounts whose working balance is under their minimum, in list order, with the gap', () => {
    const accounts = [
      acct('joint', 1, { minBalance: 250000 }),
      acct('spend', 0, { minBalance: 10000 }),
      acct('plain', 2),
    ];
    const transactions = [
      // Uncleared rows count: the working balance is what the minimum guards.
      tx('a', 'joint', 300000), tx('b', 'joint', -82334),
      tx('c', 'spend', 5000),
      tx('d', 'plain', -100),
    ];
    expect(lowBalances(accounts, transactions)).toEqual([
      { accountId: 'spend', balance: 5000, minimum: 10000, short: 5000 },
      { accountId: 'joint', balance: 217666, minimum: 250000, short: 32334 },
    ]);
  });

  test('a balance at or above the minimum, a closed account and a deleted row raise nothing', () => {
    const accounts = [acct('even', 0, { minBalance: 5000 }), acct('shut', 1, { minBalance: 5000, closed: true })];
    const transactions = [tx('a', 'even', 5000), tx('b', 'even', -9000, { deleted: true })];
    expect(lowBalances(accounts, transactions)).toEqual([]);
  });

  test('a transfer out of the account lowers it, and a minimum of zero flags an overdraft', () => {
    const accounts = [acct('chq', 0, { minBalance: 0 }), acct('mort', 1, { kind: 'loan', onBudget: false })];
    const transactions = [tx('a', 'chq', -100, { lines: [{ amount: -100, memo: '', transferAccountId: 'mort' }] })];
    expect(lowBalances(accounts, transactions)).toEqual([{ accountId: 'chq', balance: -100, minimum: 0, short: 100 }]);
  });
});
