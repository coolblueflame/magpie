import { beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { AppStore } from './app.svelte';
import { undoStack } from './undo.svelte';
import { seedData } from '../domain/seed';
import { computeBudget } from '../domain/budget';
import { accountBalances } from '../domain/ledger';
import { RTA, type Category, type Transaction } from '../domain/types';
import { draftFromTransaction, emptyDraft, type TxDraft } from '../domain/transactions';
import { autoPayeeId } from '../domain/payees';
import type { RemoteFile, RemoteFileEntry } from '../sync/githubClient';
import type { SyncClient } from './app.svelte';
import { FakePhotoFiles } from '../sync/fixtures';

/** The engine test's fake, plus checkAuth. */
class FakeClient implements SyncClient {
  files = new Map<string, { json: unknown; sha: string }>();
  puts: string[] = [];
  private n = 0;
  async checkAuth() { return { ok: true }; }
  async listFiles(): Promise<RemoteFileEntry[]> { return [...[...this.files].map(([path, f]) => ({ path, sha: f.sha })), ...this.photos.dirEntries()]; }
  async getFile(path: string): Promise<RemoteFile | null> { const f = this.files.get(path); return f ? { json: JSON.parse(JSON.stringify(f.json)), sha: f.sha } : null; }
  async putFile(path: string, json: unknown): Promise<string> { const sha = `s${++this.n}`; this.files.set(path, { json: JSON.parse(JSON.stringify(json)), sha }); this.puts.push(path); return sha; }
  photos = new FakePhotoFiles();
  listTree(sha: string) { return this.photos.listTree(sha); }
  putBytes(path: string, data: Uint8Array) { return this.photos.putBytes(path, data); }
  getBytes(path: string) { return this.photos.getBytes(path); }
  deleteFile(path: string, sha: string) { return this.photos.deleteFile(path, sha); }
}
const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms));
import { buildYnabImport, readYnabPlan, readYnabRegister } from '../domain/ynab';
import { PLAN_CSV, REGISTER_CSV } from '../domain/ynabFixture';

function fixtureBuild() {
  return buildYnabImport(readYnabRegister(REGISTER_CSV), readYnabPlan(PLAN_CSV), {
    accounts: {
      Chequing: { kind: 'chequing', onBudget: true }, Card: { kind: 'credit', onBudget: true },
      Partner: { kind: 'other', onBudget: false, person: true }, Brokerage: { kind: 'investment', onBudget: false },
    },
    now: Date.now(),
  });
}

let n = 0;
async function fresh(): Promise<AppStore> {
  const store = new AppStore();
  await store.init(`app-test-${++n}-${Date.now()}`);
  return store;
}

