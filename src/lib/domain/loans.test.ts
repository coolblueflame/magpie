import { describe, expect, test } from 'vitest';
import { dueInterest, interestRowId, monthlyInterest, periodInterest, projectLoan, whatIf } from './loans';
import { monthsBetween } from './month';
import type { Account, Line, LoanTerms, Transaction } from './types';

const terms = (over: Partial<LoanTerms> = {}): LoanTerms => ({ annualRatePct: 12, standardPayment: 10000, generateInterest: true, interestDay: 1, ...over });

describe('loan arithmetic', () => {
  test('monthly interest rounds half away from zero and is zero when nothing is owed', () => {
    expect(monthlyInterest(100000, 12)).toBe(1000);
    expect(monthlyInterest(100050, 12)).toBe(1001);   // 1000.5
    expect(monthlyInterest(0, 12)).toBe(0);
    expect(monthlyInterest(-500, 12)).toBe(0);
  });
  test('a zero-rate schedule pays down in equal steps', () => {
    const p = projectLoan(100000, terms({ annualRatePct: 0, standardPayment: 40000 }), '2026-09');
    expect(p.steps.map((s) => s.owed)).toEqual([60000, 20000, 0]);
    expect(p).toMatchObject({ payoffMonth: '2026-11', months: 3, totalInterest: 0, stalls: false });
  });
  test('interest accrues before each payment', () => {
    const p = projectLoan(100000, terms(), '2026-09');
    expect(p.steps[0]).toEqual({ month: '2026-09', interest: 1000, payment: 10000, owed: 91000 });
    expect(p.payoffMonth).not.toBeNull();
    expect(p.totalInterest).toBeGreaterThan(0);
    expect(p.steps[p.steps.length - 1]!.owed).toBe(0);
  });
  test('a lump sum saves months and interest', () => {
    const w = whatIf(100000, terms(), '2026-09', 50000);
    expect(w.monthsSaved).toBeGreaterThan(0);
    expect(w.interestSaved).toBeGreaterThan(0);
    expect(w.withLump.months + w.monthsSaved).toBe(w.base.months);
    const all = whatIf(100000, terms(), '2026-09', 100000);
    expect(all.withLump).toMatchObject({ months: 0, payoffMonth: '2026-09' });
  });
  test('a payment that cannot outrun the interest stalls instead of looping', () => {
    const p = projectLoan(100000, terms({ standardPayment: 1000 }), '2026-09');
    expect(p).toMatchObject({ stalls: true, payoffMonth: null, months: 0 });
  });
});

