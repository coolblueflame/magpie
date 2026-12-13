import { describe, expect, test } from 'vitest';
import { expectedFileBalance, splitLoanInterest, statedInterest } from './loanImport';
import { planImport, type ImportCandidate, type ImportState, type PlanEdit } from './importPlan';
import type { Account, LoanTerms, Transaction } from './types';

const src = { kind: 'ofx' as const, batchId: 'b1' };
const cand = (externalId: string, amount: number, descriptor: string, memo = '', date = '2026-11-06'): ImportCandidate =>
  ({ externalId, date, amount, descriptor, memo, source: src });
const terms = (over: Partial<LoanTerms> = {}): LoanTerms => ({ annualRatePct: 5, standardPayment: 50000, generateInterest: false, interestDay: 1, ...over });
const account = (over: Partial<Account> = {}): Account =>
  ({ id: 'loan', updatedAt: 0, deleted: false, name: 'House', kind: 'loan', onBudget: false, closed: false, sortOrder: 0, note: '', ...over });

describe('statedInterest', () => {
  test('reads the amount after the label, with thousands separators, ignoring case', () => {
    expect(statedInterest('Principal 210.40 Interest Payment 512.94', 'Interest Payment')).toBe(51294);
    expect(statedInterest('Contest credit Interest Payment 1,234.56', 'Interest Payment')).toBe(123456);
    expect(statedInterest('principal 1.00 INTEREST PAYMENT 2.50', 'Interest Payment')).toBe(250);
  });
  test('escapes the label and needs an amount right after it', () => {
    expect(statedInterest('Int. (paid) $12.34', 'Int. (paid)')).toBe(1234);
    expect(statedInterest('Intx (paid) 12.34', 'Int. (paid)')).toBeNull();
    expect(statedInterest('Interest Payment due soon', 'Interest Payment')).toBeNull();
  });
});

describe('splitLoanInterest', () => {
  test('a payment stating its interest gains an interest row right after it', () => {
    const pay = cand('fitid:1', 72334, 'Transfer in', 'Principal 210.40 Interest Payment 512.94');
    const other = cand('fitid:2', 10000, 'Prepayment', 'Principal 100.00');
    expect(splitLoanInterest([pay, other], account())).toEqual([
      pay,
      { externalId: 'fitid:1:interest', date: pay.date, amount: -51294, descriptor: 'Interest', memo: pay.memo, source: src },
      other,
    ]);
  });
  test('the label may sit in the descriptor (NAME) rather than the memo', () => {
    const pay = cand('fitid:3', 60000, 'Loan Payment Interest Payment 140.00', 'Principal 460.00');
    expect(splitLoanInterest([pay], account())[1]).toMatchObject({ externalId: 'fitid:3:interest', amount: -14000 });
    const pay2 = cand('fitid:4', 60000, 'Loan Payment Principal 460.00', 'Interest Payment 140.00');
    expect(splitLoanInterest([pay2], account())[1]).toMatchObject({ amount: -14000 });
  });
  test('a credit that is all interest splits to a zero principal', () => {
    const pay = cand('fitid:5', 90000, 'Contest', 'Interest Payment 900.00');
    expect(splitLoanInterest([pay], account()).map((c) => c.amount)).toEqual([90000, -90000]);
  });
  test('the label is per account and an empty label turns the split off', () => {
    const pay = cand('fitid:6', 50000, 'Payment', 'Int chg 120.00');
    expect(splitLoanInterest([pay], account({ loan: terms({ interestLabel: 'Int chg' }) }))).toHaveLength(2);
    expect(splitLoanInterest([pay], account())).toHaveLength(1);
    const std = cand('fitid:7', 50000, 'Payment', 'Interest Payment 120.00');
    expect(splitLoanInterest([std], account({ loan: terms({ interestLabel: '' }) }))).toEqual([std]);
  });
  test('rows left whole: interest above the payment, debits, generated interest, non-loan accounts', () => {
    const over = cand('fitid:8', 10000, 'Payment', 'Interest Payment 200.00');
    const debit = cand('fitid:9', -10000, 'Fee', 'Interest Payment 50.00');
    expect(splitLoanInterest([over, debit], account())).toEqual([over, debit]);
    const pay = cand('fitid:10', 50000, 'Payment', 'Interest Payment 120.00');
    expect(splitLoanInterest([pay], account({ loan: terms({ generateInterest: true }) }))).toEqual([pay]);
    expect(splitLoanInterest([pay], account({ kind: 'other' }))).toEqual([pay]);
  });
});

describe('expectedFileBalance', () => {
  test('a loan file states what is owed; Magpie shows a loan as negative whatever sign the bank uses', () => {
    expect(expectedFileBalance(account(), 31000000)).toBe(-31000000);
    expect(expectedFileBalance(account(), -500)).toBe(-500);
    expect(expectedFileBalance(account({ kind: 'chequing' }), 1234)).toBe(1234);
  });
});

describe('a loan file through planImport', () => {
  const chequing = account({ id: 'chq', name: 'Joint', kind: 'chequing' });
  const tx = (over: Partial<Transaction>): Transaction => ({
    id: 't', updatedAt: 0, deleted: false, accountId: 'loan', date: '2026-11-06', memo: '', amount: 0, cleared: 'cleared', status: 'ok',
    source: { kind: 'manual', batchId: 'manual' }, lines: [], ...over,
  });
  const opening = tx({ id: 'open', date: '2026-01-01', amount: -1000000, lines: [{ amount: -1000000, memo: '' }] });
  // The paying account's row, already turned into a transfer to the loan by hand.
  const transfer = tx({ id: 'xfer', accountId: 'chq', externalId: 'fitid:chq-1', amount: -72334, lines: [{ transferAccountId: 'loan', amount: -72334, memo: '' }] });
  const apply = (state: ImportState, edits: PlanEdit[]): ImportState => {
    const rows = new Map(state.transactions.map((t) => [t.id, t]));
    for (const e of edits) {
      if (e.table !== 'transactions') continue;
      if ('create' in e) rows.set(e.id, { id: e.id, updatedAt: 1, deleted: false, ...e.create } as Transaction);
      else rows.set(e.id, { ...rows.get(e.id)!, ...e.patch } as Transaction);
    }
    return { ...state, transactions: [...rows.values()] };
  };

  test('a payment links to its transfer, the interest row is new, and the same file again changes nothing', () => {
    const loan = account();
    let state: ImportState = { transactions: [opening, transfer], payees: [], accountsById: new Map([[loan.id, loan], [chequing.id, chequing]]) };
    const file = splitLoanInterest([cand('fitid:1', 72334, 'Transfer in', 'Principal 210.40 Interest Payment 512.94')], loan);
    let n = 0;
    const plan = planImport(file, 'loan', state, () => `id${++n}`);
    expect(plan.matched.map((m) => [m.candidate.externalId, m.txId, m.side])).toEqual([['fitid:1', 'xfer', 'far']]);
    expect(plan.created.map((c) => [c.externalId, c.amount])).toEqual([['fitid:1:interest', -51294]]);
    state = apply(state, plan.edits);
    const again = planImport(file, 'loan', state, () => `id${++n}`);
    expect(again.summary).toBe('2 in file: 2 already imported, 0 matched, 0 new');
    expect(again.edits).toEqual([]);
  });
});
