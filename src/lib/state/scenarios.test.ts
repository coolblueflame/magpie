import { beforeEach, describe, expect, test } from 'vitest';
import { AppStore, type SyncClient } from './app.svelte';
import { undoStack } from './undo.svelte';
import type { Change } from '../domain/whatIf';
import { openDb } from '../storage/db';

let n = 0;
async function seeded(): Promise<AppStore> {
  const store = new AppStore();
  await store.init(`whatif-test-${++n}-${Date.now()}`);
  await store.loadSeed();
  return store;
}
/** A second store on the same database: what a reload sees. */
async function reopened(store: AppStore): Promise<AppStore> {
  const again = new AppStore();
  await again.init(store.dbName, { seed: false });
  return again;
}
/** Every table on disk as it is, stamps and tombstones included, except the scenarios' own key. */
async function onDisk(store: AppStore): Promise<Record<string, unknown[]>> {
  const db = openDb(store.dbName);
  const out: Record<string, unknown[]> = {};
  for (const t of (await db.open()).tables) out[t.name] = (await t.toArray()).filter((r) => !(r as { key?: string }).key?.startsWith('whatIf'));
  db.close();
  return out;
}
const purchase: Change = { id: 'c1', kind: 'once', direction: 'out', amount: 200000, month: '2027-01', categoryId: 'cat_fun' };
const slider: Change = { id: 'c2', kind: 'budget', categoryId: 'cat_groc', amount: 40000 };

