import { accountBalances } from './ledger';
import type { Account, Cents, Transaction } from './types';

/** An open account whose working balance is under the minimum set on it. */
export interface LowBalance {
  accountId: string;
  balance: Cents;
  minimum: Cents;
  /** How far under: what it takes to bring the account back to its minimum. */
  short: Cents;
}

/**
 * Every open account below its `minBalance`, in list order. The working balance is the one
 * checked, so a payment entered but not yet cleared already counts against the floor.
 */
export function lowBalances(accounts: Account[], transactions: Transaction[]): LowBalance[] {
  const balances = accountBalances(accounts, transactions);
  const out: LowBalance[] = [];
  for (const a of [...accounts].sort((x, y) => x.sortOrder - y.sortOrder)) {
    if (a.closed || a.deleted || a.minBalance === undefined) continue;
    const balance = balances.get(a.id)?.working ?? 0;
    if (balance < a.minBalance) out.push({ accountId: a.id, balance, minimum: a.minBalance, short: a.minBalance - balance });
  }
  return out;
}
