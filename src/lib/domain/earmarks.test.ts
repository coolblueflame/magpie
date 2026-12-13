import { describe, expect, test } from 'vitest';
import { earmarkBuckets } from './earmarks';
import type { Account, EarmarkMove, Line, Transaction } from './types';

type Split = { categoryId: string; amount: number }[];
const tfsa = (split: Split = [], moves: EarmarkMove[] = [], start = '2026-01-01'): Account => ({
  id: 'tfsa', name: 'TFSA', kind: 'investment', onBudget: false, closed: false, sortOrder: 1, note: '', updatedAt: 1, deleted: false,
  earmarks: { start, split, moves },
});
const tx = (id: string, accountId: string, date: string, amount: number, lines: Line[] = [{ amount, memo: '' }]): Transaction =>
  ({ id, accountId, date, memo: '', amount, cleared: 'cleared', status: 'ok', source: { kind: 'manual', batchId: 'b' }, lines, updatedAt: 1, deleted: false });
/** A price move or interest on the TFSA itself. */
const drift = (id: string, date: string, cents: number, categoryId?: string) => tx(id, 'tfsa', date, cents, [{ amount: cents, memo: '', ...(categoryId ? { categoryId } : {}) }]);
/** Money moved between chequing and the TFSA, owned by chequing: positive `cents` goes into the TFSA. */
const fromChq = (id: string, date: string, cents: number, categoryId?: string) =>
  tx(id, 'chq', date, -cents, [{ amount: -cents, memo: '', transferAccountId: 'tfsa', ...(categoryId ? { categoryId } : {}) }]);
const goal = (categoryId: string, amount: number) => ({ categoryId, amount });

describe('earmarkBuckets', () => {
  test('an account without earmarks has no buckets', () => {
    expect(earmarkBuckets({ ...tfsa(), earmarks: undefined }, [])).toBeNull();
  });

  test('history before the start is one opening balance, whatever categories its rows carry', () => {
    const rows = [fromChq('a', '2025-03-01', 800000, 'cat_reno'), drift('b', '2025-06-01', 200000)];
    expect(earmarkBuckets(tfsa([goal('cat_reno', 400000)]), rows)).toEqual({
      unassigned: 600000, goals: [{ categoryId: 'cat_reno', amount: 400000 }],
    });
  });

  test('a market move spreads by bucket size and the buckets still sum to the balance', () => {
    const rows = [drift('a', '2025-01-01', 1000000), drift('b', '2026-02-01', -1001)];
    const r = earmarkBuckets(tfsa([goal('cat_reno', 400000), goal('cat_kids', 100000)]), rows)!;
    // 40% / 10% / 50% of -10.01, cents shared by largest remainder.
    expect(r).toEqual({ unassigned: 499499, goals: [{ categoryId: 'cat_reno', amount: 399600 }, { categoryId: 'cat_kids', amount: 99900 }] });
    expect(r.unassigned + r.goals.reduce((s, g) => s + g.amount, 0)).toBe(1000000 - 1001);
  });

  test('money in with a budget category fills that bucket; money out with one empties it', () => {
    const rows = [drift('a', '2025-01-01', 100000), fromChq('in', '2026-03-01', 50000, 'cat_kids'), fromChq('out', '2026-04-01', -20000, 'cat_reno')];
    expect(earmarkBuckets(tfsa([goal('cat_reno', 30000)]), rows)).toEqual({
      unassigned: 70000, goals: [{ categoryId: 'cat_reno', amount: 10000 }, { categoryId: 'cat_kids', amount: 50000 }],
    });
  });

  test('a transfer without a category, or into Ready to Assign, lands in Unassigned', () => {
    const rows = [drift('a', '2025-01-01', 100000), fromChq('in', '2026-03-01', 5000), fromChq('out', '2026-03-02', -3000, 'rta')];
    expect(earmarkBuckets(tfsa([goal('cat_reno', 30000)]), rows)).toEqual({
      unassigned: 72000, goals: [{ categoryId: 'cat_reno', amount: 30000 }],
    });
  });

  test('a withdrawal past what a goal holds leaves it negative instead of borrowing', () => {
    const rows = [drift('a', '2025-01-01', 100000), fromChq('out', '2026-03-01', -40000, 'cat_reno')];
    expect(earmarkBuckets(tfsa([goal('cat_reno', 30000)]), rows)!.goals).toEqual([{ categoryId: 'cat_reno', amount: -10000 }]);
  });

  test('the split divides the start day opening; a later move counts after its day rows, goal to goal or back to Unassigned', () => {
    const rows = [drift('a', '2025-01-01', 100000), drift('s', '2026-01-01', 2000), drift('b', '2026-05-01', 10000)];
    const moves: EarmarkMove[] = [
      { id: 'm2', date: '2026-05-01', amount: 50000, from: 'cat_reno', to: 'cat_kids' },
      { id: 'm3', date: '2026-06-01', amount: 5000, from: 'cat_kids' },
    ];
    // Start day: the split first, then that day's 20.00 price move adds 10.00 to each half.
    // May 1: the 100.00 price move spreads over 510.00 / 510.00 first, then the move takes 500.00 of Reno's 560.00.
    expect(earmarkBuckets(tfsa([goal('cat_reno', 50000)], moves), rows)).toEqual({
      unassigned: 56000 + 5000, goals: [{ categoryId: 'cat_reno', amount: 6000 }, { categoryId: 'cat_kids', amount: 50000 - 5000 }],
    });
  });

  test('with nothing positive to spread over, a move lands in Unassigned', () => {
    const rows = [fromChq('out', '2026-02-01', -1000, 'cat_reno'), drift('b', '2026-03-01', 700)];
    expect(earmarkBuckets(tfsa(), rows)).toEqual({ unassigned: 700, goals: [{ categoryId: 'cat_reno', amount: -1000 }] });
  });

  test('a split row is read line by line, and deleted rows count for nothing', () => {
    const mixed = tx('s', 'tfsa', '2026-02-01', 1500, [
      { amount: 1000, memo: '', transferAccountId: 'chq', categoryId: 'cat_kids' },
      { amount: 500, memo: '' },
    ]);
    const gone = { ...drift('g', '2026-02-02', 99999), deleted: true };
    // The tagged line lands first, so the untagged one spreads over Kids, the only bucket holding money.
    expect(earmarkBuckets(tfsa(), [mixed, gone])).toEqual({ unassigned: 0, goals: [{ categoryId: 'cat_kids', amount: 1500 }] });
  });
});
