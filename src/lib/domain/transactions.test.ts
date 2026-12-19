import { describe, expect, test } from 'vitest';
import { draftFromTransaction, emptyDraft, fieldsFromDraft } from './transactions';
import { seedData } from './seed';

describe('transaction drafts', () => {
  const s = seedData('2026-09');
  const accountsById = new Map(s.accounts.map((a) => [a.id, a]));
  const byId = (id: string) => s.transactions.find((t) => t.id === id)!;

  test('round-trips a transfer with a category and far state', () => {
    const tx = byId('seed_t6');
    const d = draftFromTransaction(tx);
    expect(d).toMatchObject({ outflow: 50000, inflow: 0, split: false, target: { type: 'transfer', accountId: 'acc_inv', categoryId: 'cat_save', farCleared: 'cleared' } });
    const f = fieldsFromDraft(d, accountsById);
    expect(f.amount).toBe(-50000);
    expect(f.lines).toEqual(tx.lines);
    expect(f.status).toBe('ok');
  });
  test('a split draft builds lines and needs every line to sum', () => {
    const d = { ...emptyDraft('acc_card', '2026-09-06'), outflow: 1200, split: true, lines: [
      { target: { type: 'category' as const, categoryId: 'cat_groc' }, amount: -800, memo: 'a' },
      { target: { type: 'category' as const, categoryId: 'cat_fun' }, amount: -400, memo: 'b' },
    ] };
    const f = fieldsFromDraft(d, accountsById);
    expect(f.lines).toHaveLength(2);
    expect(f.status).toBe('ok');
    expect(draftFromTransaction({ ...byId('seed_t1'), ...f }).lines).toHaveLength(2);
    expect(() => fieldsFromDraft({ ...d, outflow: 1300 }, accountsById)).toThrow(/sum/);
  });
  test('a receipt of null removes the row\'s receipt; a draft without one leaves it alone', () => {
    const d = { ...emptyDraft('acc_card', '2026-09-06'), outflow: 500 };
    const removed = fieldsFromDraft({ ...d, receipt: null }, accountsById);
    expect('receipt' in removed && removed.receipt === undefined).toBe(true);
    expect('receipt' in fieldsFromDraft(d, accountsById)).toBe(false);
    expect(fieldsFromDraft({ ...d, receipt: { total: 1000, percent: 50 } }, accountsById).receipt).toEqual({ total: 1000, percent: 50 });
  });
  test('a one-line row\'s tax and each split line\'s tax reach the draft', () => {
    const one = { ...byId('seed_t1'), lines: [{ ...byId('seed_t1').lines[0]!, tax: { gst: 10, pst: 12 } }] };
    expect(draftFromTransaction(one).tax).toEqual({ gst: 10, pst: 12 });
    const split = { ...byId('seed_t1'), amount: -1200, lines: [
      { categoryId: 'cat_groc', amount: -800, memo: '', tax: { gst: 40, pst: 0 } },
      { categoryId: 'cat_fun', amount: -400, memo: '' },
    ] };
    const d = draftFromTransaction(split);
    expect(d.lines.map((l) => l.tax)).toEqual([{ gst: 40, pst: 0 }, undefined]);
    expect(d.tax).toBeUndefined();
  });
  test('a draft\'s tax is written to its line, and a line without tax gets no tax key', () => {
    const d = { ...emptyDraft('acc_card', '2026-09-06'), outflow: 6255, target: { type: 'category' as const, categoryId: 'cat_fun' }, tax: { gst: 245, pst: 294 } };
    expect(fieldsFromDraft(d, accountsById).lines[0]!.tax).toEqual({ gst: 245, pst: 294 });
    expect('tax' in fieldsFromDraft({ ...d, tax: undefined }, accountsById).lines[0]!).toBe(false);
    const split = { ...emptyDraft('acc_card', '2026-09-06'), outflow: 1200, split: true, lines: [
      { target: { type: 'category' as const, categoryId: 'cat_groc' }, amount: -800, memo: 'a', tax: { gst: 40, pst: 48 } },
      { target: { type: 'category' as const, categoryId: 'cat_fun' }, amount: -400, memo: 'b' },
    ] };
    const f = fieldsFromDraft(split, accountsById);
    expect(f.lines[0]!.tax).toEqual({ gst: 40, pst: 48 });
    expect('tax' in f.lines[1]!).toBe(false);
  });
  test('a bad tax is refused with the reason', () => {
    const d = { ...emptyDraft('acc_card', '2026-09-06'), outflow: 500, target: { type: 'category' as const, categoryId: 'cat_fun' }, tax: { gst: 400, pst: 200 } };
    expect(() => fieldsFromDraft(d, accountsById)).toThrow('GST and PST add up to more than the amount.');
    expect(() => fieldsFromDraft({ ...d, tax: { gst: -1, pst: 0 } }, accountsById)).toThrow("Tax can't be negative.");
  });
  test('a missing category leaves the row new; an impossible transfer throws', () => {
    const d = { ...emptyDraft('acc_card', '2026-09-06'), outflow: 500 };
    expect(fieldsFromDraft(d, accountsById).status).toBe('new');
    expect(fieldsFromDraft({ ...d, target: { type: 'category', categoryId: 'cat_fun' } }, accountsById).status).toBe('ok');
    expect(fieldsFromDraft({ ...d, accountId: 'acc_inv' }, accountsById).status).toBe('ok');   // off-budget needs none
    expect(() => fieldsFromDraft({ ...d, target: { type: 'transfer', accountId: 'acc_card' } }, accountsById)).toThrow(/own account/);
  });
});