describe('AppStore', () => {
  beforeEach(() => undoStack.clear());

  test('init on an empty database is ready with nothing', async () => {
    const s = await fresh();
    expect(s.ready).toBe(true);
    expect(s.state.accounts).toEqual([]);
  });

  test('finished receipt photos are remembered on this device', async () => {
    const s = await fresh();
    expect(await s.receiptPhotosDone()).toEqual(new Set());
    await s.markReceiptPhotoDone('IMG_1.HEIC|10|1');
    await s.markReceiptPhotoDone('IMG_2.HEIC|20|2');
    const reloaded = new AppStore();
    await reloaded.init(s.dbName);
    expect(await reloaded.receiptPhotosDone()).toEqual(new Set(['IMG_1.HEIC|10|1', 'IMG_2.HEIC|20|2']));
    await reloaded.unmarkReceiptPhotoDone('IMG_1.HEIC|10|1');
    expect(await reloaded.receiptPhotosDone()).toEqual(new Set(['IMG_2.HEIC|20|2']));
  });

  test('a receipt saved to a payee remembers its header lines there, in the same undo entry', async () => {
    const s = await fresh();
    await s.loadSeed();
    undoStack.clear();
    const payeeOf = (t: Transaction) => s.state.payees.find((p) => p.id === t.payeeId)!;
    const first = await s.addTransaction({ ...emptyDraft('acc_chq', '2026-12-01'), outflow: 500 }, 'Corner Grocer', undefined, ['115 marquis', 'corner grocer']);
    expect(payeeOf(first).receiptLines).toEqual(['115 marquis', 'corner grocer']);
    const second = await s.addTransaction({ ...emptyDraft('acc_chq', '2026-12-02'), outflow: 700 }, 'corner grocer', undefined, ['corner grocer', '306 555 0199']);
    expect(payeeOf(second).id).toBe(payeeOf(first).id);
    expect(payeeOf(second).receiptLines).toEqual(['115 marquis', 'corner grocer', '306 555 0199']);
    expect(undoStack.entries).toHaveLength(2);
    await undoStack.undo();
    expect(payeeOf(first).receiptLines).toEqual(['115 marquis', 'corner grocer']);
    // Saving without a photo leaves them alone.
    await s.addTransaction({ ...emptyDraft('acc_chq', '2026-12-03'), outflow: 900 }, 'Corner Grocer');
    expect(payeeOf(first).receiptLines).toEqual(['115 marquis', 'corner grocer']);
  });

  test('a receipt merged into a row, or marked already entered, teaches the payee the row ends up with', async () => {
    const s = await fresh();
    await s.loadSeed();
    const tx = await s.addTransaction({ ...emptyDraft('acc_chq', '2026-12-01'), outflow: 500 }, 'Paper Shop');
    await s.mergeReceipt(tx.id, { ...emptyDraft('acc_chq', '2026-12-01'), outflow: 500 }, '', null, { receiptLines: ['paper shop'] });
    const payee = () => s.state.payees.find((p) => p.id === s.state.transactions.find((t) => t.id === tx.id)!.payeeId)!;
    expect(payee().receiptLines).toEqual(['paper shop']);
    await s.rememberReceipt(tx.id, ['12 example']);
    expect(payee().receiptLines).toEqual(['paper shop', '12 example']);
    // Lines it already has change nothing, so leave no undo entry behind.
    const entries = undoStack.entries.length;
    await s.rememberReceipt(tx.id, ['12 example']);
    expect(undoStack.entries).toHaveLength(entries);
  });

  test('merging payees keeps the receipt lines of all of them', async () => {
    const s = await fresh();
    await s.loadSeed();
    const a = await s.addTransaction({ ...emptyDraft('acc_chq', '2026-12-01'), outflow: 500 }, 'Shop A', undefined, ['line one']);
    const b = await s.addTransaction({ ...emptyDraft('acc_chq', '2026-12-01'), outflow: 600 }, 'Shop B', undefined, ['line two']);
    await s.mergePayees([a.payeeId!, b.payeeId!], a.payeeId!);
    expect(s.state.payees.find((p) => p.id === a.payeeId)!.receiptLines).toEqual(['line one', 'line two']);
  });

  test('loadSeed populates the mirror', async () => {
    const s = await fresh();
    await s.loadSeed();
    const seed = seedData(s.currentMonth);
    expect(s.state.categories.map((c) => c.id).sort()).toEqual(seed.categories.map((c) => c.id).sort());
    expect(s.state.transactions).toHaveLength(seed.transactions.length);
  });

  test('setAssigned persists, patches the mirror, and undoes', async () => {
    const s = await fresh();
    await s.loadSeed();
    const m = s.currentMonth;
    await s.setAssigned('cat_groc', m, 70000);
    const find = () => s.state.assignments.find((a) => a.categoryId === 'cat_groc' && a.month === m);
    expect(find()!.amount).toBe(70000);
    const reloaded = new AppStore();
    await reloaded.init(s.dbName);
    expect(reloaded.state.assignments.find((a) => a.categoryId === 'cat_groc' && a.month === m)!.amount).toBe(70000);
    expect(await undoStack.undo()).toBe('assign Groceries');
    expect(find()!.amount).toBe(60000);
    expect(await undoStack.redo()).toBe('assign Groceries');
    expect(find()!.amount).toBe(70000);
  });

  test('importYnab fills an empty store and sets the cutover month; a second import is refused', async () => {
    const s = await fresh();
    await s.importYnab(fixtureBuild());
    expect(s.state.categories).toHaveLength(4);
    expect(s.state.transactions).toHaveLength(12);
    expect(s.state.settings.cutoverMonth).toBe('2026-09');
    await expect(s.importYnab(fixtureBuild())).rejects.toThrow(/not empty/);
  });

  test('exportJson and importJson round-trip everything, tombstones included', async () => {
    const s = await fresh();
    await s.importYnab(fixtureBuild());
    await s.setAssigned('x', '2026-10', 1);            // an extra assignment row
    await undoStack.undo();                             // now a tombstone on disk
    const text = await s.exportJson();
    const t = await fresh();
    await t.importJson(text);
    const strip = (j: string) => { const o = JSON.parse(j); delete o.exportedAt; return o; };
    expect(strip(await t.exportJson())).toEqual(strip(text));
    expect(t.state.settings.cutoverMonth).toBe('2026-09');
    expect(JSON.parse(text).assignments.some((a: { deleted: boolean }) => a.deleted)).toBe(true);
    await expect(t.importJson(text)).rejects.toThrow(/not empty/);
    await expect((await fresh()).importJson('{"schema":2}')).rejects.toThrow(/schema/);
  });

  test('deleteAllData leaves an empty, ready store', async () => {
    const s = await fresh();
    await s.loadSeed();
    await s.deleteAllData();
    expect(s.ready).toBe(true);
    expect(s.state.transactions).toEqual([]);
    const again = new AppStore();
    await again.init(s.dbName);
    expect(again.state.transactions).toEqual([]);
  });

  test('patchRow undoes exactly the keys it touched and redoes them', async () => {
    const s = await fresh();
    await s.loadSeed();
    await s.patchRow<Category>('categories', 'cat_fun', { goal: 99 }, 'goal Fun');
    await s.patchRow<Category>('categories', 'cat_fun', { name: 'Play' }, 'rename Fun');
    expect(s.state.categories.find((c) => c.id === 'cat_fun')).toMatchObject({ goal: 99, name: 'Play' });
    expect(await undoStack.undo()).toBe('rename Fun');
    expect(s.state.categories.find((c) => c.id === 'cat_fun')).toMatchObject({ goal: 99, name: 'Fun' });
    await undoStack.undo();
    expect(s.state.categories.find((c) => c.id === 'cat_fun')!.goal).toBe(15000);
    await undoStack.redo();
    expect(s.state.categories.find((c) => c.id === 'cat_fun')!.goal).toBe(99);
    const reloaded = new AppStore();
    await reloaded.init(s.dbName);
    expect(reloaded.state.categories.find((c) => c.id === 'cat_fun')).toMatchObject({ goal: 99, name: 'Fun' });
  });

  test('createRow undo tombstones and redo restores', async () => {
    const s = await fresh();
    await s.loadSeed();
    const row = await s.addCategory('grp_every', 'Coffee');
    expect(row.sortOrder).toBe(2);
    expect(s.state.categories.some((c) => c.id === row.id)).toBe(true);
    await undoStack.undo();
    expect(s.state.categories.some((c) => c.id === row.id)).toBe(false);
    const reloaded = new AppStore();
    await reloaded.init(s.dbName);
    expect(reloaded.state.categories.some((c) => c.id === row.id)).toBe(false);
    await undoStack.redo();
    expect(s.state.categories.some((c) => c.id === row.id)).toBe(true);
  });

  test('fillAllGoals fills every short category as one undo entry', async () => {
    const s = await fresh();
    await s.loadSeed();
    const m = s.currentMonth;
    const before = computeBudget({ ...s.state, currentMonth: m }, m);
    const total = await s.fillAllGoals(m);
    expect(total).toBe(15000 + 20000 + 50000);
    const after = computeBudget({ ...s.state, currentMonth: m }, m);
    expect(after.rta).toBe(before.rta - total);
    expect(after.rows.get('cat_fun')!.assigned).toBe(15000);
    expect(await undoStack.undo()).toBe('fill all goals');
    expect(computeBudget({ ...s.state, currentMonth: m }, m).rta).toBe(before.rta);
    expect(s.state.assignments.some((a) => a.categoryId === 'cat_fun' && a.month === m)).toBe(false);
  });

  test('moveMoney conserves RTA plus available', async () => {
    const s = await fresh();
    await s.loadSeed();
    const m = s.currentMonth;
    const sum = () => { const b = computeBudget({ ...s.state, currentMonth: m }, m); return b.rta + [...b.rows.values()].reduce((t, r) => t + r.available, 0); };
    const before = sum();
    await s.moveMoney('cat_groc', 'cat_fun', m, 10000);
    expect(computeBudget({ ...s.state, currentMonth: m }, m).rows.get('cat_fun')!.available).toBe(20000);
    expect(sum()).toBe(before);
    await s.moveMoney(RTA, 'cat_rent', m, 5000);
    expect(computeBudget({ ...s.state, currentMonth: m }, m).rta).toBe(400000 - 5000);
    expect(sum()).toBe(before);
    expect(await undoStack.undo()).toBe('move $50.00');
  });

  test('addTransaction with a new payee creates both; undo removes both', async () => {
    const s = await fresh();
    await s.loadSeed();
    const draft = { ...emptyDraft('acc_card', '2026-09-06'), outflow: 1200, target: { type: 'category' as const, categoryId: 'cat_groc' } };
    const tx = await s.addTransaction(draft, 'Corner Shop');
    const payee = s.state.payees.find((p) => p.name === 'Corner Shop')!;
    expect(tx).toMatchObject({ amount: -1200, status: 'ok', payeeId: payee.id, source: { kind: 'manual' } });
    expect(await undoStack.undo()).toBe('add transaction');
    expect(s.state.transactions.some((t) => t.id === tx.id)).toBe(false);
    expect(s.state.payees.some((p) => p.id === payee.id)).toBe(false);
    await undoStack.redo();
    expect(s.state.transactions.some((t) => t.id === tx.id)).toBe(true);
    expect(s.state.payees.some((p) => p.id === payee.id)).toBe(true);
    // An existing payee is reused by name or alias, case-insensitively.
    const again = await s.addTransaction(draft, ' grocer ');
    expect(again.payeeId).toBe('pay_grocer');
  });

  test('updateTransaction to a split, deleteTransaction, and the far-side cleared toggle', async () => {
    const s = await fresh();
    await s.loadSeed();
    const d = draftFromTransaction(s.state.transactions.find((t) => t.id === 'seed_t13')!);
    await s.updateTransaction('seed_t13', { ...d, split: true, lines: [
      { target: { type: 'category', categoryId: 'cat_groc' }, amount: -10000, memo: '' },
      { target: { type: 'category', categoryId: 'cat_fun' }, amount: -2345, memo: '' },
    ] });
    expect(s.state.transactions.find((t) => t.id === 'seed_t13')!.lines).toHaveLength(2);
    await undoStack.undo();
    expect(s.state.transactions.find((t) => t.id === 'seed_t13')!.lines).toHaveLength(1);

    await s.deleteTransaction('seed_t13');
    expect(s.state.transactions.some((t) => t.id === 'seed_t13')).toBe(false);
    await undoStack.undo();
    expect(s.state.transactions.some((t) => t.id === 'seed_t13')).toBe(true);

    await s.setCleared('seed_t10', 'acc_card', 'uncleared');
    expect(s.state.transactions.find((t) => t.id === 'seed_t10')!.lines[0]!.farCleared).toBe('uncleared');
    expect(s.state.transactions.find((t) => t.id === 'seed_t10')!.cleared).toBe('cleared');
    await s.setCleared('seed_t10', 'acc_chq', 'uncleared');
    expect(s.state.transactions.find((t) => t.id === 'seed_t10')!.cleared).toBe('uncleared');
  });

  test('confirmTransaction needs a category; confirmAll is one entry', async () => {
    const s = await fresh();
    await s.loadSeed();
    await expect(s.confirmTransaction('seed_t14')).rejects.toThrow(/category/);
    await s.confirmTransaction('seed_t14', { type: 'category', categoryId: 'cat_fun' });
    expect(s.state.transactions.find((t) => t.id === 'seed_t14')).toMatchObject({ status: 'ok', lines: [{ categoryId: 'cat_fun', amount: -4200, memo: '' }] });
    await s.confirmAll([{ id: 'seed_t15', target: { type: 'category', categoryId: 'cat_groc' } }]);
    expect(s.state.transactions.filter((t) => t.status === 'new')).toHaveLength(0);
    expect(await undoStack.undo()).toBe('confirm 1 transactions');
    expect(s.state.transactions.find((t) => t.id === 'seed_t15')!.status).toBe('new');
  });

  test('editPayeeAndMemo merges the row\'s old payee into the one typed, so its statement name lands there next time', async () => {
    const s = await fresh();
    await s.loadSeed();
    const tx = (id: string) => s.state.transactions.find((t) => t.id === id)!;
    const payee = (id: string | undefined) => s.state.payees.find((p) => p.id === id);
    const grocerRows = ['seed_t3', 'seed_t9', 'seed_t13', 'seed_t15'];

    // Into an existing payee: the old one's rows follow and its name becomes an alias.
    expect(await s.editPayeeAndMemo('seed_t14', { payeeName: 'grocer', memo: 'birthday cake' })).toEqual({ moved: 1 });
    expect(tx('seed_t14')).toMatchObject({ payeeId: 'pay_grocer', memo: 'birthday cake', status: 'new', amount: -4200 });
    expect(payee('pay_mystery')).toBeUndefined();
    expect(payee('pay_grocer')!.aliases).toContain('mystery');
    expect(s.categoryForPayee('MYSTERY')).toBe('cat_groc');
    expect(await undoStack.undo()).toBe('edit payee and memo');
    expect(tx('seed_t14')).toMatchObject({ payeeId: 'pay_mystery', memo: '' });
    expect(payee('pay_grocer')!.aliases).not.toContain('mystery');

    // Into a new payee: every row of the old one moves to it.
    expect(await s.editPayeeAndMemo('seed_t15', { payeeName: '  Corner Shop ' })).toEqual({ moved: 4 });
    const corner = payee(tx('seed_t15').payeeId)!;
    expect(corner.name).toBe('Corner Shop');
    expect(corner.aliases).toContain('grocer');
    for (const id of grocerRows) expect(tx(id).payeeId).toBe(corner.id);
    expect(payee('pay_grocer')).toBeUndefined();
    expect(tx('seed_t14').payeeId).toBe('pay_mystery');

    // The same payee typed again, a memo alone, and a blank payee move nothing else.
    expect(await s.editPayeeAndMemo('seed_t15', { payeeName: 'corner shop', memo: ' kept ' })).toEqual({ moved: 0 });
    expect(tx('seed_t15')).toMatchObject({ payeeId: corner.id, memo: 'kept' });
    expect(await s.editPayeeAndMemo('seed_t15', { payeeName: '' })).toEqual({ moved: 0 });
    expect(tx('seed_t15').payeeId).toBeUndefined();
    expect(tx('seed_t13').payeeId).toBe(corner.id);
    expect(payee(corner.id)).toBeDefined();
  });

  test('deleteTransactions deletes every listed row in one undo entry', async () => {
    const s = await fresh();
    await s.loadSeed();
    await s.deleteTransactions(['seed_t14', 'seed_t15']);
    expect(s.state.transactions.some((t) => t.id === 'seed_t14' || t.id === 'seed_t15')).toBe(false);
    expect(s.state.transactions.some((t) => t.id === 'seed_t13')).toBe(true);
    expect(await undoStack.undo()).toBe('delete 2 transactions');
    expect(s.state.transactions.filter((t) => t.id === 'seed_t14' || t.id === 'seed_t15')).toHaveLength(2);
  });

  test('setClearedAll sets this account\'s side of every listed row, a transfer\'s far side included, in one undo entry', async () => {
    const s = await fresh();
    await s.loadSeed();
    const tx = (id: string) => s.state.transactions.find((t) => t.id === id)!;
    await s.setClearedAll(['seed_t10', 'seed_t14'], 'acc_card', 'uncleared');
    expect(tx('seed_t14').cleared).toBe('uncleared');
    expect(tx('seed_t10').lines[0]!.farCleared).toBe('uncleared');
    expect(tx('seed_t10').cleared).toBe('cleared');
    expect(tx('seed_t13').cleared).toBe('cleared');
    expect(await undoStack.undo()).toBe('unclear 2 transactions');
    expect(tx('seed_t14').cleared).toBe('cleared');
    expect(tx('seed_t10').lines[0]!.farCleared).toBe('cleared');
  });

  test('setClearedAll with no account sets each row\'s own side, for a list spanning accounts', async () => {
    const s = await fresh();
    await s.loadSeed();
    const tx = (id: string) => s.state.transactions.find((t) => t.id === id)!;
    await s.setClearedAll(['seed_t10', 'seed_t14'], undefined, 'uncleared');
    expect(tx('seed_t10').cleared).toBe('uncleared');
    expect(tx('seed_t10').lines[0]!.farCleared).not.toBe('uncleared');
    expect(tx('seed_t14').cleared).toBe('uncleared');
    expect(tx('seed_t13').cleared).toBe('cleared');
  });

  test('a claim-based split keeps its lines on other edits and re-derives from the stored total when the share changes', async () => {
    const s = await fresh();
    await s.loadSeed();
    const person = await s.addAccount('Roomie', 'person', true);
    await s.commitEdits([{ table: 'claims', id: 'k1', create: { date: '2026-09-03', total: 20000, paid: 12345, percent: 50, description: 'Grocer', status: 'open' } }], 'claim');
    await s.applyClaim('k1', 'seed_t13', person.id);
    const tx = () => s.state.transactions.find((t) => t.id === 'seed_t13')!;
    expect(tx().shared).toEqual({ accountId: person.id, percent: 50, total: 20000 });
    expect(tx().lines).toEqual([{ amount: -10000, memo: '', categoryId: 'cat_groc' }, { transferAccountId: person.id, amount: -2345, memo: '' }]);
    await s.updateTransaction('seed_t13', { ...draftFromTransaction(tx()), memo: 'edited' });
    expect(tx().memo).toBe('edited');
    expect(tx().lines[0]!.amount).toBe(-10000);
    await s.updateTransaction('seed_t13', draftFromTransaction(tx()), undefined, { accountId: person.id, percent: 25 });
    expect(tx().lines).toEqual([{ amount: -15000, memo: '', categoryId: 'cat_groc' }, { transferAccountId: person.id, amount: 2655, memo: '' }]);
    expect(tx().shared).toEqual({ accountId: person.id, percent: 25, total: 20000 });
    await expect(s.applyClaim('k1', 'seed_t13', person.id)).rejects.toThrow(/no longer open/);
  });

  test('assignments before the cutover are refused without touching the undo stack', async () => {
    const s = await fresh();
    await s.importYnab(fixtureBuild());
    const depth = undoStack.entries.length;
    await expect(s.setAssigned(s.state.categories[0]!.id, '2026-08', 100)).rejects.toThrow(/before the cutover/);
    expect(undoStack.entries.length).toBe(depth);
    expect(s.state.assignments.some((a) => a.month === '2026-08' && a.amount === 100)).toBe(false);
  });

  test('earmarks start from a split, move between goals, follow a tagged contribution, and stop, each one undo entry', async () => {
    const s = await fresh();
    await s.loadSeed();
    const opening = accountBalances(s.accountsSnap, s.transactionsSnap).get('acc_inv')!.working;
    await expect(s.startEarmarks('acc_chq', '2030-01-01', [])).rejects.toThrow('tracking');
    await expect(s.startEarmarks('acc_inv', '2030-01-01', [{ categoryId: 'cat_save', amount: 0 }])).rejects.toThrow('more than zero');

    await s.startEarmarks('acc_inv', '2030-01-01', [{ categoryId: 'cat_save', amount: 10000 }]);
    expect(s.earmarks('acc_inv')).toEqual({ unassigned: opening - 10000, goals: [{ categoryId: 'cat_save', amount: 10000 }] });

    await s.moveEarmark('acc_inv', { date: '2030-01-02', from: 'cat_save', to: 'cat_fun', amount: 4000 });
    await expect(s.moveEarmark('acc_inv', { date: '2030-01-02', from: 'cat_fun', to: 'cat_fun', amount: 1 })).rejects.toThrow('different');
    expect(s.earmarks('acc_inv')!.goals).toEqual([{ categoryId: 'cat_save', amount: 6000 }, { categoryId: 'cat_fun', amount: 4000 }]);

    // A contribution from the budget account carries its budget category into the bucket.
    await s.addTransaction({ ...emptyDraft('acc_chq', '2030-01-03'), outflow: 2500, target: { type: 'transfer', accountId: 'acc_inv', categoryId: 'cat_fun' } });
    expect(s.earmarks('acc_inv')!.goals).toEqual([{ categoryId: 'cat_save', amount: 6000 }, { categoryId: 'cat_fun', amount: 6500 }]);

    await undoStack.undo();
    expect(await undoStack.undo()).toBe('move earmarked money in Brokerage');
    expect(s.earmarks('acc_inv')!.goals).toEqual([{ categoryId: 'cat_save', amount: 10000 }]);
    await s.stopEarmarks('acc_inv');
    expect(s.earmarks('acc_inv')).toBeNull();
    expect(await undoStack.undo()).toBe('stop earmarks in Brokerage');
    expect(s.earmarks('acc_inv')).not.toBeNull();
  });

  test('a minimum balance flags the account while it is under, and clears with undo or by removing it', async () => {
    const s = await fresh();
    await s.loadSeed();
    const bal = accountBalances(s.accountsSnap, s.transactionsSnap).get('acc_chq')!.working;
    await s.setMinBalance('acc_chq', bal + 100);
    expect(s.lowBalances()).toEqual([{ accountId: 'acc_chq', balance: bal, minimum: bal + 100, short: 100 }]);
    await s.setMinBalance('acc_chq', bal);
    expect(s.lowBalances()).toEqual([]);
    expect(await undoStack.undo()).toBe('change the minimum for Chequing');
    expect(s.lowBalances()).toHaveLength(1);
    await s.setMinBalance('acc_chq', null);
    expect(s.state.accounts.find((a) => a.id === 'acc_chq')!.minBalance).toBeUndefined();
    expect(s.lowBalances()).toEqual([]);
  });

  test('card endings: four digits each, one account per ending, tidied, and one undo entry', async () => {
    const s = await fresh();
    await s.loadSeed();
    await s.setCards('acc_chq', [' 1234 ', '5678', '1234', '']);
    expect(s.state.accounts.find((a) => a.id === 'acc_chq')!.cards).toEqual(['1234', '5678']);
    await expect(s.setCards('acc_chq', ['12a4'])).rejects.toThrow('A card ending is four digits.');
    await expect(s.setCards('acc_card', ['5678'])).rejects.toThrow('5678 is already on Chequing.');
    expect(await undoStack.undo()).toBe('change card endings for Chequing');
    expect(s.state.accounts.find((a) => a.id === 'acc_chq')!.cards).toBeUndefined();
    await s.setCards('acc_card', ['5678']);
    await s.setCards('acc_card', []);
    expect(s.state.accounts.find((a) => a.id === 'acc_card')!.cards).toBeUndefined();
  });

  test('an asset account revalues with a plain adjustment and leaves the investment memory alone', async () => {
    const s = await fresh();
    await s.loadSeed();
    await s.setBalance('acc_inv', 60000, 'The Ether', 'cat_save');
    const house = await s.addAccount('House', 'asset', false);
    expect(s.adjustmentMemory(house.id)).toEqual({ payeeName: 'Balance adjustment' });
    const adj = await s.setBalance(house.id, 45000000, 'Balance adjustment');
    expect(adj).toMatchObject({ accountId: house.id, amount: 45000000, status: 'ok' });
    expect(adj!.lines[0]!.categoryId).toBeUndefined();
    expect(s.state.settings.adjustment).toEqual({ payeeName: 'The Ether', categoryId: 'cat_save' });
    expect(s.adjustmentMemory('acc_inv')).toEqual({ payeeName: 'The Ether', categoryId: 'cat_save' });
  });

  test('retargetAll points single-line rows at one target in one undo entry, skipping splits and the target account', async () => {
    const s = await fresh();
    await s.loadSeed();
    const rent = s.state.transactions.filter((t) => t.payeeId === 'pay_landlord').map((t) => t.id);
    expect(rent.length).toBeGreaterThan(1);
    const split = await s.addTransaction({ ...emptyDraft('acc_chq', '2026-06-02'), outflow: 3000, split: true, lines: [
      { target: { type: 'category', categoryId: 'cat_groc' }, amount: -1000, memo: '' },
      { target: { type: 'category', categoryId: 'cat_fun' }, amount: -2000, memo: '' },
    ] }, 'Shop');
    const own = await s.addTransaction({ ...emptyDraft('acc_inv', '2026-06-03'), inflow: 500, cleared: 'cleared' }, 'Interest');
    const before = (id: string) => s.transactionsSnap.find((t) => t.id === id)!;
    const splitBefore = before(split.id), ownBefore = before(own.id);

    const result = await s.retargetAll([...rent, split.id, own.id], { type: 'transfer', accountId: 'acc_inv', categoryId: 'cat_save' });
    expect(result).toEqual({ changed: rent.length, skipped: 2 });
    for (const id of rent) {
      expect(before(id)).toMatchObject({ status: 'ok', lines: [{ amount: -150000, memo: '', transferAccountId: 'acc_inv', categoryId: 'cat_save' }] });
    }
    expect(before(split.id).lines).toEqual(splitBefore.lines);
    expect(before(own.id).lines).toEqual(ownBefore.lines);

    expect(await undoStack.undo()).toBe(`change ${rent.length} transactions`);
    for (const id of rent) expect(before(id).lines).toEqual([{ amount: -150000, memo: '', categoryId: 'cat_rent' }]);
  });

  test('a missed repayment year records as added to income, in one undo entry', async () => {
    const s = await fresh();
    await s.loadSeed();
    const loan = await s.addAccount('RRSP loan', 'loan', false);
    await s.addTransaction({ ...emptyDraft(loan.id, '2024-07-19'), outflow: 1500000, cleared: 'cleared' }, 'Withdrawal');
    await s.setLoanTerms(loan.id, { annualRatePct: 0, standardPayment: 0, generateInterest: false, interestDay: 1, repayment: { firstYear: 2029, years: 15 } });
    expect(s.repaymentAlerts('2030-03-02')).toEqual([{ kind: 'missed', accountId: loan.id, year: 2029, remaining: 100000, deadline: '2030-03-01' }]);

    await s.recordShortfall(loan.id, 2029, '2030-03-02');
    const row = s.state.transactions.find((t) => t.accountId === loan.id && t.source.batchId === 'shortfall:2029');
    expect(row).toMatchObject({ date: '2030-03-01', amount: 100000, status: 'ok', cleared: 'cleared' });
    expect(s.state.payees.find((p) => p.id === row!.payeeId)?.name).toBe('Added to income');
    expect(s.repaymentAlerts('2030-03-02')).toEqual([]);
    // Recording twice, or a year that is not missed, writes nothing.
    await s.recordShortfall(loan.id, 2029, '2030-03-02');
    await s.recordShortfall(loan.id, 2030, '2030-03-02');
    expect(s.state.transactions.filter((t) => t.source.batchId.startsWith('shortfall:'))).toHaveLength(1);

    expect(await undoStack.undo()).toBe('record 2029 shortfall for RRSP loan');
    expect(s.repaymentAlerts('2030-03-02')).toHaveLength(1);
  });

  test('loan terms post interest rows once per elapsed month; set-balance writes the difference', async () => {
    // setLoanTerms sweeps up to the real today, so the expected rows hold only while the clock
    // reads 2026-08-20. Only Date is faked: IndexedDB's timers have to keep running for real.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 7, 20, 12));
    onTestFinished(() => { vi.useRealTimers(); });
    const s = await fresh();
    await s.loadSeed();
    const loan = await s.addAccount('Family loan', 'loan', false);
    await s.addTransaction({ ...emptyDraft(loan.id, '2026-06-01'), outflow: 100000, cleared: 'cleared' }, 'Opening');
    await s.setLoanTerms(loan.id, { annualRatePct: 12, standardPayment: 10000, generateInterest: true, interestDay: 15 });
    const posted = await s.runInterestSweep('2026-08-20');
    const rows = () => s.state.transactions.filter((t) => t.accountId === loan.id && t.memo === 'Interest').sort((a, b) => (a.date < b.date ? -1 : 1));
    expect(rows().map((t) => [t.date, t.amount])).toEqual([['2026-06-15', -1000], ['2026-07-15', -1010], ['2026-08-15', -1020]]);
    expect(posted).toBe(0);   // setLoanTerms already swept up to today; the explicit earlier date adds nothing new
    expect(await s.runInterestSweep('2026-08-20')).toBe(0);
    expect(s.state.payees.some((p) => p.name === 'Interest')).toBe(true);

    // A deleted interest row stays deleted: the sweep must not re-mint it.
    const gone = rows()[0]!;
    await s.deleteTransaction(gone.id);
    expect(await s.runInterestSweep('2026-08-20')).toBe(0);
    expect(s.state.transactions.some((t) => t.id === gone.id)).toBe(false);

    const before = s.state.transactions.length;
    const adj = await s.setBalance('acc_inv', 60000, 'The Ether', 'cat_save');
    expect(adj).toMatchObject({ accountId: 'acc_inv', amount: 10000, status: 'ok', source: { kind: 'manual', batchId: 'adjustment' } });
    expect(adj!.lines[0]!.categoryId).toBe('cat_save');
    expect(s.state.transactions.length).toBe(before + 1);
    expect(s.state.settings.adjustment).toEqual({ payeeName: 'The Ether', categoryId: 'cat_save' });
    expect(await s.setBalance('acc_inv', 60000, 'The Ether')).toBeNull();
  });

  test('setBalance squares the balance as of today: a future-dated row is left to its own day', async () => {
    const s = await fresh();
    await s.loadSeed();
    const future = { ...emptyDraft('acc_inv', '2099-01-01'), inflow: 5000, target: { type: 'category', categoryId: 'cat_save' } } as TxDraft;
    await s.addTransaction(future, 'Later');
    const adj = await s.setBalance('acc_inv', 60000, 'The Ether', 'cat_save');
    expect(adj).toMatchObject({ amount: 10000 });
  });

  test('a loan\'s adjustments keep their own payee and leave the tracking accounts\' memory alone', async () => {
    const s = await fresh();
    await s.loadSeed();
    await s.setBalance('acc_inv', 60000, 'The Ether', 'cat_save');
    const loan = await s.addAccount('House', 'loan', false);
    // What is owed may be typed as the statement shows it, positive; a loan shows it negative.
    const typed = await s.setBalance(loan.id, 100000, 'Balance adjustment');
    expect(typed).toMatchObject({ amount: -100000 });
    expect(await s.setBalance(loan.id, -100000, 'Balance adjustment')).toBeNull();
    expect(s.state.settings.adjustment).toEqual({ payeeName: 'The Ether', categoryId: 'cat_save' });

    const edits = s.adjustmentEdits(loan.id, 1000, '2026-10-16');
    await s.applyEdits(edits, 'import');
    const row = s.state.transactions.find((t) => t.accountId === loan.id && t.date === '2026-10-16')!;
    expect(s.state.payees.find((p) => p.id === row.payeeId)!.name).toBe('Balance adjustment');
    expect(row.lines).toEqual([{ amount: 1000, memo: '' }]);
    // A tracking account's adjustment still follows the memory.
    const inv = s.adjustmentEdits('acc_inv', 500, '2026-10-16').find((e) => 'create' in e && e.table === 'transactions') as unknown as { create: Transaction };
    expect(inv.create.lines[0]!.categoryId).toBe('cat_save');
  });

  test('accounts rename and close; categories and groups move in one undo entry', async () => {
    const s = await fresh();
    await s.loadSeed();
    await s.renameAccount('acc_card', 'Visa');
    await s.setAccountClosed('acc_inv', true);
    expect(s.state.accounts.find((a) => a.id === 'acc_card')!.name).toBe('Visa');
    expect(s.state.accounts.find((a) => a.id === 'acc_inv')!.closed).toBe(true);
    const order = () => s.state.categories.filter((c) => c.groupId === 'grp_bills').sort((a, b) => a.sortOrder - b.sortOrder).map((c) => c.id);
    expect(order()).toEqual(['cat_rent', 'cat_util', 'cat_save']);
    await s.moveCategory('cat_save', -1);
    expect(order()).toEqual(['cat_rent', 'cat_save', 'cat_util']);
    await s.moveCategory('cat_rent', -1);   // already first: nothing happens, no entry
    expect(order()).toEqual(['cat_rent', 'cat_save', 'cat_util']);
    expect(await undoStack.undo()).toBe('move Savings');
    expect(order()).toEqual(['cat_rent', 'cat_util', 'cat_save']);
    await s.moveGroup('grp_bills', -1);
    expect([...s.state.groups].sort((a, b) => a.sortOrder - b.sortOrder).map((g) => g.id)).toEqual(['grp_bills', 'grp_every']);
  });

  test('categoryForPayee: a typed name finds its payee usual category, case and alias included', async () => {
    const s = await fresh();
    await s.loadSeed();
    expect(s.categoryForPayee('Landlord')).toBe('cat_rent');
    expect(s.categoryForPayee('  grocer ')).toBe('cat_groc');   // its newest confirmed row, not the one in review
    expect(s.categoryForPayee('Mystery')).toBeUndefined();       // only an unconfirmed row
    expect(s.categoryForPayee('Nobody we know')).toBeUndefined();
    expect(s.categoryForPayee('')).toBeUndefined();
  });

  test('accounts move within their own list, past closed ones, in one undo entry', async () => {
    const s = await fresh();
    await s.loadSeed();
    const sav = (await s.addAccount('Savings', 'savings', true)).id;
    const old = (await s.addAccount('Old', 'chequing', true)).id;
    await s.setAccountClosed(old, true);
    const order = (closedToo = false) => s.state.accounts.filter((a) => a.onBudget && (closedToo || !a.closed)).sort((a, b) => a.sortOrder - b.sortOrder).map((a) => a.id);
    expect(order()).toEqual(['acc_chq', 'acc_card', sav]);
    await s.moveAccount(sav, -1);
    expect(order()).toEqual(['acc_chq', sav, 'acc_card']);
    await s.moveAccount('acc_chq', -1);         // already first: nothing happens, no entry
    await s.moveAccount('acc_card', 1);         // last open one: the closed account is no neighbour
    expect(order(true)).toEqual(['acc_chq', sav, 'acc_card', old]);
    const invBefore = s.state.accounts.find((a) => a.id === 'acc_inv')!.sortOrder;
    await s.moveAccount('acc_inv', -1);         // alone in the tracking list: never jumps into budget accounts
    expect(s.state.accounts.find((a) => a.id === 'acc_inv')!.sortOrder).toBe(invBefore);
    expect(await undoStack.undo()).toBe('move Savings');
    expect(order()).toEqual(['acc_chq', 'acc_card', sav]);
  });

  test('mergePayees repoints transactions, keeps aliases, and undoes as one', async () => {
    const s = await fresh();
    await s.loadSeed();
    await s.mergePayees(['pay_arcade', 'pay_mystery'], 'pay_arcade');
    expect(s.state.payees.some((p) => p.id === 'pay_mystery')).toBe(false);
    expect(s.state.payees.find((p) => p.id === 'pay_arcade')!.aliases).toEqual(['mystery']);
    expect(s.state.transactions.find((t) => t.id === 'seed_t14')!.payeeId).toBe('pay_arcade');
    expect(await undoStack.undo()).toBe('merge 2 payees');
    expect(s.state.payees.some((p) => p.id === 'pay_mystery')).toBe(true);
    expect(s.state.transactions.find((t) => t.id === 'seed_t14')!.payeeId).toBe('pay_mystery');
    expect(s.state.payees.find((p) => p.id === 'pay_arcade')!.aliases).toEqual([]);
    expect(s.ensurePayee('MYSTERY').id).toBe('pay_mystery');
  });

  test('payees kept apart: each lists the others, parting undoes one pair, each an undo step', async () => {
    const s = await fresh();
    await s.loadSeed();
    const apart = (id: string) => s.state.payees.find((p) => p.id === id)!.apart ?? [];
    await s.keepPayeesApart(['pay_arcade', 'pay_mystery', 'pay_power']);
    expect(apart('pay_arcade')).toEqual(['pay_mystery', 'pay_power']);
    expect(apart('pay_power')).toEqual(['pay_arcade', 'pay_mystery']);
    await s.partPayees('pay_arcade', 'pay_mystery');
    expect(apart('pay_arcade')).toEqual(['pay_power']);
    expect(apart('pay_mystery')).toEqual(['pay_power']);
    expect(await undoStack.undo()).toBe('stop keeping 2 payees apart');
    expect(apart('pay_mystery')).toEqual(['pay_arcade', 'pay_power']);
    expect(await undoStack.undo()).toBe('keep 3 payees apart');
    expect(apart('pay_arcade')).toEqual([]);
  });

  test('moving a row to a payee kept apart from its own moves that row only: the payees stay two', async () => {
    const s = await fresh();
    await s.loadSeed();
    await s.keepPayeesApart(['pay_mystery', 'pay_arcade']);
    const mysteryRows = () => s.state.transactions.filter((t) => !t.deleted && t.payeeId === 'pay_mystery').map((t) => t.id);
    const before = mysteryRows();
    expect(before).toContain('seed_t14');
    expect(await s.editPayeeAndMemo('seed_t14', { payeeName: 'Arcade' })).toEqual({ moved: 0 });
    expect(s.state.transactions.find((t) => t.id === 'seed_t14')!.payeeId).toBe('pay_arcade');
    expect(s.state.payees.find((p) => p.id === 'pay_mystery')!.deleted).toBe(false);
    expect(mysteryRows()).toEqual(before.filter((id) => id !== 'seed_t14'));
    await undoStack.undo();
    expect(await s.setPayeeAll(['seed_t14'], 'Arcade')).toEqual({ changed: 1, moved: 0 });
    expect(s.state.payees.find((p) => p.id === 'pay_mystery')!.deleted).toBe(false);
    expect(s.state.payees.find((p) => p.id === 'pay_arcade')!.aliases).toEqual([]);
    // Not kept apart, the same edit still merges the old payee in (the Review rule).
    await undoStack.undo();
    await s.partPayees('pay_mystery', 'pay_arcade');
    await s.editPayeeAndMemo('seed_t14', { payeeName: 'Arcade' });
    expect(s.state.payees.some((p) => p.id === 'pay_mystery' && !p.deleted)).toBe(false);
  });

  test('a merge carries kept-apart lists to the payee kept, by the Payees screen or by renaming a row', async () => {
    const s = await fresh();
    await s.loadSeed();
    const apart = (id: string) => s.state.payees.find((p) => p.id === id)!.apart ?? [];
    await s.keepPayeesApart(['pay_mystery', 'pay_power']);
    await s.mergePayees(['pay_arcade', 'pay_mystery'], 'pay_arcade');
    expect(apart('pay_arcade')).toEqual(['pay_power']);
    expect(apart('pay_power')).toEqual(['pay_arcade']);
    expect(await undoStack.undo()).toBe('merge 2 payees');
    expect(apart('pay_power')).toEqual(['pay_mystery']);
    expect(apart('pay_arcade')).toEqual([]);
    // Renaming the row to a new payee folds the old one into it, list and all.
    await s.editPayeeAndMemo('seed_t14', { payeeName: 'Brand New Place' });
    const made = s.state.payees.find((p) => p.name === 'Brand New Place')!;
    expect(made.apart).toEqual(['pay_power']);
    expect(apart('pay_power')).toEqual([made.id]);
    await undoStack.undo();
    expect(s.state.payees.some((p) => p.name === 'Brand New Place' && !p.deleted)).toBe(false);
    expect(apart('pay_power')).toEqual(['pay_mystery']);
    expect(apart('pay_mystery')).toEqual(['pay_power']);
  });

  test('sync: connect pushes, every write requests a sync, a second device pulls the edit, disconnect stops it', async () => {
    const client = new FakeClient();
    const a = await fresh();
    a.clientFactory = () => client;
    a.syncDebounceMs = 5;
    await a.loadSeed();
    await a.connectSync({ owner: 'o', repo: 'magpie-data', token: 'tok' });
    expect(a.syncStatus).toBe('idle');
    expect(a.syncTarget).toEqual({ owner: 'o', repo: 'magpie-data' });
    expect(client.files.has('active.json')).toBe(true);
    expect(JSON.stringify(await a.exportJson())).not.toContain('tok');

    const before = client.puts.length;
    await a.setAssigned('cat_fun', a.currentMonth, 12300);
    await settle();
    expect(client.puts.slice(before)).toEqual(['assignments.json']);
    // Undoing a brand-new assignment tombstones it and that travels too.
    await a.setAssigned('cat_util', '2027-01', 5);
    await settle();
    const mid = client.puts.length;
    await undoStack.undo();
    await settle();
    expect(client.puts.slice(mid)).toEqual(['assignments.json']);

    const b = await fresh();
    b.clientFactory = () => client;
    await b.connectSync({ owner: 'o', repo: 'magpie-data', token: 'tok' });
    expect(b.state.assignments.find((x) => x.categoryId === 'cat_fun' && x.month === a.currentMonth)!.amount).toBe(12300);
    expect(b.state.transactions).toHaveLength(a.state.transactions.length);

    // A reopened store resumes syncing from the device config without asking again.
    const again = new AppStore();
    again.clientFactory = () => client;
    await again.init(a.dbName);
    expect(again.syncTarget).toEqual({ owner: 'o', repo: 'magpie-data' });

    await a.disconnectSync();
    expect(a.syncStatus).toBe('disabled');
    const putsAfter = client.puts.length;
    await a.setAssigned('cat_fun', a.currentMonth, 100);
    await settle();
    expect(client.puts.length).toBe(putsAfter);
  });

  test('sync: two devices that each sweep interest before syncing end with one Interest payee', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 7, 20, 12));
    onTestFinished(() => { vi.useRealTimers(); });
    const client = new FakeClient();
    const device = async () => {
      const s = await fresh();
      s.clientFactory = () => client;
      // Long enough that no write syncs on its own: each device sweeps, then syncs when told.
      s.syncDebounceMs = 60_000;
      onTestFinished(() => s.disconnectSync());
      return s;
    };
    const a = await device();
    await a.loadSeed();
    const loan = await a.addAccount('Family loan', 'loan', false);
    await a.addTransaction({ ...emptyDraft(loan.id, '2026-06-01'), outflow: 100000, cleared: 'cleared' }, 'Opening');
    const terms = { annualRatePct: 12, standardPayment: 10000, generateInterest: false, interestDay: 15 };
    await a.setLoanTerms(loan.id, terms);
    await a.connectSync({ owner: 'o', repo: 'magpie-data', token: 'tok' });
    const b = await device();
    await b.connectSync({ owner: 'o', repo: 'magpie-data', token: 'tok' });
    expect(b.state.accounts.some((x) => x.id === loan.id)).toBe(true);
    expect(b.state.payees.some((p) => p.name === 'Interest')).toBe(false);

    // Both devices turn interest on and sweep before either has seen the other's rows.
    await a.setLoanTerms(loan.id, { ...terms, generateInterest: true });
    await b.setLoanTerms(loan.id, { ...terms, generateInterest: true });
    expect(a.state.payees.filter((p) => p.name === 'Interest')).toHaveLength(1);
    expect(b.state.payees.filter((p) => p.name === 'Interest')).toHaveLength(1);
    await a.syncNow();
    await b.syncNow();
    await a.syncNow();

    for (const s of [a, b]) {
      const interest = s.state.payees.filter((p) => p.name === 'Interest');
      expect(interest).toHaveLength(1);
      const rows = s.state.transactions.filter((t) => t.accountId === loan.id && t.memo === 'Interest');
      expect(rows).toHaveLength(3);
      expect(rows.every((t) => t.payeeId === interest[0]!.id)).toBe(true);
    }
  });

  test('the interest sweep brings its tombstoned payee back rather than pointing rows at it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 7, 20, 12));
    onTestFinished(() => { vi.useRealTimers(); });
    const s = await fresh();
    await s.loadSeed();
    const loan = await s.addAccount('Family loan', 'loan', false);
    await s.addTransaction({ ...emptyDraft(loan.id, '2026-06-01'), outflow: 100000, cleared: 'cleared' }, 'Opening');
    await s.setLoanTerms(loan.id, { annualRatePct: 12, standardPayment: 10000, generateInterest: true, interestDay: 15 });
    const payee = s.state.payees.find((p) => p.name === 'Interest')!;
    await s.applyEdits([{ table: 'payees', id: payee.id, patch: { deleted: true } }], 'delete payee');
    expect(s.state.payees.some((p) => p.name === 'Interest')).toBe(false);

    expect(await s.runInterestSweep('2026-09-20')).toBe(1);
    const september = s.state.transactions.find((t) => t.accountId === loan.id && t.date === '2026-09-15')!;
    expect(september.payeeId).toBe(payee.id);
    expect(s.state.payees.find((p) => p.id === payee.id)).toMatchObject({ name: 'Interest' });
  });

  test('sync: a rejected token never saves a config', async () => {
    const s = await fresh();
    s.clientFactory = () => Object.assign(new FakeClient(), { checkAuth: async () => ({ ok: false, error: 'Token rejected' }) });
    await expect(s.connectSync({ owner: 'o', repo: 'r', token: 'bad' })).rejects.toThrow(/rejected/);
    expect(s.syncStatus).toBe('disabled');
  });

  test('setAssigned creates a row where none existed and undo removes it', async () => {
    const s = await fresh();
    await s.loadSeed();
    const m = s.currentMonth;
    await s.setAssigned('cat_fun', m, 5000);
    const find = () => s.state.assignments.find((a) => a.categoryId === 'cat_fun' && a.month === m);
    expect(find()!.amount).toBe(5000);
    await undoStack.undo();
    expect(find()).toBeUndefined();
  });

  describe('crypto prices', () => {
    const TODAY = '2026-12-12';
    /** A holding booked the way the owner books investment drift. */
    const hold = (units: number, coinId = 'bitcoin') => ({ coinId, units, payeeName: 'The Ether', categoryId: 'cat_save' });
    /** A seeded store whose Brokerage holds 0.5 bitcoin, with a fetcher that serves `price.cad` and counts calls. */
    async function cryptoStore() {
      const s = await fresh();
      await s.loadSeed();
      const price = { cad: 50000, calls: 0, fail: false };
      s.priceFetcher = async (ids) => {
        price.calls++;
        if (price.fail) throw new Error('Could not reach CoinGecko.');
        return new Map(ids.filter((id) => id === 'bitcoin').map((id) => [id, price.cad]));
      };
      await s.setCrypto('acc_inv', hold(0.5));
      undoStack.clear();
      const balance = () => accountBalances(s.accountsSnap, s.transactionsSnap).get('acc_inv')!.working;
      const dayRows = () => s.state.transactions.filter((t) => t.id.startsWith('px_acc_inv_'));
      return { s, price, balance, dayRows };
    }

    test('setCrypto stores the holding and undoes', async () => {
      const { s } = await cryptoStore();
      expect(s.state.accounts.find((a) => a.id === 'acc_inv')!.crypto).toEqual(hold(0.5));
      await s.setCrypto('acc_inv', hold(0.75));
      await undoStack.undo();
      expect(s.state.accounts.find((a) => a.id === 'acc_inv')!.crypto!.units).toBe(0.5);
    });

    test('a second update the same day replaces the day row; undo walks back one update at a time', async () => {
      const { s, price, balance, dayRows } = await cryptoStore();
      expect(await s.updatePrices(TODAY)).toEqual({ updated: 1, missing: [] });
      expect(balance()).toBe(2500000);
      const [row] = dayRows();
      expect(row).toMatchObject({ id: 'px_acc_inv_2026-12-12', date: TODAY, memo: '0.5 BTC @ $50,000.00', cleared: 'cleared', status: 'ok' });
      expect(row!.lines).toEqual([{ amount: row!.amount, memo: '', categoryId: 'cat_save' }]);
      expect(s.state.payees.find((p) => p.id === row!.payeeId)!.name).toBe('The Ether');

      price.cad = 60000;
      await s.updatePrices(TODAY);
      expect(dayRows()).toHaveLength(1);
      expect(balance()).toBe(3000000);
      expect(dayRows()[0]!.memo).toBe('0.5 BTC @ $60,000.00');

      await undoStack.undo();
      expect(balance()).toBe(2500000);
      await undoStack.undo();
      expect(dayRows()).toHaveLength(0);
    });

    test('a deleted day row comes back on the next update; a sale to zero empties the account', async () => {
      const { s, balance, dayRows } = await cryptoStore();
      await s.updatePrices(TODAY);
      await s.deleteTransaction(dayRows()[0]!.id);
      expect(dayRows()).toHaveLength(0);
      await s.updatePrices(TODAY);
      expect(dayRows()).toHaveLength(1);
      expect(balance()).toBe(2500000);

      await s.setCrypto('acc_inv', hold(0));
      await s.updatePrices(TODAY);
      expect(balance()).toBe(0);
    });

    test('price rows use the holding\'s own payee and category, whatever Set balance used last', async () => {
      const { s, dayRows } = await cryptoStore();
      const mortgage = await s.addAccount('Mortgage', 'other', false);
      await s.setBalance(mortgage.id, -100000, 'Reconciliation Balance Adjustment');
      await s.updatePrices(TODAY);
      const row = dayRows()[0]!;
      expect(s.state.payees.find((p) => p.id === row.payeeId)!.name).toBe('The Ether');
      expect(row.lines[0]!.categoryId).toBe('cat_save');
      // A second holding with its own new payee gets that payee, created once.
      const other = await s.addAccount('Other coin', 'investment', false);
      await s.setCrypto(other.id, { coinId: 'bitcoin', units: 1, payeeName: 'Coin drift' });
      await s.updatePrices(TODAY);
      const otherRow = s.state.transactions.find((t) => t.id === `px_${other.id}_${TODAY}`)!;
      expect(s.state.payees.filter((p) => p.name === 'Coin drift').map((p) => p.id)).toEqual([otherRow.payeeId]);
      expect(otherRow.lines[0]!.categoryId).toBeUndefined();
    });

    test('two devices that each update prices before syncing end with one payee for the price rows', async () => {
      const client = new FakeClient();
      const device = async () => {
        const d = await fresh();
        d.clientFactory = () => client;
        d.syncDebounceMs = 60_000;
        d.priceFetcher = async (ids) => new Map(ids.map((id) => [id, 50000]));
        onTestFinished(() => d.disconnectSync());
        return d;
      };
      const a = await device();
      await a.loadSeed();
      await a.setCrypto('acc_inv', hold(0.5));
      await a.connectSync({ owner: 'o', repo: 'magpie-data', token: 'tok' });
      const b = await device();
      await b.connectSync({ owner: 'o', repo: 'magpie-data', token: 'tok' });
      expect(b.state.payees.some((p) => p.name === 'The Ether')).toBe(false);

      await a.updatePrices(TODAY);
      await b.updatePrices(TODAY);
      await a.syncNow();
      await b.syncNow();
      await a.syncNow();
      for (const d of [a, b]) {
        const ether = d.state.payees.filter((p) => p.name === 'The Ether');
        expect(ether).toHaveLength(1);
        expect(d.state.transactions.find((t) => t.id === `px_acc_inv_${TODAY}`)!.payeeId).toBe(ether[0]!.id);
      }
    });

    test('a price payee removed by undo comes back as the same row on the next update', async () => {
      const { s, dayRows } = await cryptoStore();
      await s.updatePrices(TODAY);
      const payeeId = dayRows()[0]!.payeeId!;
      await undoStack.undo();
      expect(s.state.payees.some((p) => p.id === payeeId)).toBe(false);
      await s.updatePrices(TODAY);
      expect(dayRows()[0]!.payeeId).toBe(payeeId);
      expect(s.state.payees.find((p) => p.id === payeeId)).toMatchObject({ name: 'The Ether' });
      await undoStack.undo();
      expect(s.state.payees.some((p) => p.id === payeeId)).toBe(false);
      await undoStack.redo();
      expect(s.state.payees.find((p) => p.id === payeeId)).toMatchObject({ name: 'The Ether' });
    });

    test('undo of a revived day row restores what was deleted, and redo revives it again', async () => {
      const { s, price, balance, dayRows } = await cryptoStore();
      await s.updatePrices(TODAY);                 // $50k row
      const start = balance();
      await s.deleteTransaction(dayRows()[0]!.id);
      price.cad = 60000;
      await s.updatePrices(TODAY);                 // revives the row at $60k
      expect(balance()).toBe(3000000);
      await undoStack.undo();                      // the revival
      expect(dayRows()).toHaveLength(0);
      await undoStack.undo();                      // the delete: the $50k row as it was
      expect(dayRows()[0]!.memo).toBe('0.5 BTC @ $50,000.00');
      expect(balance()).toBe(start);
      await undoStack.redo();
      await undoStack.redo();
      expect(dayRows()[0]!.memo).toBe('0.5 BTC @ $60,000.00');
      expect(balance()).toBe(3000000);
    });

    test('undo of a day row removed for being $0 brings it back', async () => {
      const { s, balance, dayRows } = await cryptoStore();
      const start = balance();
      await s.setCrypto('acc_inv', hold(1));
      await s.updatePrices(TODAY);
      await s.setCrypto('acc_inv', hold(start / 100 / 50000));
      await s.updatePrices(TODAY);
      expect(dayRows()).toHaveLength(0);
      await undoStack.undo();
      expect(dayRows()).toHaveLength(1);
      expect(balance()).toBe(5000000);
    });

    test('a button press while the daily refresh is in flight waits for it instead of planning against stale rows', async () => {
      const { s, price, balance, dayRows } = await cryptoStore();
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      const real = s.priceFetcher;
      s.priceFetcher = async (ids) => { await gate; return real(ids); };
      const daily = s.refreshPricesDaily(TODAY);
      const button = s.updatePrices(TODAY);
      release();
      await Promise.all([daily, button]);
      expect(dayRows()).toHaveLength(1);
      expect(balance()).toBe(2500000);
      expect(price.calls).toBe(2);
      // Only the button's run is undoable, and undoing it leaves the refresh's row alone.
      await undoStack.undo();
      expect(dayRows()).toHaveLength(1);
      expect(undoStack.latest).toBeNull();
    });

    test('a loan or on-budget account holding a coin is never priced', async () => {
      const { s, price, dayRows } = await cryptoStore();
      await s.setAccountKind('acc_inv', 'loan', false);
      expect(await s.updatePrices(TODAY)).toEqual({ updated: 0, missing: [] });
      await s.setAccountKind('acc_inv', 'investment', true);
      await s.updatePrices(TODAY);
      expect(dayRows()).toHaveLength(0);
      expect(price.calls).toBe(0);
    });

    test('a day row that would be $0 is never created, and an existing one is removed', async () => {
      const { s, balance, dayRows } = await cryptoStore();
      const start = balance();
      // Units × price equal to the balance already: nothing to write.
      await s.setCrypto('acc_inv', hold(start / 100 / 50000));
      await s.updatePrices(TODAY);
      expect(dayRows()).toHaveLength(0);
      // A row written earlier today goes away once the balance needs no adjustment.
      await s.setCrypto('acc_inv', hold(1));
      await s.updatePrices(TODAY);
      expect(dayRows()).toHaveLength(1);
      await s.setCrypto('acc_inv', hold(start / 100 / 50000));
      await s.updatePrices(TODAY);
      expect(dayRows()).toHaveLength(0);
      expect(balance()).toBe(start);
    });

    test('an unknown coin is reported and the others still update', async () => {
      const { s, balance } = await cryptoStore();
      const other = await s.addAccount('Odd coin', 'investment', false);
      await s.setCrypto(other.id, hold(3, 'not-a-coin'));
      expect(await s.updatePrices(TODAY)).toEqual({ updated: 1, missing: ['not-a-coin'] });
      expect(balance()).toBe(2500000);
    });

    test('a failed fetch on the button throws and writes nothing', async () => {
      const { s, price, dayRows } = await cryptoStore();
      price.fail = true;
      await expect(s.updatePrices(TODAY)).rejects.toThrow('Could not reach CoinGecko.');
      expect(dayRows()).toHaveLength(0);
      expect(undoStack.latest).toBeNull();
    });

    test('the daily refresh runs once a day, silently, and leaves no undo entry', async () => {
      const { s, price, balance, dayRows } = await cryptoStore();
      price.fail = true;
      await s.refreshPricesDaily(TODAY);
      expect(price.calls).toBe(1);
      expect(dayRows()).toHaveLength(0);
      price.fail = false;
      await s.refreshPricesDaily(TODAY);   // a failure does not mark the day done
      expect(price.calls).toBe(2);
      expect(balance()).toBe(2500000);
      expect(undoStack.latest).toBeNull();
      await s.refreshPricesDaily(TODAY);   // done for today
      expect(price.calls).toBe(2);
      await s.refreshPricesDaily('2026-12-13');
      expect(price.calls).toBe(3);
      expect(s.state.transactions.filter((t) => t.id.startsWith('px_acc_inv_'))).toHaveLength(1);   // the 13th's price matched; no row
    });

    test('a button update counts as the day\'s refresh; no crypto account means no request', async () => {
      const { s, price } = await cryptoStore();
      await s.updatePrices(TODAY);
      await s.refreshPricesDaily(TODAY);
      expect(price.calls).toBe(1);
      const bare = await fresh();
      await bare.loadSeed();
      let called = false;
      bare.priceFetcher = async () => { called = true; return new Map(); };
      await bare.refreshPricesDaily(TODAY);
      expect(called).toBe(false);
    });
  });
});

