/**
 * Earmarks (design 2026-12-13): a tracking account's balance split across goals, each goal a
 * budget category, the rest Unassigned. Nothing is stored but the start date and the moves;
 * every amount comes from replaying the account's rows, so the buckets always sum to its balance.
 */
import { RTA, type Account, type Cents, type IsoDate, type Transaction } from './types';

export interface EarmarkResult {
  unassigned: Cents;
  /** Goals in the order they first held money. */
  goals: { categoryId: string; amount: Cents }[];
}

/** One change to the account: a tagged transfer fills its goal; anything else spreads. */
type Effect = { date: IsoDate; order: string; amount: Cents; goal?: string; spread: boolean };

/** The bucket a transfer line lands in: its budget category, or Unassigned for none or Ready to Assign. */
const goalOf = (categoryId: string | undefined) => (categoryId && categoryId !== RTA ? categoryId : undefined);

/** Every line's effect on `accountId`, own rows and the far side of transfers owned elsewhere. */
function effects(accountId: string, transactions: Transaction[]): Effect[] {
  const out: Effect[] = [];
  for (const tx of transactions) {
    if (tx.deleted) continue;
    tx.lines.forEach((l, i) => {
      const order = `${tx.id}:${String(i).padStart(4, '0')}`;
      if (tx.accountId === accountId) {
        // A transfer moves its goal's money; a plain line (price move, interest, set balance) is growth.
        if (l.transferAccountId) out.push({ date: tx.date, order, amount: l.amount, goal: goalOf(l.categoryId), spread: false });
        else out.push({ date: tx.date, order, amount: l.amount, spread: true });
      } else if (l.transferAccountId === accountId) {
        out.push({ date: tx.date, order, amount: -l.amount, goal: goalOf(l.categoryId), spread: false });
      }
    });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
}

/**
 * Share `amount` across the buckets holding money, in proportion to what each holds, cents by
 * largest remainder so the shares add up exactly. With nothing positive to share over, it all
 * lands in Unassigned (key '').
 */
function spread(buckets: Map<string, Cents>, amount: Cents): void {
  const holders = [...buckets].filter(([, v]) => v > 0);
  const total = holders.reduce((s, [, v]) => s + v, 0);
  if (total <= 0) { buckets.set('', (buckets.get('') ?? 0) + amount); return; }
  // BigInt: amount × holding can pass 2^53 for large balances.
  const sign = amount < 0 ? -1n : 1n;
  const abs = BigInt(Math.abs(amount)), big = BigInt(total);
  const shares = holders.map(([key, v]) => ({ key, whole: (abs * BigInt(v)) / big, rest: (abs * BigInt(v)) % big }));
  let left = abs - shares.reduce((s, x) => s + x.whole, 0n);
  // Array sort is stable, so equal remainders keep bucket order and the earlier bucket gets the cent.
  for (const s of [...shares].sort((a, b) => (a.rest === b.rest ? 0 : a.rest > b.rest ? -1 : 1))) {
    if (left === 0n) break;
    s.whole += 1n;
    left -= 1n;
  }
  for (const s of shares) buckets.set(s.key, buckets.get(s.key)! + Number(sign * s.whole));
}

/**
 * What each goal holds of a tracking account, from its earmarks and rows; null without earmarks.
 * Rows before the start make up the opening balance, which the split divides. From the start,
 * a move counts after its day's rows: whoever moves money sees that day's figures, price
 * updates included, so a move made today must not act on yesterday's buckets.
 */
export function earmarkBuckets(account: Account, transactions: Transaction[]): EarmarkResult | null {
  const marks = account.earmarks;
  if (!marks) return null;
  const buckets = new Map<string, Cents>([['', 0]]);
  const touch = (key: string | undefined) => { if (key && !buckets.has(key)) buckets.set(key, 0); return key ?? ''; };
  const all = effects(account.id, transactions);
  buckets.set('', all.filter((e) => e.date < marks.start).reduce((s, e) => s + e.amount, 0));
  for (const s of marks.split) {
    touch(s.categoryId);
    buckets.set(s.categoryId, buckets.get(s.categoryId)! + s.amount);
    buckets.set('', buckets.get('')! - s.amount);
  }
  const rows = all.filter((e) => e.date >= marks.start);
  const moves = [...marks.moves].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  let mi = 0;
  /** Apply every move dated before `date`. */
  const movesBefore = (date: IsoDate) => {
    for (; mi < moves.length && moves[mi]!.date < date; mi++) {
      const m = moves[mi]!;
      const from = touch(m.from), to = touch(m.to);
      buckets.set(from, buckets.get(from)! - m.amount);
      buckets.set(to, buckets.get(to)! + m.amount);
    }
  };
  for (const e of rows) {
    movesBefore(e.date);
    if (e.spread) spread(buckets, e.amount);
    else { const key = touch(e.goal); buckets.set(key, buckets.get(key)! + e.amount); }
  }
  movesBefore('9999-12-32');
  const unassigned = buckets.get('')!;
  buckets.delete('');
  return { unassigned, goals: [...buckets].map(([categoryId, amount]) => ({ categoryId, amount })) };
}
