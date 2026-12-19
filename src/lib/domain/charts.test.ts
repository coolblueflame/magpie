import { describe, expect, test } from 'vitest';
import { assignedSpentSeries, categorySpendSeries, incomeSpendSeries, investmentIncomeSeries, lastMonths, loanSeries, netWorthSeries, niceTicks, topSpenders } from './charts';
import { computeBudget } from './budget';
import { seedData } from './seed';
import { RTA } from './types';

describe('chart series on the seed', () => {
  const s = seedData('2026-09');
  const months = lastMonths('2026-09', 3);
  test('lastMonths and niceTicks', () => {
    expect(months).toEqual(['2026-07', '2026-08', '2026-09']);
    expect(niceTicks(487000)).toEqual([0, 200000, 400000, 600000]);
    expect(niceTicks(9000)).toEqual([0, 2500, 5000, 7500, 10000]);
    expect(niceTicks(0)).toEqual([0]);
  });
  test('net worth splits budget and tracking and ends at the current balances', () => {
    const n = netWorthSeries(s.accounts, s.transactions, months);
    expect(n.total[2]).toEqual({ month: '2026-09', value: 536900 + 50000 });
    expect(n.tracking.map((p) => p.value)).toEqual([50000, 50000, 50000]);
    expect(n.budget[0]!.value).toBe(400000 - 150000 - 45000 - 20000 - 18000 - 50000);
  });
  test('income and spending per month as magnitudes', () => {
    const r = incomeSpendSeries(s.accounts, s.transactions, months);
    expect(r.income.map((p) => p.value)).toEqual([400000, 400000, 400000]);
    expect(r.spending.map((p) => p.value)).toEqual([150000 + 45000 + 20000 + 18000 + 50000, 150000 + 62000, 150000 + 12345]);
  });
  test('category spending flips activity to a positive magnitude', () => {
    const b = computeBudget({ ...s, history: [], currentMonth: '2026-09' }, '2026-09');
    expect(categorySpendSeries(b.activityByCategory.get('cat_groc'), months).map((p) => p.value)).toEqual([45000, 62000, 12345]);
    expect(categorySpendSeries(undefined, months).map((p) => p.value)).toEqual([0, 0, 0]);
  });
  test('investment income counts adjustments, not transfers, and runs cumulatively', () => {
    const adj = { ...s.transactions[0]!, id: 'adj', accountId: 'acc_inv', date: '2026-08-31', amount: 900, lines: [{ amount: 900, memo: '' }] };
    const r = investmentIncomeSeries(s.accounts, [...s.transactions, adj], months);
    expect(r.monthly.map((p) => p.value)).toEqual([0, 900, 0]);
    expect(r.cumulative.map((p) => p.value)).toEqual([0, 900, 900]);
  });
  test('loan series: history from the ledger, projection from the terms', () => {
    const loan = { ...s.accounts[2]!, id: 'loan', kind: 'loan' as const, onBudget: false, loan: { annualRatePct: 12, standardPayment: 10000, generateInterest: false, interestDay: 1 } };
    const rows = [{ ...s.transactions[0]!, id: 'o', accountId: 'loan', date: '2026-07-01', amount: -100000, lines: [{ amount: -100000, memo: '' }] }];
    const r = loanSeries(loan, rows, '2026-09', 50000);
    expect(r.history.map((p) => p.value)).toEqual([100000, 100000, 100000]);
    expect(r.projected[0]!.month).toBe('2026-10');
    expect(r.projected[r.projected.length - 1]!.value).toBe(0);
    expect(r.whatIf.length).toBeLessThan(r.projected.length);
  });
  test('a two-week loan projects one point a month: what is owed after that month\'s last payment', () => {
    const loan = { ...s.accounts[2]!, id: 'loan', kind: 'loan' as const, onBudget: false,
      loan: { annualRatePct: 0, standardPayment: 10000, generateInterest: false, interestDay: 1, schedule: { every: 'two-weeks' as const, anchor: '2026-09-04' } } };
    const rows = [{ ...s.transactions[0]!, id: 'o', accountId: 'loan', date: '2026-07-01', amount: -100000, lines: [{ amount: -100000, memo: '' }] }];
    const r = loanSeries(loan, rows, '2026-09');
    // Payments after September: Oct 2, 16, 30; Nov 13, 27; Dec 11, 25; Jan 8, 22; Feb 5.
    expect(r.projected.map((p) => [p.month, p.value])).toEqual([
      ['2026-10', 70000], ['2026-11', 50000], ['2026-12', 30000], ['2027-01', 10000], ['2027-02', 0],
    ]);
    // Given today, payments still due this month (Sep 18) count, as in the Loans screen's text;
    // the first point is still next month's.
    const fromToday = loanSeries(loan, rows, '2026-09', 0, '2026-09-10');
    expect(fromToday.projected.map((p) => [p.month, p.value])).toEqual([
      ['2026-10', 60000], ['2026-11', 40000], ['2026-12', 20000], ['2027-01', 0],
    ]);
  });
});

describe('assigned against spent, and the top spenders', () => {
  const activity = new Map([
    ['groc', new Map([['2026-08', -40000], ['2026-09', -45000]])],
    ['fun', new Map([['2026-09', -20000], ['2026-08', 5000]])],
    ['rent', new Map([['2026-08', -150000], ['2026-09', -150000]])],
    ['none', new Map<string, number>()],
  ]);
  const asg = (categoryId: string, month: string, amount: number) => ({ id: `${categoryId}${month}`, updatedAt: 0, deleted: false, categoryId, month, amount });
  const input = {
    assignments: [asg('groc', '2026-09', 50000), asg('rent', '2026-09', 150000), { ...asg('fun', '2026-09', 999), deleted: true }],
    history: [{ id: 'h', updatedAt: 0, deleted: false, categoryId: 'groc', month: '2026-08', assigned: 42000, activity: -40000, available: 2000 }],
    activityByCategory: activity,
    cutoverMonth: '2026-09',
  };
  test('one category: assigned from assignments, or YNAB history before the cutover; spent as a positive outflow', () => {
    const r = assignedSpentSeries(input, new Set(['groc']), ['2026-08', '2026-09']);
    expect(r.assigned.map((p) => p.value)).toEqual([42000, 50000]);
    expect(r.spent.map((p) => p.value)).toEqual([40000, 45000]);
  });
  test('the whole budget sums every category; a refund nets against spending', () => {
    const r = assignedSpentSeries(input, null, ['2026-08', '2026-09']);
    expect(r.assigned.map((p) => p.value)).toEqual([42000, 200000]);
    expect(r.spent.map((p) => p.value)).toEqual([40000 + 150000 - 5000, 45000 + 20000 + 150000]);
  });
  test('income into Ready to Assign is never spending or assigned', () => {
    const withIncome = { ...input, activityByCategory: new Map([...activity, [RTA, new Map([['2026-09', 400000]])]]) };
    expect(assignedSpentSeries(withIncome, null, ['2026-09']).spent[0]!.value).toBe(45000 + 20000 + 150000);
  });
  test('topSpenders orders by spending over the months and leaves out categories that spent nothing', () => {
    expect(topSpenders(activity, ['none', 'fun', 'groc', 'rent'], ['2026-08', '2026-09'], 2)).toEqual(['rent', 'groc']);
    expect(topSpenders(activity, ['none', 'fun', 'groc'], ['2026-09'], 6)).toEqual(['groc', 'fun']);
  });
});