// ── the shared sheet link (design D§4.2, §4.6) ───────────────────────────────
import { fakeScript } from '../sheetlink/fakeScript';
import type { SheetFlag } from '../domain/sheetLink';
import type { Row, SheetRowLink } from '../domain/types';

describe('AppStore: shared sheet link', () => {
  beforeEach(() => undoStack.clear());

  /** A card, a partner, the sheet settings, and one unshared $28.99 card row on 2026-12-03. */
  async function sheetStore(connect = true) {
    const s = await fresh();
    const card = await s.addAccount('Card', 'credit', true);
    const partner = await s.addAccount('Partner', 'person', true);
    await s.updateSettings({ sheet: { mineFirst: true, personAccountId: partner.id } });
    const draft = { ...emptyDraft(card.id, '2026-12-03'), outflow: 2899 };
    const tx = await s.addTransaction(draft, 'Grocer');
    const script = fakeScript();
    s.sheetClientFactory = () => script.client;
    s.sheetDebounceMs = 5;
    if (connect) await s.connectSheet({ url: 'https://script.example/exec', secret: 's' });
    undoStack.clear();
    onTestFinished(() => s.disconnectSheet());
    return { s, card, partner, tx, draft, script };
  }
  /** Share as the editor does: from the stored row, so the payee and lines it already has stay. */
  const share = (s: AppStore, id: string, _draft: ReturnType<typeof emptyDraft>, partnerId: string, percent = 35) =>
    s.updateTransaction(id, draftFromTransaction(s.transactionsSnap.find((t) => t.id === id)!), undefined, { accountId: partnerId, percent });
  const linkOf = (s: AppStore, id: string) => s.state.sheetRows.find((l) => l.id === id);

  test('a partner row whose payee was deleted before brings that payee back instead of pointing at a tombstone', async () => {
    const { s, script } = await sheetStore();
    const id = autoPayeeId('Pet Store');
    await s.applyEdits([{ table: 'payees', id, create: { name: 'Pet Store', aliases: [], note: '' } as Omit<Row, keyof Row> }], 'setup');
    await s.applyEdits([{ table: 'payees', id, patch: { deleted: true } as Partial<Row> }], 'setup');
    script.type('2026', ['Dec 5, 2026', '$0.00', '$60.00', '35', 'Pet Store', 'Pets']);
    await s.sheetSyncNow();
    const ptx = s.state.transactions.find((t) => t.memo === 'Pets');
    expect(ptx?.payeeId).toBe(id);
    expect(s.state.payees.find((p) => p.id === id)?.name).toBe('Pet Store');
  });
  test('a partner row whose payee was renamed keeps the new name', async () => {
    const { s, script } = await sheetStore();
    const id = autoPayeeId('Pet Store');
    await s.applyEdits([{ table: 'payees', id, create: { name: 'Pets Inc', aliases: [], note: '' } as Omit<Row, keyof Row> }], 'setup');
    script.type('2026', ['Dec 5, 2026', '$0.00', '$60.00', '35', 'Pet Store', 'Pets']);
    await s.sheetSyncNow();
    expect(s.state.transactions.find((t) => t.memo === 'Pets')?.payeeId).toBe(id);
    expect(s.state.payees.find((p) => p.id === id)?.name).toBe('Pets Inc');
  });
  test('sharing with the link on creates an mg_ link in the same undo entry, and undo removes both', async () => {
    const { s, tx, draft, partner } = await sheetStore();
    await share(s, tx.id, draft, partner.id);
    expect(linkOf(s, `mg_${tx.id}`)).toMatchObject({ owner: 'magpie', year: '2026', transactionId: tx.id, personAccountId: partner.id });
    expect(undoStack.entries).toHaveLength(1);
    await undoStack.undo();
    expect(linkOf(s, `mg_${tx.id}`)).toBeUndefined();
    expect(s.state.transactions.find((t) => t.id === tx.id)!.shared).toBeUndefined();
  });

  test('a receipt merged into a card row with a share chosen splits the row and links it to the sheet, in one undo entry', async () => {
    const { s, tx, card, partner } = await sheetStore();
    await s.mergeReceipt(tx.id, { ...emptyDraft(card.id, '2026-12-03'), outflow: 2899 }, '', null, { shared: { accountId: partner.id, percent: 40 } });
    const row = () => s.state.transactions.find((t) => t.id === tx.id)!;
    expect(row().shared).toMatchObject({ accountId: partner.id, percent: 40, total: 2899 });
    expect(row().lines.some((l) => l.transferAccountId === partner.id)).toBe(true);
    expect(linkOf(s, `mg_${tx.id}`)).toMatchObject({ owner: 'magpie', transactionId: tx.id, personAccountId: partner.id });
    expect(undoStack.entries).toHaveLength(1);
    await undoStack.undo();
    expect(row().shared).toBeUndefined();
    expect(linkOf(s, `mg_${tx.id}`)).toBeUndefined();
  });

  test('a receipt merged into a shared row with that same share and a category keeps the row split with the partner', async () => {
    const { s, tx, draft, card, partner } = await sheetStore(false);
    await share(s, tx.id, draft, partner.id);
    await s.mergeReceipt(tx.id, { ...emptyDraft(card.id, '2026-12-03'), target: { type: 'category', categoryId: 'cat_groc' }, outflow: 2899 }, '', null,
      { shared: { accountId: partner.id, percent: 35 } });
    const row = s.state.transactions.find((t) => t.id === tx.id)!;
    expect(row.shared).toMatchObject({ accountId: partner.id, percent: 35 });
    expect(row.lines).toEqual([
      expect.objectContaining({ categoryId: 'cat_groc', amount: -1884 }),
      expect.objectContaining({ transferAccountId: partner.id, amount: -1015 }),
    ]);
  });

  test('a shared row edited down to one line, its share unchanged, is split with the partner again', async () => {
    const { s, tx, draft, card, partner } = await sheetStore(false);
    await share(s, tx.id, draft, partner.id);
    await s.updateTransaction(tx.id, { ...emptyDraft(card.id, '2026-12-03'), target: { type: 'category', categoryId: 'cat_fun' }, outflow: 2899 });
    const row = s.state.transactions.find((t) => t.id === tx.id)!;
    expect(row.shared).toMatchObject({ percent: 35 });
    expect(row.lines.map((l) => l.categoryId ?? l.transferAccountId)).toEqual(['cat_fun', partner.id]);
  });

  test('a receipt merged without a share keeps the share the row already has', async () => {
    const { s, tx, draft, card, partner } = await sheetStore(false);
    await share(s, tx.id, draft, partner.id);
    await s.mergeReceipt(tx.id, { ...emptyDraft(card.id, '2026-12-03'), memo: 'weekly shop', outflow: 2899 }, '', null);
    expect(s.state.transactions.find((t) => t.id === tx.id)).toMatchObject({ memo: 'weekly shop', shared: { percent: 35 } });
  });

  test('re-sharing after an undo brings the same link back', async () => {
    const { s, tx, draft, partner } = await sheetStore();
    await share(s, tx.id, draft, partner.id);
    await undoStack.undo();
    await share(s, tx.id, draft, partner.id, 50);
    expect(linkOf(s, `mg_${tx.id}`)).toMatchObject({ owner: 'magpie', transactionId: tx.id });
  });

  test('sharing with the link off creates no link', async () => {
    const { s, tx, draft, partner } = await sheetStore(false);
    await share(s, tx.id, draft, partner.id);
    expect(s.state.transactions.find((t) => t.id === tx.id)!.shared).toMatchObject({ percent: 35 });
    expect(s.state.sheetRows).toEqual([]);
  });

  test('sharing a row that matches an open claim applies the claim and takes its row over instead of adding a row', async () => {
    const { s, tx, draft, partner } = await sheetStore();
    await s.applyEdits([
      { table: 'claims', id: 'claim_sh_a', create: { date: '2026-12-02', total: 2899, paid: 2899, percent: 35, description: 'Grocer', status: 'open' } as Omit<Row, keyof Row> },
      { table: 'sheetRows', id: 'sh_a', create: { year: '2026', owner: 'sheet', claimId: 'claim_sh_a', seen: 'h1' } as Omit<Row, keyof Row> },
    ], 'setup');
    undoStack.clear();
    await share(s, tx.id, draft, partner.id, 50);
    expect(s.state.claims.find((c) => c.id === 'claim_sh_a')).toMatchObject({ status: 'applied', transactionId: tx.id });
    expect(linkOf(s, 'sh_a')).toMatchObject({ owner: 'magpie', transactionId: tx.id, personAccountId: partner.id, pushed: 'h1' });
    // The user chose 50% over the typed 35%, so what Magpie "wrote" is not what it wants now: the next cycle writes.
    expect(linkOf(s, 'sh_a')!.wrote).toBeTruthy();
    expect(linkOf(s, `mg_${tx.id}`)).toBeUndefined();
    // The percent the user chose stands; Magpie writes it over the typed row on the next cycle.
    expect(s.state.transactions.find((t) => t.id === tx.id)!.shared).toEqual({ accountId: partner.id, percent: 50, total: 2899 });
    expect(undoStack.entries).toHaveLength(1);
  });

  test('a cycle writes the share to the sheet and records pushed without an undo entry', async () => {
    const { s, tx, draft, partner, script } = await sheetStore();
    await share(s, tx.id, draft, partner.id);
    await s.sheetSyncNow();
    expect(script.rows[1]!.slice(0, 6)).toEqual(['Dec 3, 2026', '$28.99', '$0.00', '35', 'Grocer', '']);
    expect(linkOf(s, `mg_${tx.id}`)!.pushed).toBeTruthy();
    expect(s.sheetStatus).toBe('idle');
    expect(undoStack.entries.map((e) => e.label)).toEqual(['edit transaction']);
  });

  describe('the sheet follows undo, redo and re-sharing after a cycle has run', () => {
    const shown = (script: ReturnType<typeof fakeScript>, id: string) => script.tab('2026').find((r) => r[18] === id)?.slice(0, 6);
    test('undo of an un-share writes the row again', async () => {
      const { s, tx, draft, partner, script } = await sheetStore();
      await share(s, tx.id, draft, partner.id);
      await s.sheetSyncNow();
      await s.unshareTransaction(tx.id);
      await s.sheetSyncNow();
      expect(shown(script, `mg_${tx.id}`)).toBeUndefined();
      await undoStack.undo();
      await s.sheetSyncNow();
      expect(shown(script, `mg_${tx.id}`)).toEqual(['Dec 3, 2026', '$28.99', '$0.00', '35', 'Grocer', '']);
    });
    test('undo of a delete writes the row again', async () => {
      const { s, tx, draft, partner, script } = await sheetStore();
      await share(s, tx.id, draft, partner.id);
      await s.sheetSyncNow();
      await s.deleteTransaction(tx.id);
      await s.sheetSyncNow();
      expect(shown(script, `mg_${tx.id}`)).toBeUndefined();
      await undoStack.undo();
      await s.sheetSyncNow();
      expect(shown(script, `mg_${tx.id}`)).toBeDefined();
    });
    test('redo of a share whose undo cleared the row writes it again, with no Missing flag', async () => {
      const { s, tx, draft, partner, script } = await sheetStore();
      await share(s, tx.id, draft, partner.id);
      await s.sheetSyncNow();
      await undoStack.undo();
      await s.sheetSyncNow();
      expect(shown(script, `mg_${tx.id}`)).toBeUndefined();
      await undoStack.redo();
      await s.sheetSyncNow();
      expect(shown(script, `mg_${tx.id}`)).toBeDefined();
      expect(s.sheetFlags).toEqual([]);
    });
    test('re-sharing a taken-over row after un-sharing it writes it again', async () => {
      const { s, tx, draft, partner, script } = await sheetStore();
      script.type('2026', ['Dec 2, 2026', '$28.99', '$0.00', '35', 'Grocer', 'Food']);
      await s.sheetSyncNow();
      // The typed row: a claim at first, taken over once the claim is applied (both in this one sync).
      const typedId = s.state.sheetRows.find((l) => !l.id.startsWith('mg_'))!.id;
      expect(linkOf(s, typedId)!.owner).toBe('magpie');
      await share(s, tx.id, draft, partner.id);
      await s.sheetSyncNow();
      await s.unshareTransaction(tx.id);
      await s.sheetSyncNow();
      expect(shown(script, typedId)).toBeUndefined();
      await share(s, tx.id, draft, partner.id, 40);
      await s.sheetSyncNow();
      expect(script.tab('2026').filter((r) => r[0] && r[4] === 'Grocer').map((r) => r[3])).toEqual(['40']);
    });
    test('changing the partner account in Settings leaves rows already written in the sheet', async () => {
      const { s, tx, draft, partner, script } = await sheetStore();
      await share(s, tx.id, draft, partner.id);
      await s.sheetSyncNow();
      const other = await s.addAccount('Someone else', 'person', true);
      await s.updateSettings({ sheet: { mineFirst: true, personAccountId: other.id } });
      await s.sheetSyncNow();
      expect(shown(script, `mg_${tx.id}`)).toBeDefined();
    });
  });

  describe('resolving flags', () => {
    async function flagged(kind: SheetFlag['kind']) {
      const env = await sheetStore();
      await share(env.s, env.tx.id, env.draft, env.partner.id);
      await env.s.applyEdits([{ table: 'sheetRows', id: `mg_${env.tx.id}`, patch: { pushed: 'old', wrote: 'meant' } as Partial<Row> }], 'setup');
      const sheet = { row: 3, id: `mg_${env.tx.id}`, year: '2026', carryOver: false, date: '2026-12-03', mine: 2899, theirs: 0, percent: 50, where: 'Grocer', what: '', hash: 'sheethash', shown: [] as string[] };
      env.s.sheetFlags = kind === 'changedInSheet'
        ? [{ kind, rowId: sheet.id, transactionId: env.tx.id, sheet, magpie: [] }]
        : [{ kind: 'vanished', rowId: sheet.id, transactionId: env.tx.id }];
      undoStack.clear();
      return { ...env, sheet };
    }
    test('keepMagpieVersion records the sheet row as pushed, undoably', async () => {
      const { s, tx } = await flagged('changedInSheet');
      await s.keepMagpieVersion(`mg_${tx.id}`);
      expect(linkOf(s, `mg_${tx.id}`)!.pushed).toBe('sheethash');
      // Forgetting what was written makes the next cycle write Magpie's cells over the sheet's.
      expect(linkOf(s, `mg_${tx.id}`)!.wrote).toBeUndefined();
      await undoStack.undo();
      expect(linkOf(s, `mg_${tx.id}`)!.pushed).toBe('old');
    });
    test('useSheetPercent takes the sheet percent, re-derives the split, and records pushed in one entry', async () => {
      const { s, tx, partner } = await flagged('changedInSheet');
      await s.useSheetPercent(`mg_${tx.id}`);
      const t = s.state.transactions.find((x) => x.id === tx.id)!;
      expect(t.shared).toEqual({ accountId: partner.id, percent: 50, total: 2899 });
      // 2899 at 50%: the user's 1449.5 rounds to 1450, the partner takes the 1449 left.
      expect(t.lines.find((l) => l.transferAccountId === partner.id)!.amount).toBe(-1449);
      expect(linkOf(s, `mg_${tx.id}`)!.pushed).toBe('sheethash');
      expect(undoStack.entries).toHaveLength(1);
    });
    test('useSheetReceipt takes the date, total and percent the sheet shows for a purchase she paid, in one entry', async () => {
      const { s, partner } = await sheetStore(false);
      const t = await s.addTransaction({ ...emptyDraft(partner.id, '2026-12-05'), outflow: 1884, receipt: { total: 2899, percent: 35 } }, 'Grocer');
      await s.applyEdits([{ table: 'sheetRows', id: `mg_${t.id}`, create: { year: '2026', owner: 'magpie', transactionId: t.id, personAccountId: partner.id, pushed: 'old', wrote: 'meant' } as Omit<Row, keyof Row> }], 'setup');
      const sheet = { row: 3, id: `mg_${t.id}`, year: '2026', carryOver: false, date: '2026-12-06', mine: 0, theirs: 4000, percent: 50, where: 'Grocer', what: '', hash: 'sheethash', shown: [] as string[] };
      s.sheetFlags = [{ kind: 'changedInSheet', rowId: sheet.id, transactionId: t.id, sheet, magpie: [] }];
      undoStack.clear();
      await s.useSheetReceipt(sheet.id);
      const after = s.state.transactions.find((x) => x.id === t.id)!;
      expect(after).toMatchObject({ date: '2026-12-06', amount: -2000, receipt: { total: 4000, percent: 50 } });
      expect(after.lines).toEqual([{ amount: -2000, memo: '' }]);
      expect(linkOf(s, sheet.id)!.pushed).toBe('sheethash');
      expect(undoStack.entries).toHaveLength(1);
    });
    test('the sheet\'s percent and numbers keep a row\'s tax, scaled to the new share', async () => {
      const { s, tx } = await flagged('changedInSheet');
      const own = () => s.state.transactions.find((x) => x.id === tx.id)!.lines.find((l) => !l.transferAccountId)!;
      const lines = s.transactionsSnap.find((x) => x.id === tx.id)!.lines.map((l) => ({ ...l }));
      const share = own().amount;
      lines[lines.findIndex((l) => !l.transferAccountId)]!.tax = { gst: Math.abs(share), pst: 0 };
      await s.applyEdits([{ table: 'transactions', id: tx.id, patch: { lines } as Partial<Row> }], 'setup');
      await s.useSheetPercent(`mg_${tx.id}`);
      // All of the line was tax, so after the re-split all of the new share still is.
      expect(own().tax).toEqual({ gst: Math.abs(own().amount), pst: 0 });

      const { s: s2, partner } = await sheetStore(false);
      const t = await s2.addTransaction({ ...emptyDraft(partner.id, '2026-12-05'), outflow: 1884, receipt: { total: 2899, percent: 35 }, tax: { gst: 94, pst: 0 } }, 'Grocer');
      await s2.applyEdits([{ table: 'sheetRows', id: `mg_${t.id}`, create: { year: '2026', owner: 'magpie', transactionId: t.id, personAccountId: partner.id, pushed: 'old', wrote: 'meant' } as Omit<Row, keyof Row> }], 'setup');
      const sheet = { row: 3, id: `mg_${t.id}`, year: '2026', carryOver: false, date: '2026-12-06', mine: 0, theirs: 4000, percent: 50, where: 'Grocer', what: '', hash: 'sheethash', shown: [] as string[] };
      s2.sheetFlags = [{ kind: 'changedInSheet', rowId: sheet.id, transactionId: t.id, sheet, magpie: [] }];
      await s2.useSheetReceipt(sheet.id);
      // 94 on 1884, moved to 2000: 100.
      expect(s2.state.transactions.find((x) => x.id === t.id)!.lines[0]!.tax).toEqual({ gst: 100, pst: 0 });
    });
    test('writeBackVanished clears pushed so the next cycle writes the row again', async () => {
      const { s, tx } = await flagged('vanished');
      await s.writeBackVanished(`mg_${tx.id}`);
      expect(linkOf(s, `mg_${tx.id}`)!.pushed).toBeUndefined();
    });
  });

  test('resolvePartnerDeleted tombstones the link, and the transaction when asked, in one entry', async () => {
    const { s, partner } = await sheetStore();
    const ptx = await s.addTransaction({ ...emptyDraft(partner.id, '2026-12-05'), outflow: 3900 });
    await s.applyEdits([{ table: 'sheetRows', id: 'sh_p', create: { year: '2026', owner: 'sheet', transactionId: ptx.id, seen: 'h' } as Omit<Row, keyof Row> }], 'setup');
    undoStack.clear();
    await s.resolvePartnerDeleted('sh_p', true);
    expect(linkOf(s, 'sh_p')).toBeUndefined();
    expect(s.state.transactions.find((t) => t.id === ptx.id)).toBeUndefined();
    expect(undoStack.entries).toHaveLength(1);
    await undoStack.undo();
    expect(linkOf(s, 'sh_p')).toBeDefined();
    await s.resolvePartnerDeleted('sh_p', false);
    expect(linkOf(s, 'sh_p')).toBeUndefined();
    expect(s.state.transactions.find((t) => t.id === ptx.id)).toBeDefined();
  });

  test('mergeReceipt onto a partner row from the sheet takes the share of the new total, the typed split and memo, and marks the row to update, in one undo entry', async () => {
    const { s, partner } = await sheetStore(false);
    const ptx = await s.addTransaction({ ...emptyDraft(partner.id, '2026-12-05'), outflow: 3900 }, 'Pet Store');
    await s.applyEdits([{ table: 'sheetRows', id: 'sh_p', create: { year: '2026', owner: 'sheet', transactionId: ptx.id, seen: 'h' } as Omit<Row, keyof Row> }], 'setup');
    undoStack.clear();
    const draft: TxDraft = { ...emptyDraft(partner.id, '2026-12-07'), memo: 'Food and treats', outflow: 4000, split: true, lines: [
      { target: { type: 'category', categoryId: 'cat_groc' }, amount: -3000, memo: '' },
      { target: { type: 'category', categoryId: 'cat_util' }, amount: -1000, memo: 'treats' },
    ] };
    await s.mergeReceipt(ptx.id, draft, 'Pet Shop', { total: 8000, percent: 50 });
    const t = s.state.transactions.find((x) => x.id === ptx.id)!;
    // The date is the sheet's: the partner's row keeps it.
    expect(t).toMatchObject({ date: '2026-12-05', amount: -4000, memo: 'Food and treats', status: 'ok' });
    expect(t.lines.map((l) => [l.categoryId, l.amount, l.memo])).toEqual([['cat_groc', -3000, ''], ['cat_util', -1000, 'treats']]);
    expect(s.state.payees.find((p) => p.id === t.payeeId)!.name).toBe('Pet Shop');
    expect(linkOf(s, 'sh_p')!.want).toEqual({ total: 8000, percent: 50 });
    expect(t.receipt).toEqual({ total: 8000, percent: 50 });
    expect(undoStack.entries).toHaveLength(1);
    await undoStack.undo();
    expect(s.state.transactions.find((x) => x.id === ptx.id)!.amount).toBe(-3900);
    expect(linkOf(s, 'sh_p')!.want).toBeUndefined();
  });

  test('a row added from a receipt a person paid keeps the receipt total and their percent', async () => {
    const { s, partner } = await sheetStore(false);
    const t = await s.addTransaction({ ...emptyDraft(partner.id, '2026-12-05'), outflow: 1684, receipt: { total: 4210, percent: 60 } }, 'Bakery');
    expect(s.state.transactions.find((x) => x.id === t.id)!.receipt).toEqual({ total: 4210, percent: 60 });
  });

  test('editing a row with a receipt: the outflow must be the share of it, and clearing the receipt removes it', async () => {
    const { s, partner } = await sheetStore(false);
    const t = await s.addTransaction({ ...emptyDraft(partner.id, '2026-12-05'), outflow: 4000, receipt: { total: 8000, percent: 50 } }, 'Bakery');
    const draft = draftFromTransaction(s.state.transactions.find((x) => x.id === t.id)!);
    await expect(s.updateTransaction(t.id, { ...draft, outflow: 4500, receipt: { total: 8000, percent: 50 } }, 'Bakery'))
      .rejects.toThrow('Your share of $80.00 at their 50% is $40.00, but the outflow says $45.00. Fix the outflow, or clear the receipt total.');
    // An edit that does not touch the receipt keeps it.
    await s.updateTransaction(t.id, { ...draft, memo: 'cake' }, 'Bakery');
    expect(s.state.transactions.find((x) => x.id === t.id)!.receipt).toEqual({ total: 8000, percent: 50 });
    await s.updateTransaction(t.id, { ...draft, outflow: 4500, receipt: null }, 'Bakery');
    const after = s.state.transactions.find((x) => x.id === t.id)!;
    expect(after.receipt).toBeUndefined();
    expect(after.amount).toBe(-4500);
  });

  test('sharing a row a both-paid sheet claim matches keeps your share of the receipt\'s tax', async () => {
    const { s, tx, partner } = await sheetStore();
    await s.applyEdits([{ table: 'claims', id: 'kb', create: { date: '2026-12-03', total: 10000, paid: 2899, percent: 35, description: 'Grocer', status: 'open' } as Omit<Row, keyof Row> }], 'setup');
    const draft = { ...draftFromTransaction(s.transactionsSnap.find((t) => t.id === tx.id)!), tax: { gst: 500, pst: 0 } };
    await s.updateTransaction(tx.id, draft, undefined, { accountId: partner.id, percent: 35 });
    const own = s.state.transactions.find((t) => t.id === tx.id)!.lines.find((l) => !l.transferAccountId)!;
    // Your 65% of the 100.00 receipt: 65.00 and 3.25 of its 5.00 GST.
    expect(own).toMatchObject({ amount: -6500, tax: { gst: 325, pst: 0 } });
  });

  test('merging a receipt onto a partner\'s sheet row scales the row\'s tax to the new share', async () => {
    const { s, partner } = await sheetStore(false);
    const ptx = await s.addTransaction({ ...emptyDraft(partner.id, '2026-12-05'), outflow: 3900, tax: { gst: 195, pst: 0 } }, 'Pet Store');
    await s.applyEdits([{ table: 'sheetRows', id: 'sh_p', create: { year: '2026', owner: 'sheet', transactionId: ptx.id, seen: 'h' } as Omit<Row, keyof Row> }], 'setup');
    await s.mergeReceipt(ptx.id, emptyDraft(partner.id, '2026-12-05'), '', { total: 8000, percent: 25 });
    // 195 on 3900, moved to the share of 6000: 300.
    expect(s.state.transactions.find((x) => x.id === ptx.id)!.lines[0]).toMatchObject({ amount: -6000, tax: { gst: 300, pst: 0 } });
  });

  test('mergeReceipt onto a partner row: the amount is the share of the total, and a different typed amount is refused', async () => {
    const { s, partner } = await sheetStore(false);
    const ptx = await s.addTransaction({ ...emptyDraft(partner.id, '2026-12-05'), outflow: 3900 }, 'Pet Store');
    await s.applyEdits([{ table: 'sheetRows', id: 'sh_p', create: { year: '2026', owner: 'sheet', transactionId: ptx.id, seen: 'h' } as Omit<Row, keyof Row> }], 'setup');
    const draft = emptyDraft(partner.id, '2026-12-05');
    await expect(s.mergeReceipt(ptx.id, { ...draft, outflow: 4500 }, '', { total: 8000, percent: 50 }))
      .rejects.toThrow('Your share of $80.00 at their 50% is -$40.00, but the outflow says -$45.00. Clear the outflow or fix it.');
    // No amount typed: the share is worked out from the total.
    await s.mergeReceipt(ptx.id, draft, '', { total: 8000, percent: 25 });
    expect(s.state.transactions.find((x) => x.id === ptx.id)!.amount).toBe(-6000);
  });

  test('undoing a merge after the sheet took it puts back what Magpie last read, so the sheet\'s numbers return as a change to review', async () => {
    const { s, partner } = await sheetStore(false);
    const ptx = await s.addTransaction({ ...emptyDraft(partner.id, '2026-12-05'), outflow: 3900 }, 'Pet Store');
    await s.applyEdits([{ table: 'sheetRows', id: 'sh_p', create: { year: '2026', owner: 'sheet', transactionId: ptx.id, seen: 'h' } as Omit<Row, keyof Row> }], 'setup');
    await s.mergeReceipt(ptx.id, { ...emptyDraft(partner.id, '2026-12-05'), outflow: 4000 }, '', { total: 8000, percent: 50 });
    const mergeEntry = undoStack.latest!;
    // What the sheet sync does once the row shows the merge.
    await s.applyEdits([{ table: 'sheetRows', id: 'sh_p', patch: { seen: 'h2', want: undefined } as Partial<Row> }], 'sheet');
    await undoStack.undoEntry(mergeEntry.id);
    expect(linkOf(s, 'sh_p')).toMatchObject({ seen: 'h' });
    expect(s.state.transactions.find((x) => x.id === ptx.id)!.amount).toBe(-3900);
  });

  test('mergeReceipt onto any other row keeps its amount and date, fills in what was typed, and refuses a different total', async () => {
    const { s, card } = await sheetStore(false);
    const row = await s.addTransaction({ ...emptyDraft(card.id, '2026-03-10'), outflow: 4210 }, 'Grocer');
    const base = emptyDraft(card.id, '2026-03-11');
    await expect(s.mergeReceipt(row.id, { ...base, outflow: 5000 }, '', null))
      .rejects.toThrow('This row is -$42.10 and you entered -$50.00. Make them match, or choose Already entered.');
    // Nothing but a memo typed: the row keeps its lines.
    await s.mergeReceipt(row.id, { ...base, memo: 'Week shop' }, '', null);
    expect(s.state.transactions.find((x) => x.id === row.id)).toMatchObject({ date: '2026-03-10', amount: -4210, memo: 'Week shop' });
    await s.mergeReceipt(row.id, { ...base, outflow: 4210, target: { type: 'category', categoryId: 'cat_util' } }, '', null);
    const t = s.state.transactions.find((x) => x.id === row.id)!;
    expect(t).toMatchObject({ date: '2026-03-10', amount: -4210, memo: 'Week shop', status: 'ok' });
    expect(t.lines).toEqual([{ amount: -4210, memo: '', categoryId: 'cat_util' }]);
    expect(s.state.payees.find((p) => p.id === t.payeeId)!.name).toBe('Grocer');
  });

  test('unshareTransaction folds the split back into one line on its category, in one undo entry', async () => {
    const { s, tx, draft, partner } = await sheetStore();
    await s.updateTransaction(tx.id, { ...draftFromTransaction(s.transactionsSnap.find((t) => t.id === tx.id)!), target: { type: 'category', categoryId: 'cat_x' } }, undefined, { accountId: partner.id, percent: 35 });
    void draft;
    undoStack.clear();
    await s.unshareTransaction(tx.id);
    const t = s.state.transactions.find((x) => x.id === tx.id)!;
    expect(t.shared).toBeUndefined();
    expect($snap(t.lines)).toEqual([{ amount: -2899, memo: '', categoryId: 'cat_x' }]);
    expect(undoStack.entries).toHaveLength(1);
  });

  test('canEditShare is false for a both-paid sheet row and true otherwise', async () => {
    const { s, tx, partner } = await sheetStore();
    expect(s.canEditShare(tx.id)).toBe(true);
    await s.applyEdits([
      { table: 'claims', id: 'k2', create: { date: '2026-12-03', total: 5000, paid: 2899, percent: 50, description: 'Grocer', status: 'applied', transactionId: tx.id } as Omit<Row, keyof Row> },
      { table: 'sheetRows', id: 'sh_b', create: { year: '2026', owner: 'sheet', claimId: 'k2', seen: 'h' } as Omit<Row, keyof Row> },
      { table: 'transactions', id: tx.id, patch: { shared: { accountId: partner.id, percent: 50, total: 5000 } } as Partial<Row> },
    ], 'setup');
    expect(s.canEditShare(tx.id)).toBe(false);
  });

  test('disconnectSheet clears the device entry and stops the engine', async () => {
    const { s } = await sheetStore();
    expect(s.sheetConnected).toBe(true);
    await s.disconnectSheet();
    expect(s.sheetStatus).toBe('disabled');
    expect(s.sheetConnected).toBe(false);
    const again = new AppStore();
    await again.init(s.dbName);
    expect(again.sheetConnected).toBe(false);
  });

  test('a link saved on this device starts the engine at init', async () => {
    const { s, script } = await sheetStore();
    const again = new AppStore();
    again.sheetClientFactory = () => script.client;
    await again.init(s.dbName);
    expect(again.sheetConnected).toBe(true);
    await again.disconnectSheet();
  });

  test('connectSheet refuses a wrong secret and saves nothing', async () => {
    const { s } = await sheetStore(false);
    s.sheetClientFactory = () => fakeScript({ secret: 'nope' }).client;
    await expect(s.connectSheet({ url: 'https://script.example/exec', secret: 'x' })).rejects.toThrow(/secret/);
    expect(s.sheetConnected).toBe(false);
  });
});

