/**
 * Crypto holdings priced in CAD (design 2026-12-12, extends spec §4.8). A tracking account
 * records how much of one coin it holds; a price update writes one balance adjustment per
 * account per day so the account shows units × price. Past rows are never rewritten.
 */
import { accountBalances } from './ledger';
import { formatMoney } from './money';
import type { Account, Cents, IsoDate, Transaction } from './types';

export interface CoinInfo { id: string; symbol: string; name: string }

/** Suggestions for the coin field; any CoinGecko id works, these only supply a short label. */
export const KNOWN_COINS: CoinInfo[] = [
  { id: 'bitcoin', symbol: 'BTC', name: 'Bitcoin' },
  { id: 'bitcoin-cash', symbol: 'BCH', name: 'Bitcoin Cash' },
  { id: 'bitcoin-cash-sv', symbol: 'BSV', name: 'Bitcoin SV' },
  { id: 'litecoin', symbol: 'LTC', name: 'Litecoin' },
  { id: 'ethereum', symbol: 'ETH', name: 'Ethereum' },
  { id: 'dogecoin', symbol: 'DOGE', name: 'Dogecoin' },
  { id: 'solana', symbol: 'SOL', name: 'Solana' },
];

/**
 * Whether price updates cover this account: it holds a coin, is open, is off-budget (an
 * on-budget account would feed every price move into the budget) and is not a loan.
 */
export function isPriced(a: Account): boolean {
  return !!a.crypto && !a.closed && !a.onBudget && a.kind !== 'loan';
}

/** The coin's ticker when known, otherwise its id. */
export function coinLabel(coinId: string): string {
  return KNOWN_COINS.find((c) => c.id === coinId)?.symbol ?? coinId;
}

/** Deterministic, so a second update the same day (or a second device) replaces the day's row. */
export function priceRowId(accountId: string, date: IsoDate): string {
  return `px_${accountId}_${date}`;
}

/** A plain non-negative decimal such as `0.00012345`; null for anything else (signs, exponents, hex). */
export function parseUnits(text: string): number | null {
  const s = text.trim();
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  return Number(s);
}

/**
 * Round a float amount of dollars to cents. The detour through toFixed(6) absorbs binary
 * error first, so 0.5 × 0.03 (1.4999999… cents in floating point) rounds to 2 as written.
 */
function dollarsToCents(dollars: number): Cents {
  return Math.round(Number((dollars * 100).toFixed(6)));
}

/** `$68,646.00` at or above a dollar; below it, up to 8 decimals with trailing zeros trimmed. */
export function formatPrice(price: number): string {
  if (price >= 1 || price === 0) return formatMoney(dollarsToCents(price));
  const s = price.toFixed(8).replace(/0+$/, '');
  return `$${s.endsWith('.') ? `${s}00` : s}`;
}

/** Units in plain decimals: String(1e-7) would print "1e-7". */
export function formatUnits(units: number): string {
  return units.toLocaleString('en-US', { maximumFractionDigits: 20, useGrouping: false });
}

export interface PriceAdjustment {
  /** `priceRowId(accountId, date)`. */
  id: string;
  accountId: string;
  date: IsoDate;
  /** Balance the account should show: units × price, in cents. */
  target: Cents;
  /** What the day's row must carry; 0 means the balance is already right without one. */
  amount: Cents;
  memo: string;
}

/**
 * The day row each priced account (`isPriced`) with a finite, non-negative price needs. The
 * base is today's working balance without today's own row, so recomputing replaces that row
 * instead of adding to it; a row dated after today counts on its own day.
 */
export function priceAdjustments(
  accounts: Account[], transactions: Transaction[], prices: Map<string, number>, today: IsoDate,
): PriceAdjustment[] {
  const balances = accountBalances(accounts, transactions, today);
  const out: PriceAdjustment[] = [];
  for (const a of accounts) {
    if (!isPriced(a)) continue;
    const price = prices.get(a.crypto!.coinId);
    if (price === undefined || !Number.isFinite(price) || price < 0) continue;
    const id = priceRowId(a.id, today);
    const dayRow = transactions.find((t) => t.id === id && !t.deleted);
    const base = (balances.get(a.id)?.working ?? 0) - (dayRow?.amount ?? 0);
    const target = dollarsToCents(a.crypto!.units * price);
    out.push({
      id, accountId: a.id, date: today, target, amount: target - base,
      memo: `${formatUnits(a.crypto!.units)} ${coinLabel(a.crypto!.coinId)} @ ${formatPrice(price)}`,
    });
  }
  return out;
}
