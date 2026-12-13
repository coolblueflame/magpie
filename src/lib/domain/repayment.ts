/**
 * Yearly minimum repayments over a window (design 2026-12-13-loan-repayment-window), the shape
 * of an RRSP Home Buyers' Plan withdrawal: each year owes what is left divided by the years left,
 * counts payments made in the year or in the first 60 days of the next, and adds any shortfall
 * to that year's income, which lowers what is owed. Owed amounts are positive here.
 */
import { ledgerRows } from './ledger';
import { roundHalfAway } from './money';
import { addMonths } from './month';
import type { Account, Cents, IsoDate, MonthKey, Transaction } from './types';

/** `source.batchId` prefix of a row recording a year's shortfall as added to income; the year follows. */
export const SHORTFALL_BATCH = 'shortfall:';

const DAY = 86_400_000;
const plusDays = (iso: IsoDate, n: number): IsoDate => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/** The last day a payment counts toward `year`: day 60 of the next year (March 1, or February 29 in a leap year). */
export function repaymentDeadline(year: number): IsoDate {
  return plusDays(`${year + 1}-01-01`, 59);
}

/** The first day `year` raises an alert: its deadline's date six months earlier. */
export function repaymentAlertFrom(year: number): IsoDate {
  const d = repaymentDeadline(year);
  return `${addMonths(d.slice(0, 7) as MonthKey, -6)}-${d.slice(8)}`;
}

export interface RepaymentYear {
  year: number;
  /** What this year owes: owed entering it divided by the years left; the last year owes all of it. */
  minimum: Cents;
  /** Payments counted toward this year. */
  repaid: Cents;
  /** A recorded "added to income" row for this year. */
  recorded: Cents;
  /** Still needed by the deadline; 0 once met. */
  remaining: Cents;
  deadline: IsoDate;
  alertFrom: IsoDate;
  /** The deadline passed with `remaining` unpaid and unrecorded. */
  missed: boolean;
}

/**
 * Every year of the loan's window, oldest first, as of `today`. Payments dated in a year count
 * toward it in full, so an excess lowers later minimums; payments in the next year's first 60
 * days fill the year's remainder first and the rest counts toward the next year. A missed
 * shortfall lowers what later years divide whether or not it is recorded, because the tax rules
 * add it to income either way. Empty when the loan has no window.
 */
export function repaymentYears(account: Account, transactions: Transaction[], today: IsoDate): RepaymentYear[] {
  const w = account.loan?.repayment;
  if (!w || w.years < 1) return [];
  const shortfallYear = new Map<string, number>();
  for (const t of transactions) {
    if (!t.deleted && t.accountId === account.id && t.source.batchId.startsWith(SHORTFALL_BATCH)) {
      shortfallYear.set(t.id, Number(t.source.batchId.slice(SHORTFALL_BATCH.length)));
    }
  }
  const rows = ledgerRows(account.id, transactions).reverse();
  const owedBefore = (date: IsoDate) => -rows.filter((r) => r.date < date).reduce((s, r) => s + r.amount, 0);
  const recordedFor = (year: number) => rows.filter((r) => shortfallYear.get(r.txId) === year).reduce((s, r) => s + r.amount, 0);
  // Payments into the loan from the window's start, each with what is still unallocated.
  const credits = rows
    .filter((r) => r.amount > 0 && !shortfallYear.has(r.txId) && r.date >= `${w.firstYear}-01-01`)
    .map((r) => ({ date: r.date, left: r.amount }));

  const out: RepaymentYear[] = [];
  let owed = owedBefore(`${w.firstYear}-01-01`);
  // Missed shortfalls never recorded: income already, though the ledger still shows them owed.
  let assumed = 0;
  for (let i = 0; i < w.years; i++) {
    const year = w.firstYear + i;
    const deadline = repaymentDeadline(year);
    const minimum = owed <= 0 ? 0 : i === w.years - 1 ? owed : roundHalfAway(owed / (w.years - i));
    let repaid = 0;
    for (const c of credits) {
      if (c.left > 0 && c.date.startsWith(`${year}-`)) { repaid += c.left; c.left = 0; }
    }
    let fromNext = 0;
    for (const c of credits) {
      if (c.left <= 0 || c.date < `${year + 1}-01-01` || c.date > deadline) continue;
      const take = Math.min(c.left, Math.max(0, minimum - repaid));
      c.left -= take;
      repaid += take;
      fromNext += take;
    }
    const recorded = recordedFor(year);
    const remaining = Math.max(0, minimum - repaid - recorded);
    const missed = remaining > 0 && today > deadline;
    out.push({ year, minimum, repaid, recorded, remaining, deadline, alertFrom: repaymentAlertFrom(year), missed });
    if (missed) assumed += remaining;
    // The ledger's owed at year end already holds earlier years' early-next-year payments and
    // recorded rows; this year's are dated in the next year, so they come off here.
    owed = owedBefore(`${year + 1}-01-01`) - fromNext - recorded - assumed;
  }
  return out;
}

/** The year whose deadline is next on or after `today` (the first year, before the window starts); null after the window. */
export function repaymentNow(years: RepaymentYear[], today: IsoDate): RepaymentYear | null {
  return years.find((y) => y.deadline >= today) ?? null;
}

export interface RepaymentAlert {
  kind: 'due' | 'missed';
  accountId: string;
  year: number;
  remaining: Cents;
  deadline: IsoDate;
}

/**
 * What Review lists for loans with a window: a year still short from six months before its
 * deadline through the deadline ("due"), and after it until the shortfall is paid or recorded
 * ("missed"). Open loans only, in account order.
 */
export function repaymentAlerts(accounts: Account[], transactions: Transaction[], today: IsoDate): RepaymentAlert[] {
  const out: RepaymentAlert[] = [];
  const loans = accounts.filter((a) => a.kind === 'loan' && !a.closed && !a.deleted && a.loan?.repayment).sort((a, b) => a.sortOrder - b.sortOrder);
  for (const a of loans) {
    for (const y of repaymentYears(a, transactions, today)) {
      if (y.remaining <= 0) continue;
      const base = { accountId: a.id, year: y.year, remaining: y.remaining, deadline: y.deadline };
      if (y.missed) out.push({ kind: 'missed', ...base });
      else if (today >= y.alertFrom && today <= y.deadline) out.push({ kind: 'due', ...base });
    }
  }
  return out;
}
