/** One category's transaction lines, with the budget's amounts, for the category screen. */
import { lineEffect, needsCategory } from './ledger';
import { monthOf } from './month';
import type { Account, Cents, IsoDate, MonthKey, Transaction, YnabHistory } from './types';

export interface CategoryLine {
  /** `${txId}:${lineIndex}`, stable across renders. */
  key: string;
  txId: string;
  lineIndex: number;
  date: IsoDate;
  /** The budget's side: the on-budget account, even when a transfer was entered on its other side. */
  accountId: string;
  /** On a transfer, the account on its other side (a tracking account, for a line the budget counts). */
  otherAccountId?: string;
  payeeId?: string;
  /** The line's memo, or the transaction's when the line's is empty. */
  memo: string;
  /** The budget's view of the line (lineEffect), so totals match the budget's Activity. */
  amount: Cents;
}

export interface CategoryLines {
  /** Lines in the month asked for (every month when none), newest first. */
  rows: CategoryLine[];
  /** The sum of `rows`. */
  total: Cents;
  /** The sum over every month, whatever month was asked for. */
  lifetime: Cents;
}

/**
 * Every line on `categoryId` that the budget counts: the transaction isn't deleted, its account is
 * known, and the line touches the budget (`needsCategory`). A reporting-only line, such as an
 * off-budget account's own row, carries a category the budget never sees, so it is left out here too.
 *
 * @param month The month to list; omit for all time.
 * @returns The month's rows and total, and the lifetime total.
 */
export function categoryLines(categoryId: string, transactions: Transaction[], accounts: Account[], month?: MonthKey): CategoryLines {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const rows: CategoryLine[] = [];
  let lifetime = 0;
  for (const tx of transactions) {
    if (tx.deleted) continue;
    const own = byId.get(tx.accountId);
    if (!own) continue;
    tx.lines.forEach((line, lineIndex) => {
      if (line.categoryId !== categoryId) return;
      const far = line.transferAccountId ? byId.get(line.transferAccountId) : undefined;
      if (!needsCategory(line, own, far)) return;
      const amount = lineEffect(line, own, far);
      lifetime += amount;
      if (month && monthOf(tx.date) !== month) return;
      // needsCategory holds, so on a transfer exactly one side is on budget; the row reads from it.
      const budgetSide = line.transferAccountId && !own.onBudget ? line.transferAccountId : tx.accountId;
      const otherSide = line.transferAccountId ? (budgetSide === tx.accountId ? line.transferAccountId : tx.accountId) : undefined;
      rows.push({ key: `${tx.id}:${lineIndex}`, txId: tx.id, lineIndex, date: tx.date, accountId: budgetSide, otherAccountId: otherSide, payeeId: tx.payeeId, memo: line.memo || tx.memo, amount });
    });
  }
  rows.sort((a, b) => (a.date !== b.date ? (a.date < b.date ? 1 : -1) : a.txId !== b.txId ? (a.txId < b.txId ? -1 : 1) : a.lineIndex - b.lineIndex));
  return { rows, total: rows.reduce((s, r) => s + r.amount, 0), lifetime };
}

/**
 * The budget's Activity for a month before the cutover: YNAB's own number from the history rows,
 * which the transaction lines need not sum to (an import mismatch, or a row edited since).
 *
 * @returns The history's activity (0 when the month has none), or null from the cutover on, for
 *   all time, or with no cutover, where the lines' sum is the budget's number.
 */
export function budgetActivity(categoryId: string, month: MonthKey | undefined, history: YnabHistory[], cutoverMonth: MonthKey | undefined): Cents | null {
  if (!month || !cutoverMonth || month >= cutoverMonth) return null;
  return history.find((h) => !h.deleted && h.categoryId === categoryId && h.month === month)?.activity ?? 0;
}