const $snap = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

// Type-only use so the import is not flagged unused when a test above changes.
export type _SheetRowLink = SheetRowLink;

describe('AppStore: tax survives every rebuild', () => {
  async function seeded(): Promise<AppStore> {
    const s = await fresh();
    await s.loadSeed();
    undoStack.clear();
    return s;
  }
  const line = (s: AppStore, id: string, i = 0) => s.state.transactions.find((t) => t.id === id)!.lines[i]!;
  async function taxOn(s: AppStore, id: string, tax: { gst: number; pst: number }) {
    const t = s.transactionsSnap.find((x) => x.id === id)!;
    await s.applyEdits([{ table: 'transactions', id, patch: { lines: [{ ...t.lines[0]!, tax }, ...t.lines.slice(1)] } as Partial<Row> }], 'setup');
  }

  test('confirming a new row keeps its tax', async () => {
    const s = await seeded();
    await taxOn(s, 'seed_t14', { gst: 200, pst: 240 });
    await s.confirmTransaction('seed_t14', { type: 'category', categoryId: 'cat_fun' });
    expect(line(s, 'seed_t14')).toMatchObject({ categoryId: 'cat_fun', tax: { gst: 200, pst: 240 } });
  });
  test('changing many rows\' category keeps each row\'s tax', async () => {
    const s = await seeded();
    const rent = s.state.transactions.filter((t) => t.payeeId === 'pay_landlord').map((t) => t.id);
    await taxOn(s, rent[0]!, { gst: 100, pst: 0 });
    await s.retargetAll(rent, { type: 'category', categoryId: 'cat_fun' });
    expect(line(s, rent[0]!)).toMatchObject({ categoryId: 'cat_fun', tax: { gst: 100, pst: 0 } });
  });
  test('saving a shared row stores your share of the receipt\'s tax; un-sharing scales it back', async () => {
    const s = await seeded();
    const person = await s.addAccount('Roomie', 'person', true);
    const t = await s.addTransaction({ ...emptyDraft('acc_chq', '2026-09-03'), outflow: 10000, target: { type: 'category', categoryId: 'cat_groc' }, tax: { gst: 500, pst: 700 } }, 'Shop', { accountId: person.id, percent: 40 });
    expect(line(s, t.id)).toMatchObject({ amount: -6000, tax: { gst: 300, pst: 420 } });
    expect(line(s, t.id, 1).tax).toBeUndefined();
    await s.unshareTransaction(t.id);
    expect(line(s, t.id)).toMatchObject({ amount: -10000, tax: { gst: 500, pst: 700 } });
  });
  test('applying a claim keeps the row\'s tax, scaled to your share', async () => {
    const s = await seeded();
    const person = await s.addAccount('Roomie', 'person', true);
    await taxOn(s, 'seed_t13', { gst: 600, pst: 0 });
    await s.commitEdits([{ table: 'claims', id: 'k1', create: { date: '2026-09-03', total: 20000, paid: 12345, percent: 50, description: 'Grocer', status: 'open' } }], 'claim');
    await s.applyClaim('k1', 'seed_t13', person.id);
    // The row's tax is the receipt's: 600 on the 20000 both paid, your share 10000 of it: 300.
    expect(line(s, 'seed_t13')).toMatchObject({ amount: -10000, tax: { gst: 300, pst: 0 } });
  });
  test('a tax typed onto a shared row in quick add goes on your line, scaled from the receipt; a row split across categories refuses it', async () => {
    const s = await seeded();
    const person = await s.addAccount('Roomie', 'person', true);
    const t = await s.addTransaction({ ...emptyDraft('acc_chq', '2026-12-01'), outflow: 10000, target: { type: 'category', categoryId: 'cat_groc' } }, 'Shop', { accountId: person.id, percent: 40 });
    await s.mergeReceipt(t.id, { ...emptyDraft('acc_chq', '2026-12-01'), tax: { gst: 500, pst: 0 } }, '', null);
    expect(line(s, t.id)).toMatchObject({ amount: -6000, tax: { gst: 300, pst: 0 } });
    const split = await s.addTransaction({ ...emptyDraft('acc_chq', '2026-12-02'), outflow: 3000, split: true, lines: [
      { target: { type: 'category', categoryId: 'cat_groc' }, amount: -1000, memo: '' },
      { target: { type: 'category', categoryId: 'cat_fun' }, amount: -2000, memo: '' },
    ] }, 'Shop');
    await expect(s.mergeReceipt(split.id, { ...emptyDraft('acc_chq', '2026-12-02'), tax: { gst: 100, pst: 0 } }, '', null))
      .rejects.toThrow('This row is split across categories. Open it to put the tax on its lines.');
  });
  test('merging a receipt keeps the row\'s tax, and a typed tax replaces it', async () => {
    const s = await seeded();
    const t = await s.addTransaction({ ...emptyDraft('acc_chq', '2026-12-01'), outflow: 500, target: { type: 'category', categoryId: 'cat_groc' }, tax: { gst: 25, pst: 30 } }, 'Shop');
    await s.mergeReceipt(t.id, { ...emptyDraft('acc_chq', '2026-12-01'), memo: 'kept', outflow: 500 }, '', null);
    expect(line(s, t.id).tax).toEqual({ gst: 25, pst: 30 });
    await s.mergeReceipt(t.id, { ...emptyDraft('acc_chq', '2026-12-01'), outflow: 500, target: { type: 'category', categoryId: 'cat_fun' }, tax: { gst: 20, pst: 0 } }, '', null);
    expect(line(s, t.id)).toMatchObject({ categoryId: 'cat_fun', tax: { gst: 20, pst: 0 } });
  });
});

