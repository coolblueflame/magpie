/**
 * Loan arithmetic (spec §4.8). Balances "owed" are positive here even though
 * a loan account's ledger balance is negative; callers negate at the edge.
 */
import { roundHalfAway } from './money';
import { addMonths, monthOf, monthsBetween } from './month';
import type { Account, Cents, IsoDate, LoanTerms, MonthKey, Transaction } from './types';

/** One month of interest on what is owed, half away from zero; nothing on a paid-off loan. */
export function monthlyInterest(owed: Cents, annualRatePct: number): Cents {
  if (owed <= 0) return 0;
  return roundHalfAway((owed * annualRatePct) / 1200);
}

/**
 * Interest for one payment period of the loan's schedule, rounded half away from zero.
 * A nominal annual rate j compounding m times a year accrues `(1 + j/m)^(m × f) − 1` over a
 * period that is fraction f of a year: 14/365 for two weeks, 1/12 for a month. Semi-annual
 * compounding over 14/365 reproduces a Canadian lender's two-week interest rows to the cent;
 * 1/26 of a year and simple daily interest do not. Monthly payments with monthly compounding
 * stay `owed × j / 1200` exactly, the arithmetic generated interest rows use.
 */
export function periodInterest(owed: Cents, terms: LoanTerms): Cents {
  const twoWeeks = terms.schedule?.every === 'two-weeks';
  const semiannual = terms.compounding === 'semiannual';
  if (!twoWeeks && !semiannual) return monthlyInterest(owed, terms.annualRatePct);
  if (owed <= 0) return 0;
  const m = semiannual ? 2 : 12;
  const f = twoWeeks ? 14 / 365 : 1 / 12;
  return roundHalfAway(owed * ((1 + terms.annualRatePct / 100 / m) ** (m * f) - 1));
}

export interface ProjectionStep {
  /** The payment's date; present on a two-week schedule, where a month holds two or three. */
  date?: IsoDate;
  month: MonthKey;
  interest: Cents;
  payment: Cents;
  owed: Cents;
}

export interface Projection {
  steps: ProjectionStep[];
  /** The month the balance reaches zero, or null when it never does within the horizon. */
  payoffMonth: MonthKey | null;
  /** Months from the projection's first month through its last payment. */
  months: number;
  payments: number;
  totalInterest: Cents;
  /** The standard payment does not exceed the first period's interest, so the balance never falls. */
  stalls: boolean;
}

const dayNumber = (d: IsoDate) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
const isoOfDay = (n: number): IsoDate => new Date(n * 86_400_000).toISOString().slice(0, 10);

/**
 * Payment by payment: interest first, then the standard payment capped at what is owed. A
 * lump sum is applied before the first payment. Monthly loans step a month at a time from
 * `fromMonth`. Two-week loans pay on `anchor + 14k`, from the first such date after `today`
 * (default: the day before `fromMonth` begins), for at most `maxMonths` months.
 */
export function projectLoan(owed: Cents, terms: LoanTerms, fromMonth: MonthKey, opts: { lumpSum?: Cents; maxMonths?: number; today?: IsoDate } = {}): Projection {
  const maxMonths = opts.maxMonths ?? 600;
  const schedule = terms.schedule;
  let balance = Math.max(0, owed - (opts.lumpSum ?? 0));
  const steps: ProjectionStep[] = [];
  let totalInterest = 0;
  const stalls = balance > 0 && terms.standardPayment <= periodInterest(balance, terms);
  // The k-th payment's date and month; null once past the horizon.
  let next: (k: number) => { date?: IsoDate; month: MonthKey } | null;
  if (schedule?.every === 'two-weeks') {
    const today = opts.today ?? isoOfDay(dayNumber(`${fromMonth}-01`) - 1);
    const anchor = dayNumber(schedule.anchor);
    // The first payment strictly after today, counting back from the anchor when it is later.
    const first = anchor + 14 * (Math.floor((dayNumber(today) - anchor) / 14) + 1);
    const lastMonth = addMonths(fromMonth, maxMonths - 1);
    next = (k) => {
      const date = isoOfDay(first + 14 * k);
      return monthOf(date) > lastMonth ? null : { date, month: monthOf(date) };
    };
  } else {
    next = (k) => (k < maxMonths ? { month: addMonths(fromMonth, k) } : null);
  }
  for (let k = 0, at = next(0); balance > 0 && at && !stalls; at = next(++k)) {
    const interest = periodInterest(balance, terms);
    balance += interest;
    const payment = Math.min(terms.standardPayment, balance);
    balance -= payment;
    totalInterest += interest;
    steps.push({ ...at, interest, payment, owed: balance });
  }
  const paid = balance === 0;
  const last = steps[steps.length - 1];
  return {
    steps,
    payoffMonth: paid && last ? last.month : paid ? fromMonth : null,
    months: last ? monthsBetween(fromMonth, last.month).length : 0,
    payments: steps.length,
    totalInterest,
    stalls,
  };
}

/** The standard projection against one with a lump sum paid now. */
export function whatIf(owed: Cents, terms: LoanTerms, fromMonth: MonthKey, lumpSum: Cents, today?: IsoDate) {
  const base = projectLoan(owed, terms, fromMonth, today ? { today } : {});
  const withLump = projectLoan(owed, terms, fromMonth, { lumpSum, ...(today ? { today } : {}) });
  return { base, withLump, monthsSaved: base.months - withLump.months, interestSaved: base.totalInterest - withLump.totalInterest };
}

export const interestRowId = (accountId: string, month: MonthKey) => `int_${accountId}_${month}`;

/**
 * Interest rows a loan still needs up to today: one per month from the loan's
 * first transaction month, dated `interestDay`, each on the balance owed at the
 * end of that day including the rows this call adds earlier. Idempotent by id.
 */
export function dueInterest(account: Account, transactions: Transaction[], today: IsoDate): { month: MonthKey; date: IsoDate; amount: Cents; id: string }[] {
  const terms = account.loan;
  if (!terms?.generateInterest || terms.annualRatePct <= 0) return [];
  const own = transactions.filter((t) => !t.deleted && t.accountId === account.id).sort((a, b) => (a.date < b.date ? -1 : 1));
  if (!own.length) return [];
  const existing = new Set(own.map((t) => t.id));
  const day = String(Math.min(28, Math.max(1, terms.interestDay))).padStart(2, '0');
  const out: { month: MonthKey; date: IsoDate; amount: Cents; id: string }[] = [];
  const posted: { date: IsoDate; amount: Cents }[] = [];
  for (let month = monthOf(own[0]!.date); month <= monthOf(today); month = addMonths(month, 1)) {
    const date = `${month}-${day}`;
    if (date > today) break;
    const id = interestRowId(account.id, month);
    if (existing.has(id)) continue;
    // Interest posts at the end of its day: every row dated on or before it counts,
    // including interest rows generated earlier in this pass.
    const balance = own.filter((t) => t.date <= date).reduce((s, t) => s + t.amount, 0)
      + transactions.filter((t) => !t.deleted && t.accountId !== account.id).flatMap((t) => t.lines.filter((l) => l.transferAccountId === account.id && t.date <= date).map((l) => -l.amount)).reduce((s, v) => s + v, 0)
      + posted.filter((p) => p.date < date).reduce((s, p) => s + p.amount, 0);
    const interest = monthlyInterest(-balance, terms.annualRatePct);
    if (interest === 0) continue;
    const amount = -interest;
    out.push({ month, date, amount, id });
    posted.push({ date, amount });
  }
  return out;
}
