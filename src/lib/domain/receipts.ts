/**
 * Receipts typed in after the fact: which account a card belongs to, and which rows near a
 * receipt's date may already be that purchase. The partner often enters a purchase first, at a
 * percent that can differ from the usual one and sometimes for a total that is not the
 * receipt's, so nearby rows are all shown and the amount only ranks them.
 */
import { isBankSideId } from './importPlan';
import { formatMoney } from './money';
import { shareSplit } from './shares';
import type { Account, Cents, IsoDate, Transaction } from './types';

/** How far either side of the receipt's date a row may be and still be shown. */
export const NEARBY_DAYS = 4;

export interface NearbyRow {
  tx: Transaction;
  /** The row's amount is what this receipt would come to in this account. */
  fits: boolean;
}

const dayNumber = (date: IsoDate) => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / 86_400_000;

/**
 * Rows of `account` within NEARBY_DAYS of `date`, the ones that fit the receipt's `total`
 * (negative for spending) first, then nearest date first, then earliest.
 * In a person account a row holds the user's share, so it fits when it equals that share of the
 * total at any whole percent from 0 to 100; anywhere else it must equal the total.
 */
export function alreadyEntered(transactions: Transaction[], account: Account, date: IsoDate, total: Cents): NearbyRow[] {
  const day = dayNumber(date);
  const amounts = new Set<Cents>();
  if (total !== 0) {
    if (account.kind === 'person') {
      // The share is computed from the receipt as a positive total, the way the sheet does it.
      const receipt = Math.abs(total);
      for (let p = 0; p <= 100; p++) amounts.add(Math.sign(total) * shareSplit(receipt, p).mine);
    } else amounts.add(total);
  }
  return transactions
    .filter((t) => !t.deleted && t.accountId === account.id && Math.abs(dayNumber(t.date) - day) <= NEARBY_DAYS)
    .map((tx) => ({ tx, fits: amounts.has(tx.amount), gap: Math.abs(dayNumber(tx.date) - day) }))
    .sort((a, b) => Number(b.fits) - Number(a.fits) || a.gap - b.gap || (a.tx.date < b.tx.date ? -1 : a.tx.date > b.tx.date ? 1 : 0))
    .map(({ tx, fits }) => ({ tx, fits }));
}

/**
 * Which of the dates a receipt photo could show is backed by a bank row: the one candidate with
 * exactly one row of `account` charging `amount` within NEARBY_DAYS of it. The candidate is
 * returned rather than the row's date, since an imported row carries the posting date, which runs
 * days after the purchase. Null when no candidate, or more than one, is backed, or one is backed
 * twice.
 * @param amount The receipt's charge, positive cents.
 */
export function dateFromRows(dates: IsoDate[], amount: Cents, account: Account, transactions: Transaction[]): { date: IsoDate; row: Transaction } | null {
  const backed = dates.map((date) => ({
    date,
    rows: transactions.filter((t) => !t.deleted && t.accountId === account.id && t.amount === -amount
      && Math.abs(dayNumber(t.date) - dayNumber(date)) <= NEARBY_DAYS),
  })).filter((c) => c.rows.length);
  return backed.length === 1 && backed[0]!.rows.length === 1 ? { date: backed[0]!.date, row: backed[0]!.rows[0]! } : null;
}

/** A receipt's total and the other person's percent of it. */
export type Receipt = { total: Cents; percent: number };

/**
 * Whether two receipts are the same. The percent compares within a hundredth: a percent read
 * from the sheet as 100 minus a fraction does not come back exact.
 */
export function sameReceipt(a: Receipt | undefined, b: Receipt): boolean {
  return !!a && a.total === b.total && Math.abs(a.percent - b.percent) < 0.01;
}

/**
 * The receipt behind a row a person paid, while the row's amount is still the user's share of
 * it; undefined when none was recorded or the amount was changed since.
 */
export function receiptOf(tx: Transaction): Receipt | undefined {
  const r = tx.receipt;
  return r && -shareSplit(r.total, r.percent).mine === tx.amount ? r : undefined;
}

/** "of $80.00 at their 50%" for a row with a receipt behind it, else ''. */
export function receiptLabel(tx: Transaction): string {
  const r = receiptOf(tx);
  return r ? `of ${formatMoney(r.total)} at their ${Math.round(r.percent * 100) / 100}%` : '';
}

/** The open account that lists this four-digit card ending, or null. */
export function cardAccount(accounts: Account[], ending: string): Account | null {
  if (!/^\d{4}$/.test(ending)) return null;
  return accounts.find((a) => !a.deleted && !a.closed && a.cards?.includes(ending)) ?? null;
}

/**
 * Whether a row's receipt is the user's to set: a row entered in Magpie. A row read from the
 * sheet takes its receipt from the sheet, and file and YNAB rows have none.
 */
export function receiptEditable(tx: Transaction): boolean {
  return tx.source.kind !== 'ynab' && !isBankSideId(tx.externalId);
}

/**
 * What an edit of an existing row sends for its receipt: the typed one when it or the amount
 * changed (the store then checks the amount is the user's share of it), `null` to remove a stored
 * one whose total was cleared, and `undefined` (leave it as it is) otherwise. An edit to the memo,
 * payee or category sends nothing, so it never re-checks a share stored before the rounding rule
 * changed.
 * @param totalCleared The receipt total field is blank.
 * @param amountChanged The amount differs from the stored row's.
 */
export function editedReceipt(stored: Receipt | undefined, typed: Receipt | null, totalCleared: boolean, amountChanged: boolean): Receipt | null | undefined {
  if (typed) return sameReceipt(stored, typed) && !amountChanged ? undefined : typed;
  return stored && totalCleared ? null : undefined;
}
