import { afterEach, describe, expect, test, vi } from 'vitest';
import { SheetLinkEngine, type SheetClientLike } from './engine';
import { SCRIPT_VERSION } from './protocol';
import { fakeScript } from './fakeScript';
import type { PlanEdit } from '../domain/importPlan';
import type { SheetLinkInput } from '../domain/sheetLink';
import type { Account, Payee, Row, SheetRowLink, Transaction } from '../domain/types';
import { ID_COL } from '../domain/sheetLinkFixture';

const st = { updatedAt: 1, editedAt: 1, deleted: false };
const accounts: Account[] = [
  { ...st, id: 'card', name: 'Card', kind: 'credit', onBudget: true, closed: false, sortOrder: 0, note: '' },
  { ...st, id: 'partner', name: 'Partner', kind: 'person', onBudget: true, closed: false, sortOrder: 1, note: '' },
];
const payees: Payee[] = [{ ...st, id: 'p1', name: 'Grocer', aliases: [], note: '' }];
const shared: Transaction = {
  ...st, id: 't1', accountId: 'card', date: '2026-12-03', payeeId: 'p1', memo: '', amount: -2899, cleared: 'cleared', status: 'ok',
  source: { kind: 'ofx', batchId: 'b' }, shared: { accountId: 'partner', percent: 35 },
  lines: [{ amount: -1884, memo: '', categoryId: 'c1' }, { transferAccountId: 'partner', amount: -1015, memo: '' }],
};

/** A store stand-in: input() reads its arrays, write() applies plan edits to them. */
function fakeStore(links: SheetRowLink[]) {
  const s = { transactions: [shared], claims: [] as never[], links, payees: [...payees], writes: 0 };
  const input = (): Omit<SheetLinkInput, 'tabs'> => ({
    mineFirst: true, personAccountId: 'partner', cutoverMonth: '2026-09',
    transactions: s.transactions, claims: s.claims, links: s.links, payees: s.payees, accountsById: new Map(accounts.map((a) => [a.id, a])),
    payeeName: (id) => s.payees.find((p) => p.id === id)?.name ?? '', categoryName: (id) => (id === 'c1' ? 'Groceries' : ''),
    now: 1000, ids: () => `x${Math.random()}`,
  });
  const write = async (edits: PlanEdit[]) => {
    s.writes++;
    for (const e of edits) {
      const table = (e.table === 'sheetRows' ? s.links : e.table === 'transactions' ? s.transactions : e.table === 'payees' ? s.payees : s.claims) as Row[];
      if ('create' in e) table.push({ ...st, id: e.id, ...e.create } as Row);
      else Object.assign(table.find((r) => r.id === e.id)!, e.patch);
    }
  };
  return { s, input, write };
}

const link = (): SheetRowLink => ({ ...st, id: 'mg_t1', year: '2026', owner: 'magpie', transactionId: 't1' });

afterEach(() => { vi.useRealTimers(); });

describe('SheetLinkEngine', () => {
  test('a cycle writes a new share and records pushed', async () => {
    const script = fakeScript();
    const store = fakeStore([link()]);
    const engine = new SheetLinkEngine({ client: script.client, input: store.input, write: store.write, today: () => '2026-12-12' });
    await engine.syncNow();
    expect(engine.status).toBe('idle');
    expect(script.rows[1]!.slice(0, 6)).toEqual(['Dec 3, 2026', '$28.99', '$0.00', '35', 'Grocer', 'Groceries']);
    expect(script.rows[1]![ID_COL]).toBe('mg_t1');
    expect(store.s.links[0]!.pushed).toBeTruthy();
    expect(script.calls).toEqual(['read', 'apply']);
  });
  test('a second cycle is a no-op', async () => {
    const script = fakeScript();
    const store = fakeStore([link()]);
    const engine = new SheetLinkEngine({ client: script.client, input: store.input, write: store.write, today: () => '2026-12-12' });
    await engine.syncNow();
    const writes = store.s.writes;
    script.calls.length = 0;
    await engine.syncNow();
    expect(script.calls).toEqual(['read']);
    expect(store.s.writes).toBe(writes);
  });
  test('old script version writes nothing and reports error', async () => {
    const script = fakeScript({ version: SCRIPT_VERSION - 1 });
    const store = fakeStore([link()]);
    const engine = new SheetLinkEngine({ client: script.client, input: store.input, write: store.write, today: () => '2026-12-12' });
    await engine.syncNow();
    expect(engine.status).toBe('error');
    expect(engine.detail).toMatch(/out of date/);
    expect(script.calls).toEqual(['read']);
    expect(store.s.writes).toBe(0);
  });
  test('wrong secret reports error', async () => {
    const script = fakeScript({ secret: 'nope' });
    const store = fakeStore([link()]);
    const engine = new SheetLinkEngine({ client: script.client, input: store.input, write: store.write, today: () => '2026-12-12' });
    await engine.syncNow();
    expect(engine.status).toBe('error');
    expect(engine.detail).toMatch(/secret/);
  });
  test('network failure reports offline and leaves data untouched', async () => {
    const store = fakeStore([link()]);
    const engine = new SheetLinkEngine({ client: { send: () => Promise.reject(new TypeError('Failed to fetch')) }, input: store.input, write: store.write, today: () => '2026-12-12' });
    await engine.syncNow();
    expect(engine.status).toBe('offline');
    expect(store.s.writes).toBe(0);
    expect(store.s.links[0]!.pushed).toBeUndefined();
  });
  test('dispose mid-cycle writes nothing further', async () => {
    const script = fakeScript();
    const store = fakeStore([link()]);
    let engine!: SheetLinkEngine;
    const client: SheetClientLike = { send: async (req) => { const r = await script.client.send(req); engine.dispose(); return r; } };
    engine = new SheetLinkEngine({ client, input: store.input, write: store.write, today: () => '2026-12-12' });
    await engine.syncNow();
    expect(script.calls).toEqual(['read']);
    expect(store.s.writes).toBe(0);
  });
  test('requestSync debounces', async () => {
    vi.useFakeTimers();
    const script = fakeScript();
    const store = fakeStore([link()]);
    const engine = new SheetLinkEngine({ client: script.client, input: store.input, write: store.write, today: () => '2026-12-12', debounceMs: 1000 });
    engine.requestSync();
    engine.requestSync();
    await vi.advanceTimersByTimeAsync(999);
    expect(script.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await vi.runAllTimersAsync();
    expect(script.calls.filter((c) => c === 'read')).toHaveLength(1);
  });
  test('flags from the last cycle are reported', async () => {
    const script = fakeScript();
    const store = fakeStore([{ ...link(), pushed: 'gone' }]);
    const seen: string[] = [];
    const engine = new SheetLinkEngine({ client: script.client, input: store.input, write: store.write, today: () => '2026-12-12' });
    engine.onStatus = (_s, _d, flags) => { seen.push(...flags.map((f) => f.kind)); };
    await engine.syncNow();
    expect(engine.flags.map((f) => f.kind)).toEqual(['vanished']);
    expect(seen).toContain('vanished');
  });
});