describe('AppStore: payee on several rows', () => {
  async function seeded(): Promise<AppStore> {
    const s = await fresh();
    await s.loadSeed();
    undoStack.clear();
    return s;
  }
  const payeeOf = (s: AppStore, id: string) => s.state.payees.find((p) => p.id === s.state.transactions.find((t) => t.id === id)!.payeeId)?.name;
  const rowsOf = (s: AppStore, payeeId: string) => s.state.transactions.filter((t) => t.payeeId === payeeId).map((t) => t.id);

  test('setPayeeAll merges each old payee into the typed one, once, as one undo step', async () => {
    const s = await seeded();
    const grocer = rowsOf(s, 'pay_grocer'), arcade = rowsOf(s, 'pay_arcade');
    const result = await s.setPayeeAll([grocer[0]!, grocer[1]!, arcade[0]!], 'Power Co');
    expect(result).toEqual({ changed: 3, moved: grocer.length + arcade.length - 3 });
    for (const id of [...grocer, ...arcade]) expect(payeeOf(s, id)).toBe('Power Co');
    expect(s.state.payees.some((p) => p.id === 'pay_grocer' || p.id === 'pay_arcade')).toBe(false);
    expect(s.state.payees.find((p) => p.id === 'pay_power')!.aliases).toEqual(expect.arrayContaining(['grocer', 'arcade']));
    expect(undoStack.entries.map((e) => e.label)).toEqual(['set the payee of 3 rows']);
    await undoStack.undo();
    for (const id of grocer) expect(payeeOf(s, id)).toBe('Grocer');
    expect(payeeOf(s, arcade[0]!)).toBe('Arcade');
    expect(s.state.payees.find((p) => p.id === 'pay_power')!.aliases).toEqual([]);
  });
  test('a new name is created and the old payees fold into it; a row with no payee just takes it', async () => {
    const s = await seeded();
    const none = await s.addTransaction({ ...emptyDraft('acc_chq', '2026-12-01'), outflow: 100 }, '');
    const arcade = rowsOf(s, 'pay_arcade');
    await s.setPayeeAll([arcade[0]!, none.id], 'Games Hall');
    expect(payeeOf(s, arcade[0]!)).toBe('Games Hall');
    expect(payeeOf(s, none.id)).toBe('Games Hall');
    expect(s.state.payees.find((p) => p.name === 'Games Hall')!.aliases).toEqual(['arcade']);
  });
  test('a row already on the typed payee stays, and its payee is not merged into itself', async () => {
    const s = await seeded();
    const grocer = rowsOf(s, 'pay_grocer');
    expect(await s.setPayeeAll([grocer[0]!], 'grocer')).toEqual({ changed: 0, moved: 0 });
    expect(s.state.payees.some((p) => p.id === 'pay_grocer')).toBe(true);
  });
  test('payeeAllPreview counts the rows that change, the payees merged away and what they take along', async () => {
    const s = await seeded();
    const grocer = rowsOf(s, 'pay_grocer'), arcade = rowsOf(s, 'pay_arcade');
    expect(s.payeeAllPreview([grocer[0]!, arcade[0]!], 'Power Co')).toEqual({ changed: 2, oldPayees: 2, alsoMoves: grocer.length - 1 + arcade.length - 1 });
    expect(s.payeeAllPreview([grocer[0]!], 'Grocer')).toEqual({ changed: 0, oldPayees: 0, alsoMoves: 0 });
    expect(s.payeeAllPreview([grocer[0]!], ' ')).toEqual({ changed: 0, oldPayees: 0, alsoMoves: 0 });
  });
  test('a blank name is refused', async () => {
    const s = await seeded();
    await expect(s.setPayeeAll([rowsOf(s, 'pay_grocer')[0]!], '  ')).rejects.toThrow('Type a payee');
  });
});

