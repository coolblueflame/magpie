import { describe, expect, test } from 'vitest';
import { alreadyEntered, cardAccount, receiptOf, sameReceipt } from './receipts';
import type { Account, Transaction } from './types';

const account = (id: string, kind: Account['kind'], cards?: string[]): Account => ({
  id, updatedAt: 0, editedAt: 0, deleted: false, name: id, kind, onBudget: true, closed: false, sortOrder: 0, note: '',
  ...(cards ? { cards } : {}),
});
const row = (id: string, accountId: string, date: string, amount: number, deleted = false): Transaction => ({
  id, updatedAt: 0, editedAt: 0, deleted, accountId, date, amount, memo: '', cleared: 'uncleared', status: 'ok',
  source: { kind: 'manual', batchId: 'm' }, lines: [{ amount, memo: '' }],
});

describe('receiptOf', () => {
  test('gives the stored receipt while the amount is still the share of it, and nothing once the amount was changed by hand', () => {
    const stored = { ...row('r', 'acc_partner', '2026-03-10', -1684), receipt: { total: 4210, percent: 60 } };
    expect(receiptOf(stored)).toEqual({ total: 4210, percent: 60 });
    expect(receiptOf({ ...stored, amount: -2000 })).toBeUndefined();
    expect(receiptOf(row('plain', 'acc_partner', '2026-03-10', -1684))).toBeUndefined();
  });
  test('sameReceipt allows for a percent read back as 100 minus a fraction', () => {
    expect(sameReceipt({ total: 8000, percent: 12.1 }, { total: 8000, percent: 100 - 87.9 })).toBe(true);
    expect(sameReceipt({ total: 8000, percent: 12 }, { total: 8000, percent: 13 })).toBe(false);
    expect(sameReceipt(undefined, { total: 8000, percent: 12 })).toBe(false);
  });
});

describe('alreadyEntered', () => {
  const partner = account('acc_partner', 'person');
  const chq = account('acc_chq', 'chequing');

  const ids = (r: ReturnType<typeof alreadyEntered>) => r.map((x) => `${x.tx.id}${x.fits ? '*' : ''}`);

  test('in a person account, a row fits when it is your share of the total at some whole percent; fits first, then nearest date', () => {
    const rows = [
      row('half', 'acc_partner', '2026-03-12', -2105),   // 50% of 42.10
      row('all', 'acc_partner', '2026-03-08', -4210),    // 100% yours
      row('sixty', 'acc_partner', '2026-03-10', -1684),  // their 60%: yours is 16.84
      row('odd', 'acc_partner', '2026-03-10', -2111),    // no whole percent of 42.10 gives 21.11
    ];
    // half and all are both two days out: the earlier date goes first.
    expect(ids(alreadyEntered(rows, partner, '2026-03-10', -4210))).toEqual(['sixty*', 'all*', 'half*', 'odd']);
  });

  test('every row within four days of the receipt, in that account, not deleted, whatever its amount', () => {
    const rows = [
      row('in', 'acc_partner', '2026-03-14', -999),
      row('late', 'acc_partner', '2026-03-15', -2105),
      row('early', 'acc_partner', '2026-03-05', -2105),
      row('other', 'acc_chq', '2026-03-10', -2105),
      row('gone', 'acc_partner', '2026-03-10', -2105, true),
      row('back', 'acc_partner', '2026-03-06', -1),
    ];
    expect(ids(alreadyEntered(rows, partner, '2026-03-10', -4210))).toEqual(['back', 'in']);
  });

  test('in any other account, only the exact total fits', () => {
    const rows = [row('same', 'acc_chq', '2026-03-11', -4210), row('half', 'acc_chq', '2026-03-10', -2105)];
    expect(ids(alreadyEntered(rows, chq, '2026-03-10', -4210))).toEqual(['same*', 'half']);
  });

  test('with no total yet, nearby rows still show and none fits', () => {
    expect(ids(alreadyEntered([row('z', 'acc_partner', '2026-03-10', -500)], partner, '2026-03-10', 0))).toEqual(['z']);
  });
});

describe('cardAccount', () => {
  const accounts = [account('acc_partner', 'person', ['1111', '2222']), account('acc_visa', 'credit', ['3333']),
    { ...account('acc_old', 'credit', ['4444']), closed: true }];

  test('finds the open account a card ending belongs to', () => {
    expect(cardAccount(accounts, '2222')?.id).toBe('acc_partner');
    expect(cardAccount(accounts, '3333')?.id).toBe('acc_visa');
  });

  test('nothing for an unknown ending, a closed account, or fewer than four digits', () => {
    expect(cardAccount(accounts, '9999')).toBeNull();
    expect(cardAccount(accounts, '4444')).toBeNull();
    expect(cardAccount(accounts, '222')).toBeNull();
  });
});
