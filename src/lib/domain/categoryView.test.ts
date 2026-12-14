import { describe, expect, test } from 'vitest';
import { categoryLines } from './categoryView';
import type { Account, Line, Transaction } from './types';

const st = { updatedAt: 1, editedAt: 1, deleted: false };
const account = (id: string, over: Partial<Account> = {}): Account => ({ ...st, id, name: id, kind: 'chequing', onBudget: true, closed: false, sortOrder: 0, note: '', ...over });
const accounts = [account('chq'), account('card', { kind: 'credit' }), account('trk', { kind: 'asset', onBudget: false })];
let n = 0;
function tx(date: string, lines: Line[], over: Partial<Transaction> = {}): Transaction {
  const amount = lines.reduce((s, l) => s + l.amount, 0);
  return { ...st, id: `t${++n}`, accountId: 'chq', date, memo: '', amount, cleared: 'cleared', status: 'ok', source: { kind: 'manual', batchId: 'b' }, lines, ...over };
}
const on = (categoryId: string, amount: number, memo = ''): Line => ({ amount, memo, categoryId });

describe('categoryLines', () => {
  test('a month shows its lines newest first; total is the month, lifetime is every month', () => {
    const txs = [tx('2026-08-03', [on('cat_a', -1000)]), tx('2026-08-20', [on('cat_a', -2000)]), tx('2026-07-10', [on('cat_a', -500)])];
    const aug = categoryLines('cat_a', txs, accounts, '2026-08');
    expect(aug.rows.map((r) => r.amount)).toEqual([-2000, -1000]);
    expect(aug.total).toBe(-3000);
    expect(aug.lifetime).toBe(-3500);
    const all = categoryLines('cat_a', txs, accounts);
    expect(all.rows).toHaveLength(3);
    expect(all.total).toBe(-3500);
  });
  test('money back in nets against spending', () => {
    const txs = [tx('2026-08-03', [on('cat_a', -5000)]), tx('2026-08-28', [on('cat_a', 5000)])];
    expect(categoryLines('cat_a', txs, accounts).lifetime).toBe(0);
  });
  test("a split shows only its line, with the line's memo or else the transaction's", () => {
    const t = tx('2026-08-03', [on('cat_a', -3000), on('cat_b', -1000, 'Batteries')], { memo: 'Big shop' });
    const a = categoryLines('cat_a', [t], accounts).rows;
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ amount: -3000, memo: 'Big shop', key: `${t.id}:0`, txId: t.id, lineIndex: 0 });
    expect(categoryLines('cat_b', [t], accounts).rows[0]).toMatchObject({ amount: -1000, memo: 'Batteries', key: `${t.id}:1` });
  });
  test("a transfer to a tracking account carrying the category shows with the budget's sign", () => {
    const fromChq = tx('2026-08-03', [{ amount: -4000, memo: '', transferAccountId: 'trk', categoryId: 'cat_a' }]);
    expect(categoryLines('cat_a', [fromChq], accounts).rows.map((r) => r.amount)).toEqual([-4000]);
    const fromTrk = tx('2026-08-03', [{ amount: 4000, memo: '', transferAccountId: 'chq', categoryId: 'cat_a' }], { accountId: 'trk' });
    expect(categoryLines('cat_a', [fromTrk], accounts).rows.map((r) => r.amount)).toEqual([-4000]);
  });
  test('deleted transactions, other categories and reporting-only lines never show', () => {
    const txs = [
      tx('2026-08-03', [on('cat_a', -1000)], { deleted: true }),
      tx('2026-08-03', [on('cat_b', -1000)]),
      tx('2026-08-03', [on('cat_a', -1000)], { accountId: 'trk' }),
    ];
    const got = categoryLines('cat_a', txs, accounts);
    expect(got.rows).toHaveLength(0);
    expect(got.lifetime).toBe(0);
  });
});
