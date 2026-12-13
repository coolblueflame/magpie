import { afterEach, describe, expect, test, vi } from 'vitest';
import { SheetLinkEngine, type SheetClientLike } from './engine';
import { SCRIPT_VERSION, type CellValue, type ScriptResponse, type SheetOp, type TabState } from './protocol';
import type { PlanEdit } from '../domain/importPlan';
import type { SheetLinkInput } from '../domain/sheetLink';
import type { Account, Payee, Row, SheetRowLink, Transaction } from '../domain/types';
import { CARRY_OVER, ID_COL, LINK_HEADER } from '../domain/sheetLinkFixture';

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

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** What the sheet would display for a written value in a column of the expense layout. */
function display(col: number, v: CellValue): string {
  if (typeof v === 'object') { const [y, m, d] = v.date.split('-').map(Number); return `${MONTHS[m! - 1]} ${d}, ${y}`; }
  if (typeof v === 'number' && (col === 1 || col === 2)) return `${v < 0 ? '-' : ''}$${Math.abs(v).toFixed(2)}`;
  return String(v);
}

/** An in-memory script holding one 2026 tab, applying ops as scripts/sheet-link.js does. */
function fakeScript(opts: { version?: number; secret?: string } = {}) {
  const rows: string[][] = [CARRY_OVER.slice()];
  const calls: string[] = [];
  let n = 0;
  const state = (year: string): TabState => (year !== '2026'
    ? { year, exists: false, header: [], idCol: -1, rows: [] }
    : { year, exists: true, header: LINK_HEADER, idCol: ID_COL, rows: rows.map((c, i) => ({ row: i + 2, id: c[ID_COL] ?? '', cells: c.slice() })).filter((r) => r.cells[0] || r.id) });
  const apply = (op: SheetOp) => {
    if (op.op === 'stampIds') for (const r of rows.slice(1)) { if (r[0] && !r[ID_COL]) r[ID_COL] = `sh_${++n}`; }
    else if (op.op === 'upsert') {
      let r = rows.slice(1).find((x) => x[ID_COL] === op.id) ?? rows.slice(1).find((x) => !x[0] && !x[ID_COL]);
      if (!r) { r = Array<string>(LINK_HEADER.length).fill(''); rows.push(r); }
      for (const [col, v] of op.cells) r[col] = display(col, v);
      r[ID_COL] = op.id;
    } else if (op.op === 'delete') {
      const r = rows.slice(1).find((x) => x[ID_COL] === op.id);
      if (r) { for (const c of op.clearCols) r[c] = ''; r[ID_COL] = ''; }
    }
  };
  const client: SheetClientLike = {
    async send(req): Promise<ScriptResponse> {
      calls.push(req.op);
      if ((opts.secret ?? 's') !== 's') return { ok: false, error: 'wrong secret' };
      const version = opts.version ?? SCRIPT_VERSION;
      if (req.op === 'read') return { ok: true, version, tabs: req.years.map(state) };
      for (const c of req.changes) for (const op of c.ops) apply(op);
      return { ok: true, version, tabs: req.changes.map((c) => state(c.year)) };
    },
  };
  return { client, rows, calls };
}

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
