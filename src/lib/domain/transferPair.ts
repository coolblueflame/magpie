/**
 * One money move imported twice: a card payment shows in chequing as money out and on the card
 * as money in, each from its own statement file. These find the other half of such a row and
 * join the two into the one transfer Magpie keeps for a move between accounts (spec §4.3).
 */
import { needsCategory } from './ledger';
import { dayNumber } from './matcher';
import type { Account, Line, MonthKey, Transaction } from './types';

/** How far apart the two halves' dates may be: a payment can take several days to post on the other side. */
export const TWIN_DAYS = 7;

/**
 * Whether a row could be one half of a move: a single uncategorised-or-categorised line that is not
 * already a transfer, not shared, not a person's receipt, and not read-only history before the cutover.
 */
function eligible(tx: Transaction, cutoverMonth?: MonthKey): boolean {
  if (tx.deleted || tx.shared || tx.receipt || tx.lines.length !== 1 || tx.lines[0]!.transferAccountId) return false;
  return !cutoverMonth || tx.date.slice(0, 7) >= cutoverMonth;
}

/**
 * The other half of `tx`, if one is there: the opposite amount to the cent, in another account,
 * within `TWIN_DAYS`, and never a charge on a credit card. The closest date wins, then a row
 * still in Review, so two equal payments a month apart each find their own.
 * @param tx The row to find a twin for.
 * @param transactions Every transaction.
 * @param accountsById Accounts by id; a row in an unknown account is never a twin.
 * @param cutoverMonth Rows before it are history and never joined.
 * @returns The twin, or undefined when there is none.
 */
export function transferTwin(tx: Transaction, transactions: Transaction[], accountsById: Map<string, Account>, cutoverMonth?: MonthKey): Transaction | undefined {
  // Money moves onto a card only as a payment; a charge with a deposit of the same amount
  // elsewhere that week is two unrelated rows (a cash advance is joined by hand).
  const cardCharge = (t: Transaction) => accountsById.get(t.accountId)?.kind === 'credit' && t.amount < 0;
  if (!eligible(tx, cutoverMonth) || cardCharge(tx)) return undefined;
  const day = dayNumber(tx.date);
  const gap = (t: Transaction) => Math.abs(dayNumber(t.date) - day);
  return transactions
    .filter((t) => t.id !== tx.id && t.accountId !== tx.accountId && accountsById.has(t.accountId)
      && t.amount === -tx.amount && eligible(t, cutoverMonth) && !cardCharge(t) && gap(t) <= TWIN_DAYS)
    .sort((a, b) => gap(a) - gap(b) || (a.status === 'new' ? 0 : 1) - (b.status === 'new' ? 0 : 1) || (a.id < b.id ? -1 : 1))[0];
}

/**
 * The edits that make `keep` the transfer and delete `twin`. The twin's bank id moves to the far
 * side, so re-importing either statement finds the transfer and adds nothing. A budget category is
 * kept only when the move needs one (a tracking account on one side); without one it stays in Review.
 * Tax typed on either row is kept, the kept row's own first (the same receipt, so not added together).
 * @param keep The row that stays, holding its own bank id, payee and date.
 * @param twin The other half, deleted.
 * @param accountsById Accounts by id.
 * @returns The patch for `keep` and the delete for `twin`.
 */
export function joinAsTransfer(keep: Transaction, twin: Transaction, accountsById: Map<string, Account>): [{ id: string; patch: Partial<Transaction> }, { id: string; patch: Partial<Transaction> }] {
  const own = keep.lines[0]!;
  const tax = own.tax ?? twin.lines[0]?.tax;
  const line: Line = { amount: own.amount, memo: own.memo, transferAccountId: twin.accountId, farCleared: twin.cleared, ...(tax ? { tax: { ...tax } } : {}) };
  if (twin.externalId) line.farExternalId = twin.externalId;
  const wants = needsCategory(line, accountsById.get(keep.accountId)!, accountsById.get(twin.accountId));
  const categoryId = wants ? own.categoryId ?? twin.lines[0]!.categoryId : undefined;
  if (categoryId) line.categoryId = categoryId;
  return [
    { id: keep.id, patch: { status: wants && !categoryId ? 'new' : 'ok', lines: [line] } },
    { id: twin.id, patch: { deleted: true } },
  ];
}
