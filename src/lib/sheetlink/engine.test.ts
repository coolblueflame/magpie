import { afterEach, describe, expect, test, vi } from 'vitest';
import { scriptProblem, SheetLinkEngine, type SheetClientLike } from './engine';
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
  test('a share settles in one apply: the read-back is recorded as pushed with what was meant as wrote', async () => {
    const script = fakeScript();
    const store = fakeStore([link()]);
    // The sheet shows the payee in capitals: what it shows never equals what was meant.
    const shout = async (req: Parameters<SheetClientLike['send']>[0]) => {
      const res = await script.client.send(req);
      if (res.ok) for (const t of res.tabs) for (const r of t.rows) r.cells[4] = r.cells[4]!.toUpperCase();
      return res;
    };
    const engine = new SheetLinkEngine({ client: { send: shout }, input: store.input, write: store.write, today: () => '2026-12-12' });
    await engine.syncNow();
    expect(engine.status).toBe('idle');
    expect(script.calls).toEqual(['read', 'apply']);
    expect(store.s.links[0]!.pushed).toBeTruthy();
    expect(store.s.links[0]!.wrote).toBeTruthy();
    expect(store.s.links[0]!.pushed).not.toBe(store.s.links[0]!.wrote);
    script.calls.length = 0;
    await engine.syncNow();
    expect(script.calls).toEqual(['read']);
  });
  test('a sheet that never takes the write reports an error instead of looping quietly', async () => {
    const script = fakeScript();
    const store = fakeStore([link()]);
    // A script that answers every apply with the tab as it was: the row never appears.
    const client: SheetClientLike = { send: async (req) => (req.op === 'apply' ? script.client.send({ op: 'read', years: req.changes.map((c) => c.year) }) : script.client.send(req)) };
    const engine = new SheetLinkEngine({ client, input: store.input, write: store.write, today: () => '2026-12-12' });
    await engine.syncNow();
    expect(engine.status).toBe('error');
    expect(engine.detail).toMatch(/did not settle/);
    expect(script.calls.length).toBeLessThanOrEqual(5);
  });
  test('an edit made in the sheet between the read and the write is not written over, and is flagged', async () => {
    const script = fakeScript();
    const store = fakeStore([link()]);
    const engine = new SheetLinkEngine({ client: script.client, input: store.input, write: store.write, today: () => '2026-12-12' });
    await engine.syncNow();
    // Magpie edits the share; the partner changes the same row's Where before Magpie's write lands.
    store.s.transactions[0] = { ...shared, shared: { accountId: 'partner', percent: 50 } };
    script.hooks.beforeApply = () => { script.rows[1]![4] = 'Corner Grocer'; };
    await engine.syncNow();
    expect(script.rows[1]!.slice(3, 5)).toEqual(['35', 'Corner Grocer']);
    expect(engine.flags.map((f) => f.kind)).toEqual(['changedInSheet']);
  });
  test('a new row never lands on a padding row the partner has started typing', async () => {
    const script = fakeScript();
    script.rows.push(['', '', '$12.00', '', 'Bakery', '', '', '', '', '', '', '', '', '', '', '', '', '', '']);
    const store = fakeStore([link()]);
    const engine = new SheetLinkEngine({ client: script.client, input: store.input, write: store.write, today: () => '2026-12-12' });
    await engine.syncNow();
    expect(script.rows.find((r) => r[4] === 'Bakery')!.slice(0, 3)).toEqual(['', '', '$12.00']);
    expect(script.rows.some((r) => r[ID_COL] === 'mg_t1')).toBe(true);
  });
  test('a purchase the partner paid is linked and written in the same cycle', async () => {
    const script = fakeScript();
    const store = fakeStore([]);
    store.s.transactions = [{
      ...st, id: 'h1', accountId: 'partner', date: '2026-12-05', payeeId: 'p1', memo: '', amount: -1884, cleared: 'uncleared', status: 'ok',
      source: { kind: 'manual', batchId: 'manual' }, lines: [{ amount: -1884, memo: '', categoryId: 'c1' }], receipt: { total: 2899, percent: 35 },
    }];
    const engine = new SheetLinkEngine({ client: script.client, input: store.input, write: store.write, today: () => '2026-12-12' });
    await engine.syncNow();
    expect(engine.status).toBe('idle');
    expect(script.rows.find((r) => r[ID_COL] === 'mg_h1')?.slice(0, 6)).toEqual(['Dec 5, 2026', '$0.00', '$28.99', '35', 'Grocer', 'Groceries']);
    expect(store.s.links.find((l) => l.id === 'mg_h1')!.pushed).toBeTruthy();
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

describe('scriptProblem', () => {
  test('a busy script says so in words and asks for nothing', () => {
    expect(scriptProblem({ ok: false, error: 'busy' })).toBe('The shared sheet is busy with another write. Magpie tries again on the next sync.');
  });
});

describe('new rows and the sheet\'s default rows', () => {
  test("a new Magpie row fills the first default row instead of adding one, and nothing is flagged", async () => {
    const script = fakeScript();
    for (let i = 0; i < 3; i++) script.rows.push(['', '$0.00', '$0.00', '35', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '']);
    const store = fakeStore([link()]);
    const engine = new SheetLinkEngine({ client: script.client, input: store.input, write: store.write, today: () => '2026-12-12' });
    await engine.syncNow();
    expect(script.rows.length).toBe(4);
    expect(script.rows.filter((r) => r[ID_COL] === 'mg_t1')).toHaveLength(1);
    expect(engine.flags).toEqual([]);
  });
});
