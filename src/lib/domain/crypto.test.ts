import { describe, expect, test } from 'vitest';
import { coinLabel, formatPrice, formatUnits, parseUnits, priceAdjustments, priceRowId } from './crypto';
import type { Account, Transaction } from './types';

const stamp = { updatedAt: 1, deleted: false };
const acct = (id: string, extra: Partial<Account> = {}): Account => ({
  ...stamp, id, name: id, kind: 'investment', onBudget: false, closed: false, sortOrder: 0, note: '', ...extra,
});
const tx = (id: string, accountId: string, amount: number, date = '2026-12-01'): Transaction => ({
  ...stamp, id, accountId, date, memo: '', amount, cleared: 'cleared', status: 'ok',
  source: { kind: 'manual', batchId: 'b' }, lines: [{ amount, memo: '' }],
});
const TODAY = '2026-12-12';

describe('crypto', () => {
  test('a day row id is per account per day', () => {
    expect(priceRowId('acc1', TODAY)).toBe('px_acc1_2026-12-12');
  });

  test('the day row carries the difference between units × price and the balance', () => {
    const accounts = [acct('btc', { crypto: { coinId: 'bitcoin', units: 0.5, payeeName: 'P' } })];
    const [adj] = priceAdjustments(accounts, [tx('t1', 'btc', 2000000)], new Map([['bitcoin', 50000]]), TODAY);
    expect(adj).toEqual({ id: 'px_btc_2026-12-12', accountId: 'btc', date: TODAY, target: 2500000, amount: 500000, memo: '0.5 BTC @ $50,000.00' });
  });

  test('target rounds to the cent', () => {
    const accounts = [acct('btc', { crypto: { coinId: 'bitcoin', units: 0.5, payeeName: 'P' } })];
    expect(priceAdjustments(accounts, [], new Map([['bitcoin', 0.03]]), TODAY)[0]!.target).toBe(2);
    expect(priceAdjustments(accounts, [], new Map([['bitcoin', 0.01]]), TODAY)[0]!.target).toBe(1);
  });

  test('an existing day row is replaced, not stacked: its own amount is left out of the base', () => {
    const accounts = [acct('btc', { crypto: { coinId: 'bitcoin', units: 0.5, payeeName: 'P' } })];
    const rows = [tx('t1', 'btc', 2000000), tx('px_btc_2026-12-12', 'btc', 500000, TODAY)];
    const [adj] = priceAdjustments(accounts, rows, new Map([['bitcoin', 60000]]), TODAY);
    expect(adj!.amount).toBe(1000000);   // 30,000.00 target − 20,000.00 without the day row
    // Yesterday's row is history and counts toward the base.
    const older = [tx('t1', 'btc', 2000000), tx('px_btc_2026-12-11', 'btc', 500000, '2026-12-11')];
    expect(priceAdjustments(accounts, older, new Map([['bitcoin', 60000]]), TODAY)[0]!.amount).toBe(500000);
  });

  test('a row dated after today is left out of the base: it counts on its own day', () => {
    const accounts = [acct('btc', { crypto: { coinId: 'bitcoin', units: 0.5, payeeName: 'P' } })];
    const rows = [tx('t1', 'btc', 2000000), tx('later', 'btc', 100000, '2026-12-20')];
    expect(priceAdjustments(accounts, rows, new Map([['bitcoin', 50000]]), TODAY)[0]!.amount).toBe(500000);
  });

  test('units of 0 bring the account to zero; a balance already right gives amount 0', () => {
    const sold = [acct('btc', { crypto: { coinId: 'bitcoin', units: 0, payeeName: 'P' } })];
    expect(priceAdjustments(sold, [tx('t1', 'btc', 12345)], new Map([['bitcoin', 50000]]), TODAY)[0]).toMatchObject({ target: 0, amount: -12345 });
    const held = [acct('btc', { crypto: { coinId: 'bitcoin', units: 1, payeeName: 'P' } })];
    expect(priceAdjustments(held, [tx('t1', 'btc', 5000000)], new Map([['bitcoin', 50000]]), TODAY)[0]!.amount).toBe(0);
  });

  test('closed, on-budget, loan, unpriced and coinless accounts are skipped', () => {
    const c = { crypto: { coinId: 'bitcoin', units: 1, payeeName: 'P' } };
    const accounts = [
      acct('closed', { ...c, closed: true }), acct('onb', { ...c, onBudget: true, kind: 'chequing' }), acct('loan', { ...c, kind: 'loan' }),
      acct('nopx', { crypto: { coinId: 'mystery', units: 1, payeeName: 'P' } }), acct('plain'), acct('ok', c),
    ];
    const out = priceAdjustments(accounts, [], new Map([['bitcoin', 10], ['plain', 10]]), TODAY);
    expect(out.map((a) => a.accountId)).toEqual(['ok']);
    expect(priceAdjustments([acct('nan', c)], [], new Map([['bitcoin', NaN]]), TODAY)).toEqual([]);
  });

  test('labels, units and prices read the way the owner types and expects them', () => {
    expect(coinLabel('bitcoin-cash-sv')).toBe('BSV');
    expect(coinLabel('some-new-coin')).toBe('some-new-coin');
    expect(parseUnits('0.00012345')).toBe(0.00012345);
    expect(parseUnits(' 2 ')).toBe(2);
    expect(parseUnits('.5')).toBe(0.5);
    for (const bad of ['-1', '1e3', 'abc', '', '1.2.3', '0x10']) expect(parseUnits(bad)).toBeNull();
    expect(formatPrice(68646)).toBe('$68,646.00');
    expect(formatPrice(20.475)).toBe('$20.48');
    expect(formatPrice(0.123)).toBe('$0.123');
    expect(formatPrice(0.00001234)).toBe('$0.00001234');
    expect(formatPrice(0)).toBe('$0.00');
    expect(formatPrice(0.000000001)).toBe('$0.00');
    expect(formatUnits(0.0000001)).toBe('0.0000001');
    expect(formatUnits(0.12345678)).toBe('0.12345678');
    expect(formatUnits(2)).toBe('2');
  });
});
