/** GST and PST on transaction lines: the expense report's columns. */
import type { Cents, Line } from './types';

/** Tax on one line, in cents, both zero or more whatever the line's sign. */
export type Tax = { gst: Cents; pst: Cents };

/**
 * Why a line can't carry this tax, or null when it can. Each part is zero or more, and together
 * they can't exceed the line's amount (either sign: a refund's tax is refunded too).
 */
export function taxProblem(tax: Tax | undefined, amount: Cents): string | null {
  if (!tax) return null;
  if (tax.gst < 0 || tax.pst < 0) return "Tax can't be negative.";
  if (tax.gst + tax.pst > Math.abs(amount)) return 'GST and PST add up to more than the amount.';
  return null;
}

/** A report row's subtotal: the total less both taxes, which carry the total's sign. */
export function subtotalOf(total: Cents, tax: Tax | undefined): Cents {
  if (!tax) return total;
  return total - Math.sign(total) * (tax.gst + tax.pst);
}

function scaled(tax: Tax, from: Cents, to: Cents): Tax {
  if (from === to || from === 0) return { ...tax };
  const f = to / from;
  return { gst: Math.round(tax.gst * f), pst: Math.round(tax.pst * f) };
}

/**
 * Moves the tax typed on `before`'s lines onto the rebuilt `after` lines, so no rebuild outside the
 * editor drops it. A row with one own line (no transfer) before and after pairs that line up
 * whatever its category; otherwise each taxed line goes to the first unused line with the same category
 * and transfer account. A moved tax is scaled by the new amount over the old, so its rate holds
 * (a re-split at a new percent takes the user's new share of the tax). A taxed line with no match
 * loses its tax; a line in `after` that already has tax keeps its own.
 */
export function carryTax(before: Line[], after: Line[]): Line[] {
  const taxed = before.filter((l) => l.tax);
  if (!taxed.length) return after;
  const out = after.map((l) => ({ ...l }));
  const own = out.filter((l) => !l.transferAccountId);
  const ownBefore = before.filter((l) => !l.transferAccountId);
  if (taxed.length === 1 && ownBefore.length <= 1 && (own.length === 1 || out.length === 1)) {
    const target = own.length === 1 ? own[0]! : out[0]!;
    if (!target.tax) target.tax = scaled(taxed[0]!.tax!, taxed[0]!.amount, target.amount);
    return out;
  }
  const used = new Set<Line>();
  for (const from of taxed) {
    const target = out.find((l) => !used.has(l) && !l.tax && l.categoryId === from.categoryId && l.transferAccountId === from.transferAccountId);
    if (!target) continue;
    used.add(target);
    target.tax = scaled(from.tax!, from.amount, target.amount);
  }
  return out;
}

/**
 * `carryTax` for a row becoming a share of a receipt. A row of one line carries the tax printed on
 * the whole receipt, and the user may have paid only part of it (a sheet row both paid toward), so
 * the user's line takes that tax scaled by its amount over the receipt's total, not over what the
 * row paid. A row already split carries its lines' own tax, as `carryTax` does.
 *
 * @param receiptTotal The receipt's whole total in cents, positive.
 */
export function shareReceiptTax(before: Line[], after: Line[], receiptTotal: Cents): Line[] {
  const only = before.length === 1 ? before[0]! : undefined;
  if (!only?.tax || !receiptTotal) return carryTax(before, after);
  return carryTax([{ ...only, amount: (only.amount < 0 ? -1 : 1) * Math.abs(receiptTotal) }], after);
}