describe('What If scenarios', () => {
  beforeEach(() => undoStack.clear());

  test('creating, editing, undoing and deleting a scenario leaves every real table untouched', async () => {
    const store = await seeded();
    const before = await onDisk(store);
    const mirror = JSON.stringify(store.state);
    expect(before.transactions!.length).toBeGreaterThan(0);

    const id = await store.whatIf.create('New car');
    await store.whatIf.update(id, { name: 'Used car', changes: [purchase, slider] });
    await store.whatIf.undo.undo();
    await store.whatIf.undo.redo();
    expect(store.whatIf.scenarios).toEqual([{ id, name: 'Used car', changes: [purchase, slider] }]);
    expect(await onDisk(store)).toEqual(before);

    await store.whatIf.remove(id);
    expect(store.whatIf.scenarios).toEqual([]);
    expect(await onDisk(store)).toEqual(before);
    expect(JSON.stringify(store.state)).toBe(mirror);

    // The comparison can fail: a real edit does show in it.
    await store.setAssigned('cat_groc', store.currentMonth, 1);
    expect(await onDisk(store)).not.toEqual(before);
  });

  test('scenarios survive a reload, in the order they were made', async () => {
    const store = await seeded();
    const a = await store.whatIf.create('A');
    const b = await store.whatIf.create('B');
    await store.whatIf.update(a, { changes: [purchase] });
    expect((await reopened(store)).whatIf.scenarios).toEqual([{ id: a, name: 'A', changes: [purchase] }, { id: b, name: 'B', changes: [] }]);
  });

  test('an income figure of the user\'s own is kept on the device, undone here, and leaves the real tables alone', async () => {
    const store = await seeded();
    const before = await onDisk(store);
    expect(store.whatIf.income).toBeNull();
    await store.whatIf.setIncome(350000);
    await store.whatIf.setIncome(350000);
    await store.whatIf.setIncome(0);
    expect((await reopened(store)).whatIf.income).toBe(0);
    expect(await onDisk(store)).toEqual(before);
    expect(await store.exportJson()).not.toContain('whatIfIncome');
    // The repeated figure made no step of its own.
    await store.whatIf.undo.undo();
    expect((await reopened(store)).whatIf.income).toBe(350000);
    await store.whatIf.undo.undo();
    expect(store.whatIf.income).toBeNull();
    expect((await reopened(store)).whatIf.income).toBeNull();
    expect(undoStack.entries).toHaveLength(0);

    const other = await reopened(store);
    await store.whatIf.setIncome(123);
    await other.whatIf.refresh();
    expect(other.whatIf.income).toBe(123);
  });

  test('coming back to the tab while the app is still starting does nothing, and the scenarios still load', async () => {
    const store = await seeded();
    await store.whatIf.create('A');
    const starting = new AppStore();
    await starting.whatIf.refresh();
    expect(starting.whatIf.scenarios).toEqual([]);
    await starting.init(store.dbName, { seed: false });
    expect(starting.whatIf.scenarios.map((s) => s.name)).toEqual(['A']);
  });

  test('its undo is its own: the real history is neither added to nor reached', async () => {
    const store = await seeded();
    await store.setAssigned('cat_groc', store.currentMonth, 12300);
    const id = await store.whatIf.create('A');
    await store.whatIf.update(id, { name: 'B' });
    expect(undoStack.entries).toHaveLength(1);
    while (await store.whatIf.undo.undo()) { /* until nothing is left */ }
    expect(store.whatIf.scenarios).toEqual([]);
    expect(store.assignedOf(store.currentMonth)('cat_groc')).toBe(12300);
  });

  test('undoing a delete puts the scenario back where it was, on disk too', async () => {
    const store = await seeded();
    const a = await store.whatIf.create('A');
    await store.whatIf.create('B');
    await store.whatIf.update(a, { changes: [purchase] });
    await store.whatIf.remove(a);
    expect(store.whatIf.scenarios.map((s) => s.name)).toEqual(['B']);
    await store.whatIf.undo.undo();
    expect(store.whatIf.scenarios.map((s) => s.name)).toEqual(['A', 'B']);
    expect((await reopened(store)).whatIf.scenarios).toEqual([{ id: a, name: 'A', changes: [purchase] }, expect.objectContaining({ name: 'B' })]);
  });

  test('a preview shows at once and is not written; an update that changes nothing makes no undo step', async () => {
    const store = await seeded();
    const id = await store.whatIf.create('A');
    await store.whatIf.update(id, { changes: [slider] });
    store.whatIf.preview(id, [{ ...slider, amount: 5 }]);
    expect(store.whatIf.scenarios[0]!.changes).toEqual([{ ...slider, amount: 5 }]);
    expect((await reopened(store)).whatIf.scenarios[0]!.changes).toEqual([slider]);
    // A drag is many previews and one update; undo goes back to before the drag.
    await store.whatIf.update(id, { changes: [{ ...slider, amount: 7 }] });
    await store.whatIf.undo.undo();
    expect(store.whatIf.scenarios[0]!.changes).toEqual([slider]);
    const steps = store.whatIf.undo.entries.length;
    await store.whatIf.update(id, { changes: [slider] });
    expect(store.whatIf.undo.entries).toHaveLength(steps);
  });

  test("a scenario made in another tab is kept when this one saves", async () => {
    const store = await seeded();
    const other = await reopened(store);
    await other.whatIf.create('Theirs');
    await store.whatIf.create('Mine');
    expect((await reopened(store)).whatIf.scenarios.map((s) => s.name)).toEqual(['Theirs', 'Mine']);
  });

  test("another tab's edit to the same scenario is kept, shown after a refresh, and a deleted one stays deleted", async () => {
    const store = await seeded();
    const id = await store.whatIf.create('A');
    const other = await reopened(store);
    await store.whatIf.update(id, { changes: [purchase] });
    await other.whatIf.update(id, { name: 'Renamed' });
    expect((await reopened(store)).whatIf.scenarios).toEqual([{ id, name: 'Renamed', changes: [purchase] }]);
    expect(other.whatIf.scenarios).toEqual([{ id, name: 'Renamed', changes: [purchase] }]);
    await store.whatIf.refresh();
    expect(store.whatIf.scenarios[0]!.name).toBe('Renamed');
    // Undo puts back the name alone.
    await other.whatIf.undo.undo();
    expect((await reopened(store)).whatIf.scenarios).toEqual([{ id, name: 'A', changes: [purchase] }]);

    await store.whatIf.remove(id);
    await other.whatIf.update(id, { name: 'Back?' });
    expect((await reopened(store)).whatIf.scenarios).toEqual([]);
    expect(other.whatIf.scenarios).toEqual([]);
  });

  test('edits made without waiting for each other all land', async () => {
    const store = await seeded();
    const id = await store.whatIf.create('A');
    await Promise.all([store.whatIf.update(id, { changes: [purchase] }), store.whatIf.update(id, { name: 'B' }), store.whatIf.update(id, { changes: [purchase, slider] })]);
    expect(store.whatIf.scenarios).toEqual([{ id, name: 'B', changes: [purchase, slider] }]);
    expect((await reopened(store)).whatIf.scenarios).toEqual([{ id, name: 'B', changes: [purchase, slider] }]);
  });

  test('never in the backup, never synced, and saving one asks for no sync', async () => {
    const store = await seeded();
    const puts: string[] = [];
    let cycles = 0;
    store.syncDebounceMs = 5;
    store.clientFactory = () => ({
      checkAuth: async () => ({ ok: true }), listFiles: async () => { cycles++; return []; }, getFile: async () => null,
      putFile: async (_p: string, json: unknown) => { puts.push(JSON.stringify(json)); return `s${puts.length}`; },
      listTree: async () => [], putBytes: async () => 's', getBytes: async () => null, deleteFile: async () => {},
    }) as unknown as SyncClient;
    await store.whatIf.create('Secret plan');
    await store.connectSync({ owner: 'o', repo: 'r', token: 't' });
    const settled = cycles;
    expect(settled).toBeGreaterThan(0);
    await store.whatIf.create('Another plan');
    await new Promise((r) => setTimeout(r, 60));
    expect(cycles).toBe(settled);
    expect(puts.join()).toContain('cat_groc');
    expect(puts.join() + (await store.exportJson())).not.toMatch(/Secret plan|Another plan|whatIf/);
    await store.disconnectSync();
  });

  test('delete all data removes them, and their undo history', async () => {
    const store = await seeded();
    await store.whatIf.create('A');
    await store.deleteAllData();
    expect(store.whatIf.scenarios).toEqual([]);
    expect(store.whatIf.undo.entries).toEqual([]);
    expect((await reopened(store)).whatIf.scenarios).toEqual([]);
  });
});
