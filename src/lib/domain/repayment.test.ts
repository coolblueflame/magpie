import { describe, expect, test } from 'vitest';
import { repaymentAlertFrom, repaymentAlerts, repaymentDeadline, repaymentNow, repaymentYears, SHORTFALL_BATCH } from './repayment';
import type { Account, Line, Transaction } from './types';

const loan: Account = {
  id: 'hbp', name: 'RRSP loan', kind: 'loan', onBudget: false, closed: false, sortOrder: 0, note: '', updatedAt: 1, deleted: false,
  loan: { annualRatePct: 0, standardPayment: 0, generateInterest: false, interestDay: 1, repayment: { firstYear: 2029, years: 15 } },
};
const tx = (id: string, accountId: string, date: string, amount: number, lines: Line[] = [{ amount, memo: '' }], batchId = 'b'): Transaction =>
  ({ id, accountId, date, memo: '', amount, cleared: 'cleared', status: 'ok', source: { kind: 'manual', batchId }, lines, updatedAt: 1, deleted: false });
/** A payment into the loan, owned by a chequing account as a transfer. */
const pay = (id: string, date: string, cents: number) => tx(id, 'chq', date, -cents, [{ transferAccountId: 'hbp', amount: -cents, memo: '' }]);
const shortfall = (year: number, cents: number) => tx(`sf${year}`, 'hbp', repaymentDeadline(year), cents, undefined, `${SHORTFALL_BATCH}${year}`);
const withdrawal = tx('w', 'hbp', '2024-07-19', -1500000);

describe('repayment dates', () => {
  test('a year is due by day 60 of the next, and alerts from six months before', () => {
    expect(repaymentDeadline(2029)).toBe('2030-03-01');
    expect(repaymentDeadline(2031)).toBe('2032-02-29');
    expect(repaymentAlertFrom(2029)).toBe('2029-09-01');
    expect(repaymentAlertFrom(2031)).toBe('2031-08-29');
  });
});

describe('repaymentYears', () => {
  test('owed divided by the years left, one entry per year of the window', () => {
    const ys = repaymentYears(loan, [withdrawal], '2026-12-13');
    expect(ys).toHaveLength(15);
    expect(ys[0]).toMatchObject({ year: 2029, minimum: 100000, repaid: 0, recorded: 0, remaining: 100000, deadline: '2030-03-01', missed: false });
    expect(ys[14]!.year).toBe(2043);
  });
  test('a payment within the year counts toward it; one in the next 60 days fills it first, the rest goes to the next year', () => {
    const ys = repaymentYears(loan, [withdrawal, pay('p1', '2029-05-01', 40000), pay('p2', '2030-02-10', 80000)], '2030-06-01');
    expect(ys[0]).toMatchObject({ year: 2029, minimum: 100000, repaid: 100000, remaining: 0, missed: false });
    // Entering 2030: 1,500,000 − 40,000 − the 60,000 of p2 that went to 2029 = 1,400,000 over 14 years.
    expect(ys[1]).toMatchObject({ year: 2030, minimum: 100000, repaid: 20000, remaining: 80000 });
  });
  test('an excess within the year lowers the later minimums', () => {
    const ys = repaymentYears(loan, [withdrawal, pay('p1', '2029-05-01', 240000)], '2029-06-01');
    expect(ys[0]).toMatchObject({ minimum: 100000, repaid: 240000, remaining: 0 });
    expect(ys[1]!.minimum).toBe(90000); // 1,260,000 / 14
  });
  test('a payment before the window lowers what the minimums divide', () => {
    expect(repaymentYears(loan, [withdrawal, pay('p0', '2027-01-01', 300000)], '2027-02-01')[0]!.minimum).toBe(80000);
  });
  test('a past deadline with a shortfall is missed until recorded, and lowers later minimums either way', () => {
    const missed = repaymentYears(loan, [withdrawal, pay('p1', '2029-05-01', 30000)], '2030-03-02');
    expect(missed[0]).toMatchObject({ year: 2029, repaid: 30000, recorded: 0, remaining: 70000, missed: true });
    expect(missed[1]!.minimum).toBe(100000); // 1,470,000 − 70,000 added to income = 1,400,000 / 14
    const recorded = repaymentYears(loan, [withdrawal, pay('p1', '2029-05-01', 30000), shortfall(2029, 70000)], '2030-03-02');
    expect(recorded[0]).toMatchObject({ recorded: 70000, remaining: 0, missed: false });
    expect(recorded[1]!.minimum).toBe(100000);
  });
  test('on the deadline itself the year is not yet missed', () => {
    expect(repaymentYears(loan, [withdrawal], '2030-03-01')[0]!.missed).toBe(false);
  });
  test('the last year takes whatever is still owed', () => {
    const two = { ...loan, loan: { ...loan.loan!, repayment: { firstYear: 2029, years: 2 } } };
    const ys = repaymentYears(two, [tx('w', 'hbp', '2024-07-19', -100001)], '2031-06-01');
    expect(ys.map((y) => y.minimum)).toEqual([50001, 50000]);
  });
  test('a loan without a window, or with nothing owed, has no minimums', () => {
    expect(repaymentYears({ ...loan, loan: { ...loan.loan!, repayment: undefined } }, [withdrawal], '2029-10-01')).toEqual([]);
    expect(repaymentYears(loan, [withdrawal, pay('p', '2025-01-01', 1500000)], '2029-10-01')[0]).toMatchObject({ minimum: 0, remaining: 0 });
  });
});