describe('payment schedule and compounding', () => {
  const owed = 25000000;
  const twoWeeks = { every: 'two-weeks' as const, anchor: '2026-12-04' };
  test('interest per period follows the schedule and the compounding', () => {
    // Semi-annual compounding over 14/365 of a year; the other readings of "every two weeks
    // at 4.5%" (simple daily 43151, 1/26 of a year 42826) do not reproduce a lender's rows.
    expect(periodInterest(owed, terms({ annualRatePct: 4.5, schedule: twoWeeks, compounding: 'semiannual' }))).toBe(42709);
    expect(periodInterest(owed, terms({ annualRatePct: 4.5, schedule: twoWeeks, compounding: 'monthly' }))).toBe(43107);
    expect(periodInterest(owed, terms({ annualRatePct: 4.5, compounding: 'semiannual' }))).toBe(92883);
    expect(periodInterest(owed, terms({ annualRatePct: 4.5 }))).toBe(93750);
    expect(periodInterest(owed, terms({ annualRatePct: 4.5, schedule: { every: 'month' }, compounding: 'monthly' }))).toBe(monthlyInterest(owed, 4.5));
    expect(periodInterest(0, terms({ annualRatePct: 4.5, schedule: twoWeeks, compounding: 'semiannual' }))).toBe(0);
  });
  test('a two-week loan steps payment by payment from the first payment after today', () => {
    const t = terms({ annualRatePct: 4.5, standardPayment: 50000, schedule: twoWeeks, compounding: 'semiannual' });
    const p = projectLoan(owed, t, '2026-12', { today: '2026-12-12' });
    expect(p.steps.slice(0, 3)).toEqual([
      { date: '2026-12-18', month: '2026-12', interest: 42709, payment: 50000, owed: 24992709 },
      { date: '2027-01-01', month: '2027-01', interest: 42696, payment: 50000, owed: 24985405 },
      { date: '2027-01-15', month: '2027-01', interest: 42684, payment: 50000, owed: 24978089 },
    ]);
    expect(p.steps[p.steps.length - 1]!.owed).toBe(0);
    expect(p.payments).toBe(p.steps.length);
    // Months count from the projection's first month through the payoff month.
    expect(p.months).toBe(monthsBetween('2026-12', p.payoffMonth!).length);
  });
  test('the anchor may be any payment date, past or future; a payment due today is not projected', () => {
    const t = (anchor: string) => terms({ annualRatePct: 4.5, standardPayment: 50000, schedule: { every: 'two-weeks', anchor }, compounding: 'semiannual' });
    expect(projectLoan(owed, t('2027-03-12'), '2026-12', { today: '2026-12-12' }).steps[0]!.date).toBe('2026-12-18');
    expect(projectLoan(owed, t('2020-01-10'), '2026-12', { today: '2026-12-12' }).steps[0]!.date).toBe('2026-12-18');
    expect(projectLoan(owed, t('2026-12-18'), '2026-12', { today: '2026-12-18' }).steps[0]!.date).toBe('2027-01-01');
    // Without today, the projection starts with the month it is given.
    expect(projectLoan(owed, t('2026-12-04'), '2027-01').steps[0]!.date).toBe('2027-01-01');
  });
  test('paying every two weeks clears the loan sooner than the same total paid monthly', () => {
    const base = { annualRatePct: 4.5, compounding: 'semiannual' as const };
    const biweekly = projectLoan(owed, terms({ ...base, standardPayment: 70000, schedule: twoWeeks }), '2026-12', { today: '2026-12-12' });
    const monthly = projectLoan(owed, terms({ ...base, standardPayment: Math.round((70000 * 26) / 12) }), '2026-12');
    expect(biweekly.stalls).toBe(false);
    expect(biweekly.months).toBeLessThan(monthly.months);
    expect(biweekly.totalInterest).toBeLessThan(monthly.totalInterest);
  });
  test('the what-if and the stall check work on a two-week schedule', () => {
    const t = terms({ annualRatePct: 4.5, standardPayment: 70000, schedule: twoWeeks, compounding: 'semiannual' });
    const w = whatIf(owed, t, '2026-12', 1000000, '2026-12-12');
    expect(w.monthsSaved).toBeGreaterThan(0);
    expect(w.interestSaved).toBeGreaterThan(0);
    expect(projectLoan(owed, { ...t, standardPayment: 42709 }, '2026-12', { today: '2026-12-12' })).toMatchObject({ stalls: true, payoffMonth: null, months: 0 });
  });
});

describe('dueInterest', () => {
  const loan: Account = { id: 'loan', name: 'Family loan', kind: 'loan', onBudget: false, closed: false, sortOrder: 0, note: '', updatedAt: 1, deleted: false, loan: terms({ interestDay: 15 }) };
  const chq: Account = { ...loan, id: 'chq', kind: 'chequing', onBudget: true, loan: undefined };
  const tx = (id: string, accountId: string, date: string, amount: number, lines: Line[] = [{ amount, memo: '' }]): Transaction =>
    ({ id, accountId, date, memo: '', amount, cleared: 'cleared', status: 'ok', source: { kind: 'manual', batchId: 'b' }, lines, updatedAt: 1, deleted: false });
  test('one row per elapsed month, each on the balance before its date, including rows added earlier in the pass', () => {
    const rows = [
      tx('open', 'loan', '2026-06-01', -100000),
      tx('pay1', 'chq', '2026-07-10', -10000, [{ transferAccountId: 'loan', categoryId: 'c', amount: -10000, memo: '' }]),
    ];
    const due = dueInterest(loan, rows, '2026-09-20');
    expect(due.map((d) => [d.month, d.date, d.amount])).toEqual([
      ['2026-06', '2026-06-15', -1000],          // on 100000
      ['2026-07', '2026-07-15', -910],           // 100000 + 1000 − 10000 = 91000
      ['2026-08', '2026-08-15', -919],           // 91000 + 910 = 91910 → 919.1
      ['2026-09', '2026-09-15', -928],           // 92829 → 928.29
    ]);
    expect(due[0]!.id).toBe(interestRowId('loan', '2026-06'));
  });
  test('idempotent: posted months are skipped; a future interest day waits; no rows without a first transaction or generation', () => {
    const rows = [tx('open', 'loan', '2026-08-01', -100000), tx(interestRowId('loan', '2026-08'), 'loan', '2026-08-15', -1000)];
    expect(dueInterest(loan, rows, '2026-09-10').map((d) => d.month)).toEqual([]);
    expect(dueInterest(loan, rows, '2026-09-15').map((d) => d.month)).toEqual(['2026-09']);
    expect(dueInterest(loan, [], '2026-09-20')).toEqual([]);
    expect(dueInterest({ ...loan, loan: terms({ generateInterest: false }) }, rows, '2026-12-01')).toEqual([]);
  });
});
