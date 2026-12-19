import { describe, expect, test } from 'vitest';
import { joinAsTransfer, transferTwin } from './transferPair';
import type { Account, Transaction } from './types';

const st = { updatedAt: 1, editedAt: 1, deleted: false };
const account = (id: string, over: Partial<Account> = {}): Account => ({ ...st, id, name: id, kind: 'chequing', onBudget: true, closed: false, sortOrder: 0, note: '', ...over });
const accountsById = new Map([account('chq'), account('card', { kind: 'credit' }), account('save'), account('brokerage', { kind: 'investment', onBudget: false })].map((a) => [a.id, a]));

/** The card's side of a $250 payment, waiting in Review. */
function cardSide(over: Partial<Transaction> = {}): Transaction {
  return { ...st, id: 'c1', accountId: 'card', date: '2026-12-08', memo: '', amount: 25000, cleared: 'cleared', status: 'new',
    externalId: 'fitid:CARD1', source: { kind: 'ofx', batchId: 'b' }, lines: [{ amount: 25000, memo: '' }], ...over };
}
/** The chequing side, already confirmed under some category. */
function chqSide(over: Partial<Transaction> = {}): Transaction {
  return { ...st, id: 'q1', accountId: 'chq', date: '2026-12-06', memo: '', amount: -25000, cleared: 'uncleared', status: 'ok',
    externalId: 'fitid:CHQ1', source: { kind: 'ofx', batchId: 'b2' }, lines: [{ amount: -25000, memo: '', categoryId: 'misc' }], ...over };
}
const twin = (tx: Transaction, all: Transaction[]) => transferTwin(tx, all, accountsById, '2026-09')?.id;

describe('transferTwin', () => {
  test('finds the opposite amount in another account within a week', () => {
    expect(twin(cardSide(), [cardSide(), chqSide()])).toBe('q1');
    expect(twin(cardSide(), [cardSide(), chqSide({ date: '2026-12-15' })])).toBe('q1');
  });
  test('ignores the same sign, another amount, the same account, or more than a week apart', () => {
    expect(twin(cardSide(), [cardSide(), chqSide({ amount: 25000, lines: [{ amount: 25000, memo: '' }] })])).toBeUndefined();
    expect(twin(cardSide(), [cardSide(), chqSide({ amount: -24999, lines: [{ amount: -24999, memo: '' }] })])).toBeUndefined();
    expect(twin(cardSide(), [cardSide(), chqSide({ accountId: 'card' })])).toBeUndefined();
    expect(twin(cardSide(), [cardSide(), chqSide({ date: '2026-11-30' })])).toBeUndefined();
  });
  test('ignores a twin that is already a transfer, split, shared, deleted, a receipt, or before the cutover', () => {
    const none = (over: Partial<Transaction>) => expect(twin(cardSide(), [cardSide(), chqSide(over)])).toBeUndefined();
    none({ lines: [{ amount: -25000, memo: '', transferAccountId: 'save' }] });
    none({ lines: [{ amount: -20000, memo: '', categoryId: 'a' }, { amount: -5000, memo: '', categoryId: 'b' }] });
    none({ shared: { accountId: 'p', percent: 35 } });
    none({ deleted: true });
    none({ receipt: { total: 25000, percent: 35 } });
    expect(transferTwin(cardSide({ date: '2026-09-02' }), [cardSide({ date: '2026-09-02' }), chqSide({ date: '2026-08-31' })], accountsById, '2026-09')).toBeUndefined();
    // The row itself must qualify too.
    expect(twin(cardSide({ lines: [{ amount: 25000, memo: '', transferAccountId: 'save' }] }), [chqSide()])).toBeUndefined();
  });
  test('a charge on a credit card is never half of a transfer; a payment into it is', () => {
    // A $100 card purchase and a $100 deposit in chequing the same week are two unrelated rows.
    const charge = cardSide({ amount: -10000, lines: [{ amount: -10000, memo: '' }] });
    const deposit = chqSide({ amount: 10000, lines: [{ amount: 10000, memo: '' }] });
    expect(twin(charge, [charge, deposit])).toBeUndefined();
    expect(twin(deposit, [charge, deposit])).toBeUndefined();
    expect(twin(chqSide(), [cardSide(), chqSide()])).toBe('c1');
  });
  test('prefers the closest date, then a row still in Review', () => {
    const far = chqSide({ id: 'far', date: '2026-12-02' });
    expect(twin(cardSide(), [far, chqSide()])).toBe('q1');
    const reviewed = chqSide({ id: 'r', status: 'new' });
    expect(twin(cardSide(), [chqSide(), reviewed])).toBe('r');
  });
});

describe('joinAsTransfer', () => {
  test('keeps the row as a transfer to the twin\'s account, carrying the twin\'s bank id and cleared state, and deletes the twin', () => {
    const [keep, gone] = joinAsTransfer(cardSide({ memo: 'auto pay' }), chqSide(), accountsById);
    expect(keep).toEqual({ id: 'c1', patch: { status: 'ok', lines: [{ amount: 25000, memo: '', transferAccountId: 'chq', farExternalId: 'fitid:CHQ1', farCleared: 'uncleared' }] } });
    expect(gone).toEqual({ id: 'q1', patch: { deleted: true } });
  });
  test('the kept row keeps its tax', () => {
    const [keep] = joinAsTransfer(cardSide({ lines: [{ amount: 25000, memo: '', tax: { gst: 10, pst: 0 } }] }), chqSide(), accountsById);
    expect(keep.patch.lines![0]!.tax).toEqual({ gst: 10, pst: 0 });
  });
  test('tax typed only on the twin moves to the kept row; the kept row\'s own tax wins', () => {
    const taxedTwin = chqSide({ lines: [{ amount: -25000, memo: '', tax: { gst: 7, pst: 3 } }] });
    expect(joinAsTransfer(cardSide(), taxedTwin, accountsById)[0].patch.lines![0]!.tax).toEqual({ gst: 7, pst: 3 });
    const both = joinAsTransfer(cardSide({ lines: [{ amount: 25000, memo: '', tax: { gst: 10, pst: 0 } }] }), taxedTwin, accountsById);
    expect(both[0].patch.lines![0]!.tax).toEqual({ gst: 10, pst: 0 });
  });
  test('a twin with no bank id leaves the far side without one', () => {
    const [keep] = joinAsTransfer(cardSide(), chqSide({ externalId: undefined }), accountsById);
    expect(keep.patch.lines![0]).toEqual({ amount: 25000, memo: '', transferAccountId: 'chq', farCleared: 'uncleared' });
  });
  test('a transfer with a tracking account keeps a budget category from either side, or stays in Review for one', () => {
    const intoBrokerage = chqSide({ id: 'b1', accountId: 'brokerage', lines: [{ amount: -25000, memo: '' }] });
    const [keep] = joinAsTransfer(cardSide({ lines: [{ amount: 25000, memo: '', categoryId: 'inv' }] }), intoBrokerage, accountsById);
    expect(keep.patch).toMatchObject({ status: 'ok', lines: [{ transferAccountId: 'brokerage', categoryId: 'inv' }] });
    const [bare] = joinAsTransfer(cardSide(), intoBrokerage, accountsById);
    expect(bare.patch.status).toBe('new');
    // Between two budget accounts the category is dropped: the move is not spending.
    const [plain] = joinAsTransfer(cardSide(), chqSide(), accountsById);
    expect(plain.patch.lines![0]!.categoryId).toBeUndefined();
  });
});