describe('repaymentAlerts', () => {
  const accounts = [loan, { ...loan, id: 'chq', kind: 'chequing' as const, onBudget: true, loan: undefined }];
  test('due from six months before the deadline through the deadline, then missed until recorded', () => {
    expect(repaymentAlerts(accounts, [withdrawal], '2029-08-31')).toEqual([]);
    expect(repaymentAlerts(accounts, [withdrawal], '2029-09-01')).toEqual([
      { kind: 'due', accountId: 'hbp', year: 2029, remaining: 100000, deadline: '2030-03-01' },
    ]);
    expect(repaymentAlerts(accounts, [withdrawal], '2030-03-01')).toMatchObject([{ kind: 'due', year: 2029 }]);
    expect(repaymentAlerts(accounts, [withdrawal], '2030-03-02')).toEqual([
      { kind: 'missed', accountId: 'hbp', year: 2029, remaining: 100000, deadline: '2030-03-01' },
    ]);
    expect(repaymentAlerts(accounts, [withdrawal, shortfall(2029, 100000)], '2030-03-02')).toEqual([]);
  });
  test('paying the minimum clears the alert; a partial payment shows what is left', () => {
    expect(repaymentAlerts(accounts, [withdrawal, pay('p', '2029-10-01', 100000)], '2029-12-01')).toEqual([]);
    expect(repaymentAlerts(accounts, [withdrawal, pay('p', '2029-10-01', 25000)], '2029-12-01')).toMatchObject([{ kind: 'due', remaining: 75000 }]);
  });
  test('a closed loan raises nothing', () => {
    expect(repaymentAlerts([{ ...loan, closed: true }], [withdrawal], '2029-12-01')).toEqual([]);
  });
});

describe('repaymentNow', () => {
  test('the year whose deadline is next, or the first year before the window starts', () => {
    const ys = repaymentYears(loan, [withdrawal], '2026-12-13');
    expect(repaymentNow(ys, '2026-12-13')?.year).toBe(2029);
    expect(repaymentNow(ys, '2030-02-01')?.year).toBe(2029);
    expect(repaymentNow(ys, '2030-03-02')?.year).toBe(2030);
    expect(repaymentNow(ys, '2050-01-01')).toBeNull();
  });
});
