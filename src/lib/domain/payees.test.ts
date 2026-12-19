import { describe, expect, test } from 'vitest';
import { autoPayeeId, normalisePayeeKey, payeeFold, payeeLastCategories, payeeLastCategory, payeeUsage, suggestPayee } from './payees';
import type { Transaction } from './types';
import { seedData } from './seed';

describe('payees', () => {
  const s = seedData('2026-09');
  const accountsById = new Map(s.accounts.map((a) => [a.id, a]));
  test('normalisePayeeKey folds case and whitespace', () => {
    expect(normalisePayeeKey('  SQ *Coffee   Co ')).toBe('sq *coffee co');
  });
  test('autoPayeeId is one id per key, distinct across keys, with no spaces or colons', () => {
    expect(autoPayeeId('Interest')).toBe('pay_auto_interest');
    expect(autoPayeeId('  BALANCE   adjustment ')).toBe(autoPayeeId('Balance adjustment'));
    expect(autoPayeeId('Balance adjustment')).not.toBe(autoPayeeId('Balance-adjustment'));
    expect(autoPayeeId('Balance adjustment')).not.toBe(autoPayeeId('Balance%20adjustment'));
    expect(autoPayeeId('Gains: crypto')).not.toMatch(/[\s:]/);
  });
  test('payeeLastCategory takes the newest confirmed single-line budget row', () => {
    expect(payeeLastCategory('pay_grocer', s.transactions, accountsById)).toBe('cat_groc');
    expect(payeeLastCategory('pay_employer', s.transactions, accountsById)).toBe('rta');
    expect(payeeLastCategory('pay_mystery', s.transactions, accountsById)).toBeUndefined();   // only a new row
    expect(payeeLastCategory('nobody', s.transactions, accountsById)).toBeUndefined();
  });
  test('payeeLastCategories agrees with payeeLastCategory for every payee', () => {
    const all = payeeLastCategories(s.transactions, accountsById);
    for (const p of s.payees) expect(all.get(p.id)).toBe(payeeLastCategory(p.id, s.transactions, accountsById));
  });
  test('suggestPayee finds the twin of a raw descriptor among payees with history', () => {
    const cats = payeeLastCategories(s.transactions, accountsById);
    const has = (id: string) => cats.has(id);
    expect(suggestPayee('GROCER MART #12 TOWNSVILLE', s.payees, has)!.payee.id).toBe('pay_grocer');
    expect(suggestPayee('SQ *ARCADE FUN CENTRE SK', s.payees, has)!.payee.id).toBe('pay_arcade');
    expect(suggestPayee('TOTALLY UNRELATED LLC', s.payees, has)).toBeNull();
    expect(suggestPayee('Grocer', s.payees, has, 'pay_grocer')).toBeNull();       // its own payee never suggests itself
    expect(suggestPayee('Mystery', s.payees, has)).toBeNull();                    // Mystery has no history
  });
  test('payeeUsage counts and dates', () => {
    const u = payeeUsage(s.transactions);
    expect(u.get('pay_grocer')).toEqual({ count: 4, last: '2026-09-05' });
    expect(u.get('pay_landlord')!.count).toBe(3);
  });
});

describe('payeeFold', () => {
  const row = (id: string, payeeId?: string, deleted = false) =>
    ({ id, accountId: 'a', date: '2026-11-01', memo: '', amount: -100, cleared: 'uncleared', status: 'ok', lines: [{ amount: -100, memo: '' }], updatedAt: 0, deleted, ...(payeeId ? { payeeId } : {}) }) as Transaction;
  const rows = [row('a1', 'A'), row('a2', 'A'), row('a3', 'A'), row('a4', 'A'), row('a5', 'A', true), row('b1', 'B'), row('b2', 'B'), row('n1'), row('c1', 'C')];
  test('folds each ticked payee once and counts the rows that move with it', () => {
    expect(payeeFold(rows, ['a1', 'a2', 'b1'], 'C')).toEqual({ oldIds: ['A', 'B'], alsoMoves: 3 });
  });
  test('a row with no payee folds nothing; the payee typed is never folded into itself', () => {
    expect(payeeFold(rows, ['n1'], 'C')).toEqual({ oldIds: [], alsoMoves: 0 });
    expect(payeeFold(rows, ['a1', 'b1'], 'A')).toEqual({ oldIds: ['B'], alsoMoves: 1 });
  });
  test('a new payee (no id yet) takes every ticked payee', () => {
    expect(payeeFold(rows, ['a1', 'c1'], undefined)).toEqual({ oldIds: ['A', 'C'], alsoMoves: 3 });
  });
});