describe('AppStore: the expense report', () => {
  test('markReported stamps each transaction once and undo clears it', async () => {
    const s = await fresh();
    await s.loadSeed();
    undoStack.clear();
    await s.markReported(['seed_t13', 'seed_t14', 'seed_t13'], '2026-11-26');
    expect(s.state.transactions.find((t) => t.id === 'seed_t13')!.reportedOn).toBe('2026-11-26');
    expect(s.state.transactions.find((t) => t.id === 'seed_t14')!.reportedOn).toBe('2026-11-26');
    expect(s.state.transactions.find((t) => t.id === 'seed_t15')!.reportedOn).toBeUndefined();
    expect(undoStack.entries.map((e) => e.label)).toEqual(['mark 2 rows reported']);
    await undoStack.undo();
    expect(s.state.transactions.find((t) => t.id === 'seed_t13')!.reportedOn).toBeUndefined();
  });
});

describe('AppStore: photos', () => {
  /** The store's repo, private to it, read here to check what reached the disk. */
  const repoOf = (s: AppStore) => (s as unknown as { repo: import('../storage/repo').Repo }).repo;
  const kept = (n: number) => ({ data: new Uint8Array([0xff, 0xd8, n, n, n]), width: 1200 + n, height: 1600 });
  async function seeded(): Promise<AppStore> {
    const s = await fresh();
    await s.loadSeed();
    undoStack.clear();
    return s;
  }
  const groceries = (date: string, outflow = 500) =>
    ({ ...emptyDraft('acc_chq', date), outflow, target: { type: 'category' as const, categoryId: 'cat_groc' } });

  test('the inbox: photos added in one undo step, oldest first, data on the device, no transaction\'s photos', async () => {
    const s = await seeded();
    await s.addInboxPhotos([kept(1), kept(2)]);
    const inbox = s.inboxPhotos;
    expect(inbox.map((p) => [p.kind, p.transactionId, p.width])).toEqual([['inbox', undefined, 1201], ['inbox', undefined, 1202]]);
    expect([...(await repoOf(s).getPhotoData(inbox[1]!.id))!]).toEqual([0xff, 0xd8, 2, 2, 2]);
    expect(undoStack.entries.map((e) => e.label)).toEqual(['add 2 photos to the inbox']);
    await undoStack.undo();
    expect(s.inboxPhotos).toEqual([]);
  });

  test('an inbox photo leaves the inbox attached to a row or deleted, outside the undo stack, and comes back as it was', async () => {
    const s = await seeded();
    const tx = await s.addTransaction(groceries('2026-12-01'), 'Corner Grocer');
    await s.addInboxPhotos([kept(1), kept(2)]);
    undoStack.clear();
    const [a, b] = s.inboxPhotos;
    const added = [a!.addedAt, b!.addedAt];
    // Attached a minute after it was taken, so a lasting attach time would show.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(added[1]! + 60_000);
    const priorA = await s.inboxDone(a!.id, tx.id);
    const priorB = await s.inboxDone(b!.id);
    clock.mockRestore();
    expect(undoStack.entries).toEqual([]);
    expect(s.inboxPhotos).toEqual([]);
    expect(s.photosOf(tx.id).map((p) => [p.id, p.kind])).toEqual([[a!.id, 'receipt']]);
    expect(s.state.photos.some((p) => p.id === b!.id && !p.deleted)).toBe(false);
    await s.inboxBack(a!.id, priorA!);
    await s.inboxBack(b!.id, priorB!);
    expect(s.photosOf(tx.id)).toEqual([]);
    // Back where they were in the inbox: the attach time does not stick.
    expect(s.inboxPhotos.map((p) => [p.id, p.addedAt])).toEqual([[a!.id, added[0]], [b!.id, added[1]]]);
  });

  test('an inbox photo removed on another device is not attached, and undo does not bring it back', async () => {
    const s = await seeded();
    const tx = await s.addTransaction(groceries('2026-12-01'), 'Corner Grocer');
    await s.addInboxPhotos([kept(1)]);
    const id = s.inboxPhotos[0]!.id;
    await s.removeInboxPhoto(id);
    undoStack.clear();
    expect(await s.inboxDone(id, tx.id)).toBeNull();
    expect(s.photosOf(tx.id)).toEqual([]);
    expect(s.inboxPhotos).toEqual([]);
  });

  test('removing an inbox photo is undoable', async () => {
    const s = await seeded();
    await s.addInboxPhotos([kept(1)]);
    undoStack.clear();
    await s.removeInboxPhoto(s.inboxPhotos[0]!.id);
    expect(s.inboxPhotos).toEqual([]);
    expect(await undoStack.undo()).toBe('remove a photo from the inbox');
    expect(s.inboxPhotos).toHaveLength(1);
  });

  test('attaching two photos keeps their data and rows; one undo removes both rows', async () => {
    const s = await seeded();
    const tx = await s.addTransaction(groceries('2026-12-01'), 'Corner Grocer');
    await s.attachPhotos(tx.id, [kept(1), kept(2)]);
    const photos = s.photosOf(tx.id);
    expect(photos.map((p) => [p.width, p.height, p.bytes, p.kind])).toEqual([[1201, 1600, 5, 'receipt'], [1202, 1600, 5, 'receipt']]);
    expect([...(await repoOf(s).getPhotoData(photos[0]!.id))!]).toEqual([0xff, 0xd8, 1, 1, 1]);
    expect(await undoStack.undo()).toBe('attach 2 photos');
    expect(s.photosOf(tx.id)).toEqual([]);
    expect(s.state.transactions.some((t) => t.id === tx.id)).toBe(true);
  });

  test('deleting a transaction deletes its photos, and one undo brings both back', async () => {
    const s = await seeded();
    const tx = await s.addTransaction(groceries('2026-12-01'), 'Corner Grocer');
    const other = await s.addTransaction(groceries('2026-12-02'), 'Corner Grocer');
    await s.attachPhotos(tx.id, [kept(1)]);
    await s.attachPhotos(other.id, [kept(2)]);
    await s.deleteTransaction(tx.id);
    expect(s.state.photos.map((p) => p.transactionId)).toEqual([other.id]);
    const disk = await repoOf(s).allRows('photos');
    expect(disk.filter((r) => r.deleted)).toHaveLength(1);
    await undoStack.undo();
    expect(s.photosOf(tx.id)).toHaveLength(1);
    expect(s.photosOf(other.id)).toHaveLength(1);
  });

  test('deleting several transactions deletes each one\'s photos', async () => {
    const s = await seeded();
    const a = await s.addTransaction(groceries('2026-12-01'), 'Corner Grocer');
    const b = await s.addTransaction(groceries('2026-12-02'), 'Corner Grocer');
    const c = await s.addTransaction(groceries('2026-12-03'), 'Corner Grocer');
    for (const [i, t] of [a, b, c].entries()) await s.attachPhotos(t.id, [kept(i)]);
    await s.deleteTransactions([a.id, b.id]);
    expect(s.state.photos.map((p) => p.transactionId)).toEqual([c.id]);
    await undoStack.undo();
    expect(s.state.photos).toHaveLength(3);
  });

  test('joining two rows into a transfer moves the deleted twin\'s photos to the row that stays', async () => {
    const s = await seeded();
    const keep = await s.addTransaction({ ...emptyDraft('acc_chq', '2026-12-01'), outflow: 5000 }, 'Card payment');
    const twin = await s.addTransaction({ ...emptyDraft('acc_card', '2026-12-02'), inflow: 5000 }, 'Payment received');
    await s.attachPhotos(keep.id, [kept(1)]);
    await s.attachPhotos(twin.id, [kept(2)]);
    await s.joinTransfer(keep.id, twin.id);
    expect(s.state.transactions.some((t) => t.id === twin.id)).toBe(false);
    expect(s.photosOf(keep.id).map((p) => p.width)).toEqual([1201, 1202]);
    await undoStack.undo();
    expect(s.photosOf(twin.id).map((p) => p.width)).toEqual([1202]);
  });

  test('a photo added with a new row or a merge goes in the same undo entry', async () => {
    const s = await seeded();
    const tx = await s.addTransaction(groceries('2026-12-01'), 'Corner Grocer', undefined, undefined, [kept(1)]);
    expect(s.photosOf(tx.id)).toHaveLength(1);
    expect(await undoStack.undo()).toBe('add transaction');
    expect(s.state.photos).toEqual([]);

    const bank = await s.addTransaction(groceries('2026-12-05'), 'Paper Shop');
    await s.mergeReceipt(bank.id, groceries('2026-12-05'), '', null, { photos: [kept(3)] });
    expect(s.photosOf(bank.id).map((p) => p.width)).toEqual([1203]);
    await undoStack.undo();
    expect(s.photosOf(bank.id)).toEqual([]);
    expect(s.state.transactions.some((t) => t.id === bank.id)).toBe(true);
  });

  test('a merge or new row without photos attaches none', async () => {
    const s = await seeded();
    const tx = await s.addTransaction(groceries('2026-12-01'), 'Corner Grocer');
    await s.mergeReceipt(tx.id, groceries('2026-12-01'), '', null, {});
    expect(s.state.photos).toEqual([]);
  });

  test('photos for a row deleted meanwhile are not attached; a live row takes them', async () => {
    const s = await seeded();
    const gone = await s.addTransaction(groceries('2026-12-01'), 'Corner Grocer');
    const live = await s.addTransaction(groceries('2026-12-02'), 'Corner Grocer');
    await s.deleteTransaction(gone.id);
    await s.attachPhotos(gone.id, [kept(1)]);
    expect(s.state.photos).toEqual([]);
    expect(await repoOf(s).allRows('photos')).toEqual([]);
    await s.attachPhotos(live.id, [kept(2)]);
    expect(s.photosOf(live.id)).toHaveLength(1);
  });

  test('setSignature replaces the old signature, and null removes it', async () => {
    const s = await seeded();
    await s.updateSettings({ report: { heading: 'Example Org', subheading: 'Expense Report', name: 'Pat Example' } });
    await s.setSignature(kept(1));
    const first = s.state.settings.report!.signaturePhotoId!;
    expect(s.state.photos.find((p) => p.id === first)).toMatchObject({ kind: 'signature', width: 1201 });
    expect(s.state.photos.find((p) => p.id === first)!.transactionId).toBeUndefined();
    expect(await repoOf(s).getPhotoData(first)).toEqual(kept(1).data);
    await s.setSignature(kept(2));
    const second = s.state.settings.report!.signaturePhotoId!;
    expect(second).not.toBe(first);
    expect(s.state.photos.some((p) => p.id === first)).toBe(false);
    expect(s.state.photos.find((p) => p.id === second)).toMatchObject({ kind: 'signature', width: 1202 });
    expect(s.state.settings.report).toMatchObject({ heading: 'Example Org', name: 'Pat Example' });
    await s.setSignature(null);
    expect(s.state.settings.report!.signaturePhotoId).toBeUndefined();
    expect(s.state.photos.some((p) => p.id === second)).toBe(false);
    expect(s.state.settings.report).toMatchObject({ heading: 'Example Org', name: 'Pat Example' });
  });
  test('removing a photo deletes only that photo, and undo brings it back with its data', async () => {
    const s = await seeded();
    const tx = await s.addTransaction(groceries('2026-12-01'), 'Corner Grocer');
    await s.attachPhotos(tx.id, [kept(1), kept(2)]);
    const [first, second] = s.photosOf(tx.id);
    await s.removePhoto(first!.id);
    expect(s.photosOf(tx.id).map((p) => p.id)).toEqual([second!.id]);
    expect(await repoOf(s).getPhotoData(first!.id)).toBeDefined();
    expect(await undoStack.undo()).toBe('remove a photo');
    expect(s.photosOf(tx.id).map((p) => p.id)).toEqual([first!.id, second!.id]);
  });

  test('keep receipt photos is a per-category switch', async () => {
    const s = await seeded();
    await s.setKeepPhotos('cat_groc', true);
    expect(s.state.categories.find((c) => c.id === 'cat_groc')!.keepPhotos).toBe(true);
    expect(s.state.categories.find((c) => c.id === 'cat_fun')!.keepPhotos).toBeUndefined();
    await s.setKeepPhotos('cat_groc', false);
    expect(s.state.categories.find((c) => c.id === 'cat_groc')!.keepPhotos).toBe(false);
  });
});

