/**
 * Loan statements (spec §4.8). A lender's file may bring each payment as one credit for the
 * whole amount, with the interest part stated only as text ("Principal 210.40 Interest Payment
 * 512.94"). Imported as it stands, the loan would fall by the whole payment. These helpers turn
 * such a row into the payment plus an interest row, before the ordinary import plan runs.
 */
import { parseCents } from './money';
import type { ImportCandidate } from './importPlan';
import type { Account, Cents } from './types';

/** The label used when a loan account has none of its own. */
export const DEFAULT_INTEREST_LABEL = 'Interest Payment';

/** The amount that follows `label` in `text` (thousands separators allowed, case ignored), or null. */
export function statedInterest(text: string, label: string): Cents | null {
  const escaped = label.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!escaped) return null;
  const m = new RegExp(`${escaped}\\s*\\$?([\\d,]+\\.\\d{2})`, 'i').exec(text);
  return m ? parseCents(m[1]!.replace(/,/g, '')) : null;
}

/**
 * For a loan account: each credit whose NAME or MEMO states its interest is followed by an
 * interest row of minus that amount, external id `<payment id>:interest`, so the loan moves by
 * principal only and a re-import skips both rows. Other accounts, and loans that generate
 * their own interest rows, get the candidates back unchanged.
 */
export function splitLoanInterest(candidates: ImportCandidate[], account: Account): ImportCandidate[] {
  // A loan posting generated interest would count it twice.
  if (account.kind !== 'loan' || account.loan?.generateInterest) return candidates;
  const label = account.loan?.interestLabel ?? DEFAULT_INTEREST_LABEL;
  if (!label.trim()) return candidates;
  return candidates.flatMap((c) => {
    const interest = c.amount > 0 ? statedInterest(`${c.descriptor} ${c.memo}`, label) : null;
    // More interest than the payment means the text was misread; leave the row whole and let
    // the balance check show the difference.
    if (interest === null || interest <= 0 || interest > c.amount) return [c];
    return [c, { externalId: `${c.externalId}:interest`, date: c.date, amount: -interest, descriptor: 'Interest', memo: c.memo, source: c.source }];
  });
}

/**
 * The balance Magpie should show for a file's ledger balance. A loan owes, so it shows as
 * negative whichever sign the lender writes; other accounts take the file's number as is.
 */
export function expectedFileBalance(account: Account, ledgerBalance: Cents): Cents {
  return account.kind === 'loan' ? -Math.abs(ledgerBalance) : ledgerBalance;
}
