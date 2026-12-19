import { describe, expect, test } from 'vitest';
import { autoPayeeId, duplicateGroups, likePayees, normalisePayeeKey, payeeFold, payeeLastCategories, payeeLastCategory, payeeUsage, similarPayees, suggestPayee } from './payees';
import type { Payee, Transaction } from './types';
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

describe('similar payees', () => {
  const pay = (id: string, name: string, deleted = false): Payee => ({ id, name, aliases: [], note: '', updatedAt: 0, ...(deleted ? { deleted: true } : {}) } as Payee);
  const uses = (counts: Record<string, number>) => new Map(Object.entries(counts).map(([id, count]) => [id, { count, last: '2026-12-01' }]));

  test('store-number and order-code variants of one place are alike; different people and a shared generic word are not', () => {
    expect(likePayees('Shoppers Drug Mart #0412', 'SHOPPERS DRUG MART 1187')).toBe(true);
    expect(likePayees('MKTPL CA*2K4XY91Q0', 'MKTPL CA*7HQ22LM08')).toBe(true);
    expect(likePayees('Corner Grocer', 'Corner Grocer Ltd')).toBe(true);
    expect(likePayees('INTERAC E-TRF Alex Example', 'INTERAC E-TRF Jordan Sample')).toBe(false);
    expect(likePayees('Corner Grocer', 'Corner Pizza')).toBe(false);
    expect(likePayees('Corner Grocer', 'Corner Grocer')).toBe(true);
    // Different people with a first name in common, and accounts of one bank, share most words but not all.
    expect(likePayees('INTERAC E-TRF Alex Smith', 'INTERAC E-TRF Alex Jones')).toBe(false);
    expect(likePayees('Royal Bank Visa Payment', 'Royal Bank Mortgage Payment')).toBe(false);
    // A bank's generic e-transfer descriptor is not every person sent money that way.
    expect(likePayees('Interac e-Transfer Sent', 'Interac e-Transfer Sent Alex Smith')).toBe(false);
    // Names with no long word are alike only when they are the same name.
    expect(likePayees('BP', 'bp')).toBe(true);
    expect(likePayees('A&W', 'A&W')).toBe(true);
    expect(likePayees('BP', 'A&W')).toBe(false);
  });

  test('a payee\'s similar ones: alike, live, never itself, most used first, at most the limit', () => {
    const me = pay('a', 'Shoppers Drug Mart #1');
    const all = [me, pay('b', 'Shoppers Drug Mart #2'), pay('c', 'SHOPPERS DRUG MART 3'), pay('d', 'Shoppers Drug Mart #4', true), pay('e', 'Paper Shop')];
    expect(similarPayees(me, all, uses({ b: 1, c: 5 })).map((p) => p.id)).toEqual(['c', 'b']);
    expect(similarPayees(me, all, uses({}), 1)).toHaveLength(1);
  });

  test('duplicate groups are stars around the most used payee and never chain', () => {
    // b is like a and c; a and c are not alike. b is the most used, so it gathers both (then by use, then name).
    const a = pay('a', 'North Bakery Main');
    const b = pay('b', 'North Bakery Main Street');
    const c = pay('c', 'Bakery Main Street');
    expect(likePayees(a.name, c.name)).toBe(false);
    expect(duplicateGroups([a, b, c], uses({ b: 9 })).map((g) => g.map((p) => p.id))).toEqual([['b', 'c', 'a']]);
    // With a the most used, a gathers b only; c is like nothing left, so it is in no group.
    expect(duplicateGroups([a, b, c], uses({ a: 9 })).map((g) => g.map((p) => p.id))).toEqual([['a', 'b']]);
    expect(duplicateGroups([a, pay('x', 'North Bakery Main', true)], uses({}))).toEqual([]);
  });
});