describe('AppStore: photo data', () => {
  const kept = { data: new Uint8Array([0xff, 0xd8, 5]), width: 10, height: 20 };
  async function seeded(name = 'a'): Promise<AppStore> {
    const s = new AppStore();
    await s.init(`photo-data-${name}-${++n}-${Date.now()}`);
    s.syncDebounceMs = 1;
    return s;
  }

  test('a photo attached here reads from this device; without sync another is unavailable', async () => {
    const s = await seeded();
    await s.loadSeed();
    const tx = s.state.transactions[0]!;
    await s.attachPhotos(tx.id, [kept]);
    const id = s.photosOf(tx.id)[0]!.id;
    expect(await s.photoData(id)).toEqual({ ok: true, data: kept.data });
    expect(await s.photoData('elsewhere')).toEqual({ ok: false, reason: 'unavailable' });
  });

  test('a photo attached on another device downloads once and stays; one not uploaded yet is not synced', async () => {
    const client = new FakeClient();
    const a = await seeded('a');
    a.clientFactory = () => client;
    await a.loadSeed();
    await a.connectSync({ owner: 'o', repo: 'magpie-data', token: 'tok' });
    const tx = a.state.transactions[0]!;
    await a.attachPhotos(tx.id, [kept]);
    await a.syncNow();
    const id = a.photosOf(tx.id)[0]!.id;
    expect(client.photos.bytes.has(`receipts/${id}.jpg`)).toBe(true);

    const b = await seeded('b');
    b.clientFactory = () => client;
    await b.connectSync({ owner: 'o', repo: 'magpie-data', token: 'tok' });
    expect(b.photosOf(tx.id).map((p) => p.id)).toEqual([id]);
    expect(await b.photoData(id)).toEqual({ ok: true, data: kept.data });
    const gets = client.photos.log.filter((l) => l.startsWith('get')).length;
    expect(await b.photoData(id)).toEqual({ ok: true, data: kept.data });
    expect(client.photos.log.filter((l) => l.startsWith('get')).length).toBe(gets);

    client.photos.bytes.clear();
    expect(await b.photoData('not-uploaded')).toEqual({ ok: false, reason: 'not-synced' });
    await a.disconnectSync();
    await b.disconnectSync();
  });
});
