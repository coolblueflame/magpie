import { describe, expect, test } from 'vitest';
import { alreadyEntered, cardAccount, dateFromRows, editedReceipt, receiptOf, receiptEditable, sameReceipt } from './receipts';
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

describe('dateFromRows', () => {
  const card = account('acc_card', 'credit');
  const other = account('acc_other', 'credit');

  test('picks the read date that one row of the same amount backs', () => {
    const rows = [row('a', 'acc_card', '2026-11-09', -17755), row('b', 'acc_card', '2026-07-20', -500)];
    expect(dateFromRows(['2026-11-07', '2026-07-11'], 17755, card, rows)).toEqual({ date: '2026-11-07', row: rows[0] });
  });

  test('gives nothing when rows back more than one date, or one date twice', () => {
    expect(dateFromRows(['2026-11-07', '2026-07-11'], 17755, card,
      [row('a', 'acc_card', '2026-11-08', -17755), row('b', 'acc_card', '2026-07-12', -17755)])).toBeNull();
    expect(dateFromRows(['2026-11-07', '2026-07-11'], 17755, card,
      [row('a', 'acc_card', '2026-11-08', -17755), row('b', 'acc_card', '2026-11-09', -17755)])).toBeNull();
  });

  test('ignores rows in other accounts, of other amounts, deleted, or too far away', () => {
    expect(dateFromRows(['2026-11-07'], 17755, card, [
      row('a', 'acc_other', '2026-11-07', -17755), row('b', 'acc_card', '2026-11-07', -17756),
      row('c', 'acc_card', '2026-11-07', -17755, true), row('d', 'acc_card', '2026-11-20', -17755),
    ])).toBeNull();
    expect(dateFromRows(['2026-11-07'], 17755, other, [row('a', 'acc_other', '2026-11-07', -17755)])).not.toBeNull();
  });
});
describe('editedReceipt', () => {
  const stored = { total: 2899, percent: 50 };
  test('with the receipt and the amount unchanged nothing is sent, so a memo edit never re-checks the share', () => {
    expect(editedReceipt(stored, { total: 2899, percent: 50 }, false, false)).toBeUndefined();
  });
  test('a changed receipt, a new one, or a changed amount sends the receipt, so the store checks the share', () => {
    expect(editedReceipt(stored, { total: 3000, percent: 50 }, false, false)).toEqual({ total: 3000, percent: 50 });
    expect(editedReceipt(undefined, { total: 1588, percent: 35 }, false, false)).toEqual({ total: 1588, percent: 35 });
    expect(editedReceipt(stored, { total: 2899, percent: 50 }, false, true)).toEqual({ total: 2899, percent: 50 });
  });
  test('a cleared total removes a stored receipt, and does nothing to a row without one', () => {
    expect(editedReceipt(stored, null, true, true)).toBeNull();
    expect(editedReceipt(undefined, null, true, false)).toBeUndefined();
    expect(editedReceipt(stored, null, false, false)).toBeUndefined();
  });
});

describe('receiptEditable', () => {
  const t = (over: Partial<Transaction>): Transaction => ({
    id: 't', updatedAt: 1, deleted: false, accountId: 'p', date: '2026-08-04', memo: '', amount: -1032, cleared: 'uncleared', status: 'ok',
    source: { kind: 'manual', batchId: 'manual' }, lines: [], ...over,
  });
  test('a row entered in Magpie can take a receipt; one from the sheet, a file or YNAB cannot', () => {
    expect(receiptEditable(t({}))).toBe(true);
    expect(receiptEditable(t({ externalId: 'sheet:sh_1', source: { kind: 'sheet', batchId: 's' } }))).toBe(false);
    expect(receiptEditable(t({ externalId: 'sheet:sh_1' }))).toBe(false);
    expect(receiptEditable(t({ externalId: 'ynab:1', source: { kind: 'ynab', batchId: 'y' } }))).toBe(false);
  });
});
