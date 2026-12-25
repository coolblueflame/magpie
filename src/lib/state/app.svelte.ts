/**
 * The single state layer: a runes mirror of AppState. Every mutation persists
 * through the Repo first, then patches the mirror in place. Screens import
 * `app` and never touch the Repo or Dexie.
 */
import { seedData } from '../domain/seed';
import type { YnabImport } from '../domain/ynab';
import { fillPatches, type AssignmentPatch } from '../domain/goals';
import { movePatches, type MoveEnd } from '../domain/moves';
import { formatMoney } from '../domain/money';
import { shareSplit } from '../domain/shares';
import { apartAfterMerge, apartWhenKept, apartWhenParted, autoPayeeId, keptApart, normalisePayeeKey, payeeFold, payeeLastCategory, payeeUsage, similarPayees } from '../domain/payees';
import { rememberKeys } from '../domain/receiptPayee';
import { needsCategory } from '../domain/ledger';
import { draftFromTransaction, emptyDraft, fieldsFromDraft, type LineTarget, type TxDraft } from '../domain/transactions';
import { dueInterest } from '../domain/loans';
import { repaymentAlerts, repaymentYears, SHORTFALL_BATCH, type RepaymentAlert } from '../domain/repayment';
import { lowBalances, type LowBalance } from '../domain/minimum';
import { earmarkBuckets, type EarmarkResult } from '../domain/earmarks';
import { isPriced, priceAdjustments, priceRowId } from '../domain/crypto';
import { fetchCadPrices } from '../prices/coingecko';
import { accountBalances } from '../domain/ledger';
import { joinAsTransfer } from '../domain/transferPair';
import { photosFollow, photosMove, type KeptPhoto } from '../domain/photos';
import { photoPath } from '../sync/photos';
import { todayKey } from '../domain/month';
import { sharedLines } from '../domain/shares';
import { carryTax, shareReceiptTax } from '../domain/tax';
import { REPORT_DEFAULTS } from '../domain/expenseReport';
import { nanoid } from 'nanoid';
import { monthKeyOf } from '../domain/month';
import type { Account, AccountKind, Category, CategoryGroup, Cents, ClearedState, CryptoHolding, CsvProfile, EarmarkMove, IsoDate, LoanTerms, MonthKey, Payee, Photo, Row, Settings, ShareClaim, SheetRowLink, Transaction } from '../domain/types';
import { assignmentId, DEFAULT_SETTINGS } from '../domain/types';
import { openDb } from '../storage/db';
import { Repo, type AppState, type BatchOp, type Snapshot, type TableName } from '../storage/repo';
import { undoStack } from './undo.svelte';
import { INCOME_KEY, SCENARIOS_KEY, ScenarioStore } from './scenarios.svelte';
import type { Scenario } from '../domain/whatIf';
import { SyncEngine, type ClientLike, type FileCache, type SyncStatus } from '../sync/engine';
import { GithubClient, type SyncConfig } from '../sync/githubClient';
import { planClaims } from '../domain/sheet';
import { cellsHash, contentFor, type SheetFlag, type SheetLinkInput } from '../domain/sheetLink';
import { SheetLinkClient, type SheetClientLike, type SheetLinkConfig } from '../sheetlink/client';
import { scriptProblem, SheetLinkEngine, type SheetLinkStatus } from '../sheetlink/engine';

/** What connectSync needs from a client; the default is the real GithubClient, tests inject a fake. */
export type SyncClient = ClientLike & { checkAuth(): Promise<{ ok: boolean; error?: string }> };

/** localStorage key; '1' seeds an empty database at boot (e2e uses it). */
export const SEED_FLAG = 'magpie:seed';

const TABLES: TableName[] = ['accounts', 'groups', 'categories', 'assignments', 'transactions', 'payees', 'claims', 'profiles', 'history', 'sheetRows', 'photos'];

/** Shape of the JSON backup file. */
export type JsonBackup = Snapshot & { schema: 1; exportedAt: string };

/**
 * One step of an undoable batch: patch a living row, create a new one under a pre-minted id,
 * or revive a tombstoned row with new fields (a deterministic id whose row was deleted: a
 * create would be skipped because the id exists on disk). Undo of a create tombstones the
 * row; undo of a revival tombstones it with `prior` (the tombstone's own values for the
 * revived keys) restored, so undoing the deletion before it brings back what was deleted.
 */
export type Edit =
  | { table: TableName; id: string; patch: Partial<Row> }
  | { table: TableName; id: string; create: Omit<Row, keyof Row> }
  | { table: TableName; id: string; revive: Partial<Row>; prior: Partial<Row> };

/** The edit as a raw write, for the paths that skip the undo stack. */
function toBatchOp(e: Edit): BatchOp {
  if ('create' in e) return { table: e.table, id: e.id, create: e.create };
  if ('revive' in e) return { table: e.table, id: e.id, patch: { ...e.revive, deleted: false } };
  return { table: e.table, id: e.id, patch: e.patch };
}

/** What an inbox photo's row held before `inboxDone` changed it. */
export type InboxPrior = Pick<Photo, 'kind' | 'transactionId' | 'addedAt' | 'deleted'>;

export class AppStore {
  state: AppState = $state({
    accounts: [], groups: [], categories: [], assignments: [], transactions: [], payees: [], claims: [], profiles: [], history: [], sheetRows: [], photos: [],
    settings: { ...DEFAULT_SETTINGS }, settingsUpdatedAt: 0,
  });
  ready = $state(false);
  /**
   * Plain-object snapshots per table. Derived views read these instead of
   * snapshotting the whole state: a snapshot of thousands of proxied rows
   * costs real time (PB §2.13), and per-table deriveds only redo the table
   * that changed.
   */
  accountsSnap = $derived($state.snapshot(this.state.accounts));
  groupsSnap = $derived($state.snapshot(this.state.groups));
  categoriesSnap = $derived($state.snapshot(this.state.categories));
  assignmentsSnap = $derived($state.snapshot(this.state.assignments));
  transactionsSnap = $derived($state.snapshot(this.state.transactions));
  payeesSnap = $derived($state.snapshot(this.state.payees));
  claimsSnap = $derived($state.snapshot(this.state.claims));
  historySnap = $derived($state.snapshot(this.state.history));
  /** Rows and last date per payee, for ordering payees by use. */
  payeeUse = $derived(payeeUsage(this.transactionsSnap));
  /** navigator.storage.persist() outcome, surfaced in Settings. */
  persistentStorage = $state<'granted' | 'denied' | 'unsupported' | 'unknown'>('unknown');
  /** A newer build is installed and waits for a reload (set by the service worker registration). */
  updateReady = $state(false);
  currentMonth: MonthKey = monthKeyOf(new Date());
  dbName = 'magpie';
  /** Hypothetical scenarios; nothing here reads them back into the budget. */
  readonly whatIf = new ScenarioStore();
  private repo!: Repo;

  // ── sync (spec §7) ──────────────────────────────────────────────────────
  syncStatus = $state<SyncStatus>('disabled');
  syncDetail = $state('');
  lastSyncAt = $state<number | null>(null);
  /** Owner and repo for display; the token stays in the device table. */
  syncTarget = $state<{ owner: string; repo: string } | null>(null);
  /** Test seam: replaces the real GitHub client. */
  clientFactory: (cfg: SyncConfig) => SyncClient = (cfg) => new GithubClient(cfg);
  /** Test seam: the debounce after a write. */
  syncDebounceMs = 4000;
  private engine: SyncEngine | null = null;
  /** The client the running engine uses; photos another device attached download through it. */
  private syncClient: SyncClient | null = null;

  private startEngine(cfg: SyncConfig): void {
    this.engine?.dispose();
    // The engine holds the repo it was started with: after delete-all the store opens a new
    // database, and a cycle still in flight must not be able to reach it.
    const repo = this.repo;
    const client = this.clientFactory(cfg);
    const engine = new SyncEngine({
      client,
      loadLocal: () => repo.loadSnapshot(),
      saveLocal: async (snap) => { await repo.replaceAll(snap); if (this.repo === repo) await this.hydrate(); },
      loadCache: async () => (await repo.getDevice<FileCache>('fileCache')) ?? null,
      saveCache: (cache) => repo.setDevice('fileCache', cache),
      photoData: { ids: () => repo.photoDataIds(), read: (id) => repo.getPhotoData(id) },
      debounceMs: this.syncDebounceMs,
    });
    engine.onStatus = (status, detail) => {
      this.syncStatus = status;
      this.syncDetail = detail;
      if (status === 'idle') this.lastSyncAt = Date.now();
    };
    this.engine = engine;
    this.syncClient = client;
    this.syncTarget = { owner: cfg.owner, repo: cfg.repo };
    this.syncStatus = 'idle';
  }

  /** Verify the token, remember the config on this device only, and run a first cycle. */
  async connectSync(cfg: SyncConfig): Promise<void> {
    const check = await this.clientFactory(cfg).checkAuth();
    if (!check.ok) throw new Error(check.error ?? 'GitHub rejected the connection.');
    await this.repo.setDevice('syncConfig', cfg);
    this.startEngine(cfg);
    await this.engine!.syncNow();
  }

  async disconnectSync(): Promise<void> {
    this.engine?.dispose();
    this.engine = null;
    this.syncClient = null;
    await this.repo.setDevice('syncConfig', undefined);
    await this.repo.setDevice('fileCache', undefined);
    this.syncTarget = null;
    this.syncStatus = 'disabled';
    this.syncDetail = '';
  }

  syncNow(): Promise<void> {
    return this.engine?.syncNow() ?? Promise.resolve();
  }

  /** Called at the end of every write path; the engines debounce. The sheet engine's own writes do not wake it again. */
  private touched(fromSheet = false): void {
    this.engine?.requestSync();
    if (!fromSheet) this.sheetEngine?.requestSync();
  }

  // ── the shared sheet link (design D§4.4) ─────────────────────────────────
  sheetStatus = $state<SheetLinkStatus>('disabled');
  sheetDetail = $state('');
  /** What the last cycle left for the user to settle; recomputed every cycle, never stored. */
  sheetFlags = $state<SheetFlag[]>([]);
  /** A script address and secret are saved on this device and the engine runs. */
  sheetConnected = $state(false);
  lastSheetSyncAt = $state<number | null>(null);
  /** Test seam: replaces the real script client. */
  sheetClientFactory: (cfg: SheetLinkConfig) => SheetClientLike = (cfg) => new SheetLinkClient(cfg);
  /** Test seam: the debounce after a write. */
  sheetDebounceMs = 4000;
  private sheetEngine: SheetLinkEngine | null = null;

  /** Everything a cycle plans from; links come from disk so tombstoned ones count (the mirror drops them). */
  private async sheetInput(repo: Repo): Promise<Omit<SheetLinkInput, 'tabs'> | null> {
    const cfg = this.state.settings.sheet;
    if (!cfg) return null;
    const payees = this.payeesSnap;
    const categories = this.categoriesSnap;
    return {
      mineFirst: cfg.mineFirst, personAccountId: cfg.personAccountId, cutoverMonth: this.state.settings.cutoverMonth,
      transactions: this.transactionsSnap, claims: this.claimsSnap, links: (await repo.allRows('sheetRows')) as SheetRowLink[],
      payees, accountsById: this.accountsById(),
      payeeName: (id) => payees.find((p) => p.id === id)?.name ?? '',
      categoryName: (id) => categories.find((c) => c.id === id)?.name ?? '',
      now: Date.now(), ids: () => nanoid(),
    };
  }

  private startSheetEngine(cfg: SheetLinkConfig): void {
    this.sheetEngine?.dispose();
    // Held like the GitHub engine's repo: after delete-all a cycle in flight must not reach the new database.
    const repo = this.repo;
    const engine: SheetLinkEngine = new SheetLinkEngine({
      client: this.sheetClientFactory(cfg),
      input: () => this.sheetInput(repo),
      write: async (edits) => { if (this.sheetEngine === engine && this.repo === repo) await this.writeBatch(await this.reviving(edits as BatchOp[]), true); },
      debounceMs: this.sheetDebounceMs,
    });
    engine.onStatus = (status, detail, flags) => {
      this.sheetStatus = status;
      this.sheetDetail = detail;
      this.sheetFlags = flags;
      if (status === 'idle') this.lastSheetSyncAt = Date.now();
    };
    this.sheetEngine = engine;
    this.sheetConnected = true;
    this.sheetStatus = 'idle';
  }

  /** Read the sheet once to prove the address and secret, remember them on this device only, and run a first cycle. */
  async connectSheet(cfg: SheetLinkConfig): Promise<void> {
    if (!this.state.settings.sheet) throw new Error("Choose the partner's account and which Paid column is yours first.");
    const problem = scriptProblem(await this.sheetClientFactory(cfg).send({ op: 'read', years: [todayKey().slice(0, 4)] }));
    if (problem) throw new Error(problem);
    await this.repo.setDevice('sheetLink', cfg);
    this.startSheetEngine(cfg);
    await this.sheetEngine!.syncNow();
  }

  async disconnectSheet(): Promise<void> {
    this.sheetEngine?.dispose();
    this.sheetEngine = null;
    await this.repo.setDevice('sheetLink', undefined);
    this.sheetConnected = false;
    this.sheetStatus = 'disabled';
    this.sheetDetail = '';
    this.sheetFlags = [];
  }

  sheetSyncNow(): Promise<void> {
    return this.sheetEngine?.syncNow() ?? Promise.resolve();
  }

  private sheetFlag<K extends SheetFlag['kind']>(rowId: string, kind: K): Extract<SheetFlag, { kind: K }> {
    const f = this.sheetFlags.find((x) => x.kind === kind && 'rowId' in x && x.rowId === rowId);
    if (!f) throw new Error('That sheet row no longer needs a decision.');
    return $state.snapshot(f) as Extract<SheetFlag, { kind: K }>;
  }

  /**
   * The sheet engine's creates use ids derived from the sheet row or the payee's name, so one
   * may land on a tombstone (a payee deleted earlier). applyBatch skips a create over an
   * existing id, which would leave rows pointing at a row no list shows: write it as a revive.
   * @param ops Writes that skip the undo stack.
   * @returns The same writes, each create over a tombstone turned into a patch that clears it.
   *   A create over a live row is dropped: that row (perhaps renamed since) is kept as it is.
   */
  private async reviving(ops: BatchOp[]): Promise<BatchOp[]> {
    const tables = new Set(ops.flatMap((o) => ('create' in o ? [o.table] : [])));
    const onDisk = new Map<TableName, Map<string, Row>>();
    for (const t of tables) onDisk.set(t, await this.repo.rowsOnDisk(t, ops.flatMap((o) => ('create' in o && o.table === t ? [o.id] : []))));
    return ops.flatMap((o) => {
      const existing = 'create' in o ? onDisk.get(o.table)!.get(o.id) : undefined;
      if (!existing) return [o];
      return existing.deleted ? [{ table: o.table, id: o.id, patch: { ...(o as { create: object }).create, deleted: false } as Partial<Row> }] : [];
    });
  }

  /** Changed in the sheet → Keep Magpie's: accept the sheet's cells as last written, so the next cycle writes Magpie's over them. */
  keepMagpieVersion(rowId: string): Promise<void> {
    const f = this.sheetFlag(rowId, 'changedInSheet');
    // `wrote` forgotten too: the transaction has not changed, so only that makes the next cycle write.
    return this.patchRow<SheetRowLink>('sheetRows', rowId, { pushed: f.sheet.hash, wrote: undefined }, "keep Magpie's version");
  }

  /** Changed in the sheet → Use the sheet's percent: re-split the transaction at the sheet's percent; one undo entry. */
  async useSheetPercent(rowId: string): Promise<void> {
    const f = this.sheetFlag(rowId, 'changedInSheet');
    const tx = this.transaction(f.transactionId);
    if (!tx.shared) throw new Error('That transaction is no longer shared.');
    const total = tx.shared.total ?? -tx.amount;
    const categoryId = tx.lines.find((l) => !l.transferAccountId)?.categoryId;
    const lines = carryTax(tx.lines, sharedLines(tx.amount, total, f.sheet.percent, categoryId, tx.shared.accountId));
    await this.commitEdits([
      { table: 'transactions', id: tx.id, patch: { lines, shared: { ...$state.snapshot(tx.shared), percent: f.sheet.percent, total } } as Partial<Row> },
      { table: 'sheetRows', id: rowId, patch: { pushed: f.sheet.hash } as Partial<Row> },
    ], "use the sheet's percent");
  }

  /**
   * Changed in the sheet, on a purchase the partner paid → Use the sheet's numbers: the row takes the
   * date, total and percent the sheet shows, and its amount becomes the user's share; one undo entry.
   * The payee and category stay Magpie's, so the next cycle writes those back.
   */
  async useSheetReceipt(rowId: string): Promise<void> {
    const f = this.sheetFlag(rowId, 'changedInSheet');
    const tx = this.transaction(f.transactionId);
    const receipt = { total: f.sheet.mine + f.sheet.theirs, percent: f.sheet.percent };
    const amount = -shareSplit(receipt.total, receipt.percent).mine;
    const categoryId = tx.lines.find((l) => !l.transferAccountId)?.categoryId;
    await this.commitEdits([
      { table: 'transactions', id: tx.id, patch: { date: f.sheet.date, amount, receipt, lines: carryTax(tx.lines, [{ amount, memo: '', ...(categoryId ? { categoryId } : {}) }]) } as Partial<Row> },
      { table: 'sheetRows', id: rowId, patch: { pushed: f.sheet.hash } as Partial<Row> },
    ], "use the sheet's numbers");
  }

  /** Vanished from the sheet → Write it back: forget that it was written, so the next cycle writes it again. */
  writeBackVanished(rowId: string): Promise<void> {
    return this.patchRow<SheetRowLink>('sheetRows', rowId, { pushed: undefined }, 'write the row back');
  }

  /** The partner deleted a row: stop following it, and delete its transaction when asked; one undo entry. */
  async resolvePartnerDeleted(rowId: string, deleteTransaction: boolean): Promise<void> {
    const link = this.state.sheetRows.find((l) => l.id === rowId);
    if (!link) throw new Error('That sheet row is no longer linked.');
    const edits: Edit[] = [{ table: 'sheetRows', id: rowId, patch: { deleted: true } }];
    if (deleteTransaction && link.transactionId) edits.push({ table: 'transactions', id: link.transactionId, patch: { deleted: true } });
    await this.commitEdits(edits, deleteTransaction ? 'delete the partner row' : 'keep the partner row');
  }

  /** Stop sharing a transaction: the whole amount goes back on the category the user's share had. */
  async unshareTransaction(txId: string): Promise<void> {
    const tx = this.transaction(txId);
    const categoryId = tx.lines.find((l) => !l.transferAccountId)?.categoryId;
    await this.commitEdits([{ table: 'transactions', id: txId, patch: {
      shared: undefined, lines: carryTax(tx.lines, [{ amount: tx.amount, memo: '', ...(categoryId ? { categoryId } : {}) }]), status: categoryId ? 'ok' : 'new',
    } as Partial<Row> }], 'un-share transaction');
  }

  /** False for a split both people paid toward: the sheet owns its numbers (D§4.2), so the editor shows them read-only. */
  canEditShare(txId: string): boolean {
    const claim = this.state.claims.find((c) => c.transactionId === txId && c.status === 'applied');
    if (!claim || claim.paid === claim.total) return true;
    return !this.state.sheetRows.some((l) => l.claimId === claim.id && l.owner === 'sheet');
  }

  /**
   * The sheet half of a save that shares a transaction with the sheet's partner (D§4.2):
   * a row the user already typed in the sheet (an open claim) is applied and, when the user
   * paid it all, taken over; otherwise Magpie starts its own row. Returns the edits to add to
   * the save's batch and, for a claim, the total the split must cover. Nothing when the link
   * is off, the share is for someone else, or the transaction is linked already.
   */
  private async sheetShareEdits(txId: string, base: Pick<Transaction, 'accountId' | 'date' | 'amount' | 'payeeId' | 'memo'> & { categoryId?: string }, payeeName: string, shared: { accountId: string; percent: number } | null | undefined, existing?: Transaction): Promise<{ edits: Edit[]; claim?: ShareClaim }> {
    const cfg = this.state.settings.sheet;
    if (!this.sheetEngine || !shared || !cfg || shared.accountId !== cfg.personAccountId) return { edits: [] };
    if (this.state.sheetRows.some((l) => l.transactionId === txId)) return { edits: [] };
    // A split already applied from a claim belongs to that claim's row; the planner links it.
    if (this.state.claims.some((c) => c.transactionId === txId && c.status === 'applied')) return { edits: [] };
    if (!existing?.shared) {
      const candidate = { ...base, id: txId, deleted: false, updatedAt: 0, editedAt: 0, cleared: 'uncleared', status: 'ok', source: { kind: 'manual', batchId: 'manual' }, lines: [{ amount: base.amount, memo: '' }] } as Transaction;
      const open = this.claimsSnap.filter((c) => c.status === 'open');
      const plan = planClaims(open, [candidate], this.accountsById(), cfg.personAccountId, () => payeeName, this.state.settings.cutoverMonth);
      const claim = open.find((c) => c.id === plan.applied[0]?.claimId);
      if (claim) {
        const edits: Edit[] = [{ table: 'claims', id: claim.id, patch: { status: 'applied', transactionId: txId } as Partial<Row> }];
        const link = this.state.sheetRows.find((l) => l.claimId === claim.id);
        // Taken over only when the user paid it all; a both-paid row stays the sheet's (D§4.2).
        // `wrote` is what Magpie would write had the user kept the typed percent: the typed cells stay
        // unless the percent chosen here differs from the sheet's.
        if (link && claim.paid === claim.total) {
          const wrote = cellsHash(contentFor({ ...base, id: txId } as Transaction, claim.percent, payeeName,
            this.state.categories.find((c) => c.id === base.categoryId)?.name ?? ''));
          edits.push({ table: 'sheetRows', id: link.id, patch: { owner: 'magpie', transactionId: txId, personAccountId: cfg.personAccountId, pushed: link.seen, wrote } as Partial<Row> });
        }
        return { edits, claim };
      }
    }
    const id = `mg_${txId}`;
    const link = { owner: 'magpie', year: base.date.slice(0, 4), transactionId: txId, personAccountId: cfg.personAccountId };
    // An undone share leaves a tombstone under this id, and a create over a tombstone is skipped.
    const tomb = (await this.repo.rowsOnDisk('sheetRows', [id])).get(id) as Record<string, unknown> | undefined;
    if (!tomb) return { edits: [{ table: 'sheetRows', id, create: link as Omit<Row, keyof Row> }] };
    const revive = { ...link, pushed: undefined, wrote: undefined, seen: undefined } as Partial<Row>;
    const prior = Object.fromEntries(Object.keys(revive).map((k) => [k, tomb[k]])) as Partial<Row>;
    return { edits: [{ table: 'sheetRows', id, revive, prior }] };
  }

  /** Hydrate from the database. `seed: false` after a delete-all so the e2e seed flag cannot refill it. */
  async init(dbName = 'magpie', { seed = true } = {}): Promise<void> {
    this.dbName = dbName;
    this.repo = new Repo(openDb(dbName));
    this.currentMonth = monthKeyOf(new Date());
    if (seed && typeof localStorage !== 'undefined' && localStorage.getItem(SEED_FLAG) === '1' && await this.repo.isEmpty()) {
      await this.repo.importRows(seedData(this.currentMonth));
    }
    await this.hydrate();
    // Held like the sync engine's repo: a write in flight must not reach the database after a delete-all.
    const repo = this.repo;
    await this.whatIf.open({
      read: () => repo.getDevice<Scenario[]>(SCENARIOS_KEY),
      update: (change) => repo.updateDevice<Scenario[]>(SCENARIOS_KEY, (now) => change(now ?? [])),
      readIncome: () => repo.getDevice<number | null>(INCOME_KEY),
      writeIncome: (income) => repo.setDevice(INCOME_KEY, income),
    });
    void this.requestPersistence();
    const cfg = await this.repo.getDevice<SyncConfig>('syncConfig');
    if (cfg) this.startEngine(cfg);
    const sheetCfg = await this.repo.getDevice<SheetLinkConfig>('sheetLink');
    if (sheetCfg) this.startSheetEngine(sheetCfg);
    this.ready = true;
    void this.syncThenSweep();
  }

  /**
   * Pull first so the sweep and the sheet see rows another device posted; sweep regardless if
   * the pull fails or there is no engine, then bring the shared sheet in step.
   */
  async syncThenSweep(): Promise<void> {
    try { await this.syncNow(); } catch { /* the engine reports its own status */ }
    // Independent steps: a failing interest sweep must not stop the price refresh or the sheet.
    try { await this.runInterestSweep(); } finally {
      try { await this.refreshPricesDaily(); } finally { await this.sheetSyncNow(); }
    }
  }

  private async hydrate(): Promise<void> {
    Object.assign(this.state, await this.repo.loadState());
  }

  private async requestPersistence(): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) { this.persistentStorage = 'unsupported'; return; }
    try { this.persistentStorage = (await navigator.storage.persist()) ? 'granted' : 'denied'; }
    catch { this.persistentStorage = 'unknown'; }
  }

  async loadSeed(): Promise<void> {
    await this.repo.importRows(seedData(this.currentMonth));
    await this.hydrate();
    undoStack.clear();
    this.touched();
  }

  private async assertEmpty(): Promise<void> {
    if (!(await this.repo.isEmpty())) throw new Error('The database is not empty. Delete all data in Settings first.');
  }

  /** One-time cutover from YNAB (spec §5.1). Only into an empty database. */
  async importYnab(build: YnabImport): Promise<void> {
    await this.assertEmpty();
    const { accounts, groups, categories, payees, transactions, assignments, history } = build;
    await this.repo.importRows({ accounts, groups, categories, payees, transactions, assignments, history });
    await this.repo.updateSettings({ cutoverMonth: build.cutoverMonth });
    await this.hydrate();
    undoStack.clear();
    this.touched();
  }

  /** The whole database as pretty JSON, tombstones included: the backup until sync exists. */
  async exportJson(): Promise<string> {
    const snapshot = await this.repo.loadSnapshot();
    const out: JsonBackup = { schema: 1, exportedAt: new Date().toISOString(), ...snapshot };
    return JSON.stringify(out, null, 1);
  }

  /** Restore an exportJson file into an empty database. */
  async importJson(text: string): Promise<void> {
    let data: JsonBackup;
    try { data = JSON.parse(text) as JsonBackup; } catch { throw new Error('That file is not JSON.'); }
    if (data.schema !== 1) throw new Error(`Unsupported backup schema ${String(data.schema)}.`);
    await this.assertEmpty();
    const rows: Partial<Record<TableName, Row[]>> = {};
    for (const t of TABLES) if (Array.isArray(data[t])) rows[t] = data[t];
    await this.repo.importRows(rows);
    if (data.settings && Object.keys(data.settings).length) await this.repo.restoreSettings(data.settings, data.settingsUpdatedAt ?? Date.now());
    await this.hydrate();
    undoStack.clear();
    this.touched();
  }

  /** Drop everything and come back up empty. Irreversible; the UI arms this behind a second click. */
  async deleteAllData(): Promise<void> {
    this.ready = false;
    this.engine?.dispose();
    this.engine = null;
    this.syncClient = null;
    this.syncTarget = null;
    this.syncStatus = 'disabled';
    this.sheetEngine?.dispose();
    this.sheetEngine = null;
    this.sheetConnected = false;
    this.sheetStatus = 'disabled';
    this.sheetFlags = [];
    await this.repo.deleteDatabase();
    Object.assign(this.state, { accounts: [], groups: [], categories: [], assignments: [], transactions: [], payees: [], claims: [], profiles: [], history: [], sheetRows: [], photos: [], settings: { ...DEFAULT_SETTINGS }, settingsUpdatedAt: 0 });
    undoStack.clear();
    await this.init(this.dbName, { seed: false });
  }

  private categoryName(id: string): string {
    return this.state.categories.find((c) => c.id === id)?.name ?? id;
  }

  /** Write an assignment without touching the undo stack. */
  private async writeAssigned(categoryId: string, month: MonthKey, amount: Cents): Promise<void> {
    const row = await this.repo.putAssignment(categoryId, month, amount);
    const i = this.state.assignments.findIndex((a) => a.id === row.id);
    if (i === -1) this.state.assignments.push(row);
    else Object.assign(this.state.assignments[i]!, row);
    this.touched();
  }

  /**
   * Several assignment edits as one undo entry. Undo restores each prior
   * amount; a row that did not exist before is tombstoned again rather than
   * written as 0, so "undo creates nothing" holds. Priors are captured before
   * the first write (PB §2.5: undo arms before the mutation).
   */
  async applyAssignments(patches: AssignmentPatch[], label: string): Promise<void> {
    // Months before the cutover show YNAB's own numbers (spec §4.1); a write there would
    // change nothing on screen while quietly feeding goal suggestions.
    const cutover = this.state.settings.cutoverMonth;
    if (cutover && patches.some((p) => p.month < cutover)) throw new Error('Months before the cutover show YNAB history and cannot be edited.');
    const withPrior = patches.map((p) => ({ ...p, prior: this.assignedOf(p.month)(p.categoryId, true) }));
    const effective = withPrior.filter((p) => (p.prior ?? 0) !== p.amount);
    if (!effective.length) return;
    const apply = async () => { for (const p of effective) await this.writeAssigned(p.categoryId, p.month, p.amount); };
    const revert = async () => { for (const p of effective) await this.restoreAssigned(p.categoryId, p.month, p.prior); };
    undoStack.push(label, revert, apply);
    await apply();
  }

  async setAssigned(categoryId: string, month: MonthKey, amount: Cents): Promise<void> {
    await this.applyAssignments([{ categoryId, month, amount }], `assign ${this.categoryName(categoryId)}`);
  }

  /** The assigned amount for a category in a month; `raw` returns undefined for a missing row. */
  assignedOf(month: MonthKey): (categoryId: string, raw?: boolean) => Cents;
  assignedOf(month: MonthKey) {
    return (categoryId: string, raw = false): Cents | undefined => {
      const amount = this.state.assignments.find((a) => a.categoryId === categoryId && a.month === month)?.amount;
      return raw ? amount : (amount ?? 0);
    };
  }

  // ── generic undoable writes ─────────────────────────────────────────────

  private mirrorOf(table: TableName): Row[] {
    switch (table) {
      case 'accounts': return this.state.accounts;
      case 'groups': return this.state.groups;
      case 'categories': return this.state.categories;
      case 'assignments': return this.state.assignments;
      case 'transactions': return this.state.transactions;
      case 'payees': return this.state.payees;
      case 'claims': return this.state.claims;
      case 'profiles': return this.state.profiles;
      case 'history': return this.state.history;
      case 'sheetRows': return this.state.sheetRows;
      case 'photos': return this.state.photos;
      default: throw new Error(`${table} is not mirrored`);
    }
  }

  /** Reflect a row as written: tombstones leave the mirror, new rows join it, others patch in place. */
  private applyToMirror(table: TableName, row: Row): void {
    const arr = this.mirrorOf(table);
    const i = arr.findIndex((r) => r.id === row.id);
    if (row.deleted) { if (i !== -1) arr.splice(i, 1); }
    else if (i === -1) arr.push(row);
    else Object.assign(arr[i]!, row);
  }

  private async writePatch<T extends Row>(table: TableName, id: string, patch: Partial<T>): Promise<void> {
    const row = await this.repo.patch<T>(table, id, patch);
    if (row) this.applyToMirror(table, row);
    this.touched();
  }

  /**
   * Any number of creates and patches across tables as ONE undo entry. Priors
   * are captured from the mirror before the first write; undo runs in reverse
   * order (creates become tombstones, patches restore their prior keys); redo
   * re-applies (a create comes back by clearing its tombstone).
   */
  async commitEdits(edits: Edit[], label: string): Promise<void> {
    // A deleted transaction takes its photos in the same entry, so one undo brings both back.
    // Every user flow that deletes a transaction comes through here. Of the paths that call
    // writeBatch directly, the sheet engine deletes only sheetRows, and the daily price refresh
    // applies the same rule itself.
    edits = [...edits, ...photosFollow(edits, this.state.photos)];
    const steps = edits.map((e) => {
      if ('create' in e) return { ...e, prior: undefined };
      if ('revive' in e) return e;
      const current = this.mirrorOf(e.table).find((r) => r.id === e.id);
      if (!current) throw new Error(`no ${e.table} row ${e.id}`);
      const prior = Object.fromEntries(Object.keys(e.patch).map((k) => [k, $state.snapshot((current as unknown as Record<string, unknown>)[k])])) as Partial<Row>;
      return { ...e, prior };
    });
    // One transaction and one mirror pass per direction: a statement import is
    // dozens of edits, and a mirror mutation per row would make every derived
    // view recompute dozens of times.
    const run = (ops: BatchOp[]) => this.writeBatch(ops);
    const apply = (first: boolean) => run(steps.map((s) => ('create' in s && !first
      ? { table: s.table, id: s.id, patch: { deleted: false } }
      : toBatchOp(s))));
    const revert = () => run([...steps].reverse().map((s) => {
      if ('create' in s) return { table: s.table, id: s.id, patch: { deleted: true } };
      if ('revive' in s) return { table: s.table, id: s.id, patch: { ...s.prior, deleted: true } };
      return { table: s.table, id: s.id, patch: s.prior! };
    }));
    undoStack.push(label, revert, () => apply(false));
    await apply(true);
  }

  private async writeBatch(ops: BatchOp[], fromSheet = false): Promise<void> {
    const written = await this.repo.applyBatch(ops);
    for (const w of written) this.applyToMirror(w.table, w.row);
    this.touched(fromSheet);
  }

  /** One undoable patch. Undo restores exactly the keys the patch touched, as they were. */
  patchRow<T extends Row>(table: TableName, id: string, patch: Partial<T>, label: string): Promise<void> {
    return this.commitEdits([{ table, id, patch: patch as Partial<Row> }], label);
  }

  /** Several patches on one table as one undo entry. */
  patchRows<T extends Row>(table: TableName, edits: { id: string; patch: Partial<T> }[], label: string): Promise<void> {
    return this.commitEdits(edits.map((e) => ({ table, id: e.id, patch: e.patch as Partial<Row> })), label);
  }

  /** One undoable create. The id is minted first so undo is armed before the write. */
  async createRow<T extends Row>(table: TableName, draft: Omit<T, keyof Row>, label: string): Promise<T> {
    const id = nanoid();
    await this.commitEdits([{ table, id, create: draft as Omit<Row, keyof Row> }], label);
    return this.mirrorOf(table).find((r) => r.id === id) as T;
  }

  // ── transactions and payees (phase 3b) ──────────────────────────────────

  private accountsById(): Map<string, Account> {
    return new Map(this.state.accounts.map((a) => [a.id, a]));
  }

  private transaction(id: string): Transaction {
    const t = this.state.transactions.find((x) => x.id === id);
    if (!t) throw new Error(`no transaction ${id}`);
    return t;
  }

  /**
   * The category to pre-fill when someone types a payee name: that payee's newest confirmed
   * single-category row (payeeLastCategory).
   * @param name A payee name or alias as typed; case and spacing do not matter.
   * @returns The category id, or undefined for an unknown payee or one with no such row.
   */
  categoryForPayee(name: string): string | undefined {
    const key = normalisePayeeKey(name);
    const payee = key ? this.payeeByKey(key) : undefined;
    return payee ? payeeLastCategory(payee.id, this.state.transactions, this.accountsById()) : undefined;
  }

  /**
   * What setPayeeAll would do, for the bulk bar to say before it runs.
   * @returns The ticked rows that would change, the payees merged away, and the other rows they take along.
   */
  payeeAllPreview(txIds: string[], payeeName: string): { changed: number; oldPayees: number; alsoMoves: number } {
    const key = normalisePayeeKey(payeeName);
    if (!key) return { changed: 0, oldPayees: 0, alsoMoves: 0 };
    const intoId = this.payeeByKey(key)?.id;
    const ids = [...new Set(txIds)];
    const changed = this.state.transactions.filter((t) => !t.deleted && ids.includes(t.id) && t.payeeId !== intoId).length;
    const fold = payeeFold(this.state.transactions, ids, intoId);
    return { changed, oldPayees: fold.oldIds.length, alsoMoves: fold.alsoMoves };
  }

  /** Living payees likely the same place as `payeeId`'s (see likePayees), most used first; none for a missing payee. */
  similarPayeesOf(payeeId: string): Payee[] {
    const payee = this.state.payees.find((p) => p.id === payeeId);
    return payee ? similarPayees(payee, this.state.payees, this.payeeUse) : [];
  }

  /** The living payee a typed name or alias stands for; case and spacing do not matter. */
  payeeNamed(name: string): Payee | undefined {
    const key = normalisePayeeKey(name);
    return key ? this.payeeByKey(key) : undefined;
  }

  /** The living payee whose name or alias has this key. */
  private payeeByKey(key: string): Payee | undefined {
    return this.state.payees.find((p) => normalisePayeeKey(p.name) === key || p.aliases.includes(key));
  }

  /**
   * An existing payee by name or alias, or the edit that creates one. Empty names resolve to no payee.
   * For names a person typed: the new payee gets a random id, because an undo tombstones it and
   * a later create under the same id would be skipped. Background writers use autoPayee.
   */
  ensurePayee(name: string): { id?: string; edits: Edit[] } {
    const key = normalisePayeeKey(name);
    if (!key) return { edits: [] };
    const existing = this.payeeByKey(key);
    if (existing) return { id: existing.id, edits: [] };
    const id = nanoid();
    return { id, edits: [{ table: 'payees', id, create: { name: name.trim(), aliases: [], note: '' } }] };
  }

  /**
   * The payee a background writer books its rows to: an existing one by name or alias, else
   * the row with autoPayeeId(name), so two devices that each run the writer before syncing
   * create the same payee instead of two.
   * @param name The payee name; empty resolves to no payee.
   * @returns The id, and the edits to apply before the rows that reference it: a create, a
   *   revive of the tombstoned row, or nothing when the row is already live (perhaps renamed).
   *   Undoable through commitEdits; toBatchOp turns them into plain writes.
   */
  private async autoPayee(name: string): Promise<{ id?: string; edits: Edit[] }> {
    const key = normalisePayeeKey(name);
    if (!key) return { edits: [] };
    const existing = this.payeeByKey(key);
    if (existing) return { id: existing.id, edits: [] };
    const id = autoPayeeId(name);
    if (this.state.payees.some((p) => p.id === id)) return { id, edits: [] };
    // Not live, but on disk: a tombstone. applyBatch skips a create over an existing row,
    // which would leave the new rows pointing at a payee no list shows, so bring it back.
    const tomb = (await this.repo.rowsOnDisk('payees', [id])).get(id) as Payee | undefined;
    if (tomb) return { id, edits: [{ table: 'payees', id, revive: { name: name.trim() } as Partial<Row>, prior: { name: tomb.name } as Partial<Row> }] };
    return { id, edits: [{ table: 'payees', id, create: { name: name.trim(), aliases: [], note: '' } as Omit<Payee, keyof Row> }] };
  }

  /**
   * The stored fields for a draft, with the payee resolved from typed text when
   * given. A `shared` choice re-derives the lines from the draft's category by
   * the §4.4 rule (the whole amount is what the user paid); `null` clears it. With no choice
   * (undefined) a shared row keeps its share, and its lines are re-derived from it when they no
   * longer send the partner's part to the partner's account.
   */
  private resolveDraft(draft: TxDraft, payeeName: string | undefined, shared?: { accountId: string; percent: number } | null, existing?: Transaction, claim?: ShareClaim) {
    const payee = payeeName === undefined ? { id: draft.payeeId, edits: [] as Edit[] } : this.ensurePayee(payeeName);
    const accountsById = this.accountsById();
    let fields: ReturnType<typeof fieldsFromDraft> & { shared?: Transaction['shared'] } =
      fieldsFromDraft({ ...draft, ...(payee.id ? { payeeId: payee.id } : { payeeId: undefined }) }, accountsById);
    // A share is the row's lines, not a label beside them: lines typed over a shared row (one
    // category picked, the split undone) would otherwise keep "shared" with no transfer to the
    // partner, and the partner's account would never see their part.
    const kept = existing?.shared;
    if (shared === undefined && kept && !fields.lines.some((l) => l.transferAccountId === kept.accountId)) {
      shared = { accountId: kept.accountId, percent: kept.percent };
    }
    if (shared) {
      const categoryId = fields.lines.find((l) => !l.transferAccountId)?.categoryId;
      // A split that came from a sheet claim remembers the total both people paid; a share
      // set by hand covers the whole amount.
      const total = claim?.total ?? existing?.shared?.total ?? -fields.amount;
      // A both-paid claim's percent is the sheet's to set; one the user paid alone takes the percent chosen here.
      if (claim && claim.paid !== claim.total) shared = { ...shared, percent: claim.percent };
      // A tax typed on the whole amount (the receipt's) moves to the user's share of the receipt.
      const lines = shareReceiptTax(fields.lines, sharedLines(fields.amount, total, shared.percent, categoryId, shared.accountId), total);
      const own = accountsById.get(fields.accountId)!;
      const missing = lines.some((l) => !l.categoryId && needsCategory(l, own, l.transferAccountId ? accountsById.get(l.transferAccountId) : undefined));
      fields = { ...fields, lines, status: missing ? 'new' : 'ok', shared: { ...shared, total } };
    } else if (shared === null) {
      fields = { ...fields, shared: undefined };
    }
    return { fields: { ...fields, payeeId: payee.id }, edits: payee.edits };
  }

  /**
   * @param receiptLines The header of the receipt photo this row was read from (receiptKeys), remembered on its payee.
   * @param photos Photos to keep with the new row, in the same undo entry.
   */
  async addTransaction(draft: TxDraft, payeeName?: string, shared?: { accountId: string; percent: number } | null, receiptLines?: string[], photos: KeptPhoto[] = []): Promise<Transaction> {
    return this.addFromDraft(draft, 'manual', payeeName, shared, receiptLines, photos);
  }

  /** `addTransaction` with the batch the row is tagged with: 'adjustment' keeps it out of import matching. */
  private async addFromDraft(draft: TxDraft, batchId: 'manual' | 'adjustment', payeeName?: string, shared?: { accountId: string; percent: number } | null, receiptLines?: string[], photos: KeptPhoto[] = []): Promise<Transaction> {
    const id = nanoid();
    const sheet = await this.sheetShareEdits(id, this.draftBase(draft), this.draftPayeeName(draft, payeeName), shared);
    const { fields, edits } = this.resolveDraft(draft, payeeName, shared, undefined, sheet.claim);
    edits.push(...this.receiptLineEdits(fields.payeeId, edits, receiptLines));
    edits.push({ table: 'transactions', id, create: { ...fields, source: { kind: 'manual', batchId } } }, ...sheet.edits);
    edits.push(...await this.photoCreates(id, photos));
    await this.commitEdits(edits, 'add transaction');
    return this.transaction(id);
  }

  /**
   * `shared` undefined keeps the stored share and the draft's lines as edited; an object re-derives the split; null clears it.
   * Throws when the draft carries a receipt and the outflow is not the user's share of it.
   */
  async updateTransaction(id: string, draft: TxDraft, payeeName?: string, shared?: { accountId: string; percent: number } | null): Promise<void> {
    const existing = this.transaction(id);
    // The row holds the user's share of the receipt, and the sheet is sent the receipt: the two must agree.
    if (draft.receipt) {
      const share = shareSplit(draft.receipt.total, draft.receipt.percent).mine, outflow = draft.outflow - draft.inflow;
      if (outflow !== share) throw new Error(`Your share of ${formatMoney(draft.receipt.total)} at their ${draft.receipt.percent}% is ${formatMoney(share)}, but the outflow says ${formatMoney(outflow)}. Fix the outflow, or clear the receipt total.`);
    }
    const sheet = await this.sheetShareEdits(id, this.draftBase(draft), this.draftPayeeName(draft, payeeName), shared, existing);
    const { fields, edits } = this.resolveDraft(draft, payeeName, shared, existing, sheet.claim);
    edits.push({ table: 'transactions', id, patch: fields as Partial<Row> }, ...sheet.edits);
    await this.commitEdits(edits, 'edit transaction');
  }

  /**
   * Fill an existing row in from a receipt typed in quick add, in one undo entry. The row keeps
   * its date; a typed payee, memo, category or split replace its own. A partner's row from the
   * sheet, with the receipt's total and their percent, takes the user's share of that total and
   * is marked so the next sheet sync writes the total and percent to the partner's row. Any
   * other row keeps its amount, so a typed total must equal it; throws when it does not.
   * @param opts.receiptLines The receipt photo's header (receiptKeys), remembered on the row's payee.
   * @param opts.photos Photos to keep with the row, in the same undo entry.
   * @param opts.shared A share chosen in quick add; it splits the row (and, with the sheet linked,
   *   writes it there) unless it is the share the row already has. Ignored on a partner's sheet row.
   */
  async mergeReceipt(id: string, draft: TxDraft, payeeName: string, receipt: { total: Cents; percent: number } | null,
    opts: { receiptLines?: string[]; shared?: { accountId: string; percent: number } | null; photos?: KeptPhoto[] } = {}): Promise<void> {
    const { receiptLines } = opts;
    // Plain copies: a patch built from the live proxies cannot be stored by IndexedDB.
    const existing = this.transactionsSnap.find((t) => t.id === id && !t.deleted);
    if (!existing) throw new Error('That row is gone.');
    const link = $state.snapshot(this.state.sheetRows).find((l) => !l.deleted && l.owner === 'sheet' && !l.claimId && l.transactionId === id);
    const toSheet = !!link && !!receipt && receipt.total > 0;
    const typed = draft.inflow - draft.outflow;
    // On a partner's row the amount is always the user's share of the receipt, so it agrees with what the sheet is sent.
    const share = toSheet ? -shareSplit(receipt!.total, receipt!.percent).mine : 0;
    if (toSheet && typed !== 0 && typed !== share) {
      throw new Error(`Your share of ${formatMoney(receipt!.total)} at their ${receipt!.percent}% is ${formatMoney(share)}, but the outflow says ${formatMoney(typed)}. Clear the outflow or fix it.`);
    }
    if (!toSheet && typed !== 0 && typed !== existing.amount) {
      throw new Error(`This row is ${formatMoney(existing.amount)} and you entered ${formatMoney(typed)}. Make them match, or choose Already entered.`);
    }
    const amount = toSheet ? share : existing.amount;
    const base = draftFromTransaction(existing);
    const typedLines = draft.split || draft.target.type !== 'none';
    // A split kept as it was cannot hold a new amount: it falls back to one line on its first category.
    const first = existing.lines.find((l) => l.categoryId)?.categoryId;
    const lines: Pick<TxDraft, 'split' | 'target' | 'lines'> = typedLines
      ? { split: draft.split, target: draft.target, lines: draft.lines }
      : base.split && amount !== existing.amount
        ? { split: false, target: first ? { type: 'category', categoryId: first } : { type: 'none' }, lines: [] }
        : { split: base.split, target: base.target, lines: base.lines };
    // The row's own tax is carried onto the rebuilt lines below, scaled with them; a tax typed in
    // quick add replaces it.
    const { tax: _rowTax, ...untaxed } = base;
    const merged: TxDraft = {
      ...untaxed, ...lines,
      lines: typedLines ? lines.lines : lines.lines.map(({ tax: _lineTax, ...l }) => l),
      memo: draft.memo.trim() ? draft.memo.trim() : base.memo,
      outflow: amount < 0 ? -amount : 0, inflow: amount > 0 ? amount : 0,
      ...(draft.tax ? { tax: draft.tax } : {}),
    };
    const typedPayee = payeeName.trim() ? payeeName : undefined;
    // The receipt is kept whenever the row ends up as the user's share of it.
    if (receipt && receipt.total > 0 && -shareSplit(receipt.total, receipt.percent).mine === amount) merged.receipt = receipt;
    // Choosing no share keeps the row's own, and the row's own share re-chosen leaves its lines alone.
    const ownShare = existing.shared ? `${existing.shared.accountId}|${existing.shared.percent}` : '';
    const shared = !link && opts.shared && `${opts.shared.accountId}|${opts.shared.percent}` !== ownShare ? opts.shared : undefined;
    const sheet = shared
      ? await this.sheetShareEdits(id, this.draftBase(merged), this.draftPayeeName(merged, typedPayee), shared, existing)
      : { edits: [] as Edit[], claim: undefined };
    const { fields, edits } = this.resolveDraft(merged, typedPayee, shared, existing, sheet.claim);
    const typedTax = !!draft.tax || (typedLines && draft.lines.some((l) => l.tax));
    if (draft.tax && merged.split) {
      // A one-line tax typed onto a row that stays split: the receipt's, for the user's one line.
      if (fields.lines.filter((l) => !l.transferAccountId).length !== 1) throw new Error('This row is split across categories. Open it to put the tax on its lines.');
      const whole = existing.shared?.total ?? Math.abs(fields.amount);
      fields.lines = shareReceiptTax([{ amount: fields.amount, memo: '', tax: draft.tax }], fields.lines.map(({ tax: _t, ...l }) => l), whole);
    } else if (!typedTax) {
      fields.lines = fields.shared && !existing.shared
        ? shareReceiptTax(existing.lines, fields.lines, fields.shared.total ?? Math.abs(fields.amount))
        : carryTax(existing.lines, fields.lines);
    }
    edits.push(...this.receiptLineEdits(fields.payeeId, edits, receiptLines));
    edits.push({ table: 'transactions', id, patch: fields as Partial<Row> }, ...sheet.edits);
    // `seen` rides along unchanged so that undo, after the sheet took the write, puts back the
    // last read: the sheet's new numbers then come back as a sheet edit to review, not silently kept.
    if (toSheet) edits.push({ table: 'sheetRows', id: link!.id, patch: { want: { total: receipt!.total, percent: receipt!.percent }, seen: link!.seen } as Partial<Row> });
    edits.push(...await this.photoCreates(id, opts.photos ?? []));
    await this.commitEdits(edits, `merge a receipt into ${typedPayee?.trim() || this.state.payees.find((p) => p.id === existing.payeeId)?.name || 'a row'}`);
  }

  /**
   * Remember a receipt photo's header on the payee of a row it was already entered as, so the
   * next receipt from that store suggests it. Nothing when the row has no payee or the payee
   * already has every line.
   * @param receiptLines The photo's header (receiptKeys).
   */
  async rememberReceipt(transactionId: string, receiptLines: string[]): Promise<void> {
    const payeeId = this.state.transactions.find((t) => t.id === transactionId)?.payeeId;
    const edits = this.receiptLineEdits(payeeId, [], receiptLines);
    if (edits.length) await this.commitEdits(edits, `remember a receipt for ${this.state.payees.find((p) => p.id === payeeId)?.name ?? 'a payee'}`);
  }

  /**
   * The edits that remember a receipt's header lines on a payee: folded into its create when
   * `edits` creates it, else a patch, or nothing when it already has them all.
   */
  private receiptLineEdits(payeeId: string | undefined, edits: Edit[], lines: string[] | undefined): Edit[] {
    if (!payeeId || !lines?.length) return [];
    const create = edits.find((e): e is Extract<Edit, { create: unknown }> => e.table === 'payees' && e.id === payeeId && 'create' in e);
    if (create) {
      (create.create as Partial<Payee>).receiptLines = rememberKeys([], lines);
      return [];
    }
    const have = [...(this.state.payees.find((p) => p.id === payeeId)?.receiptLines ?? [])];
    const next = rememberKeys(have, lines);
    if (next.length === have.length && next.every((k, i) => k === have[i])) return [];
    return [{ table: 'payees', id: payeeId, patch: { receiptLines: next } as Partial<Row> }];
  }

  /** The fields of a draft the claim matcher compares, before any share is applied. */
  private draftBase(draft: TxDraft) {
    const categoryId = draft.split ? undefined : draft.target.type === 'category' ? draft.target.categoryId : undefined;
    return { accountId: draft.accountId, date: draft.date, amount: draft.inflow - draft.outflow, payeeId: draft.payeeId, memo: draft.memo, categoryId };
  }

  private draftPayeeName(draft: TxDraft, typed?: string): string {
    return typed ?? this.state.payees.find((p) => p.id === draft.payeeId)?.name ?? '';
  }

  renameAccount(id: string, name: string): Promise<void> {
    const old = this.state.accounts.find((a) => a.id === id)?.name ?? 'account';
    return this.patchRow<Account>('accounts', id, { name: name.trim() }, `rename ${old}`);
  }

  /** Kind is mostly a label; on-budget is not: it moves the balance into or out of Ready to Assign. Person forces on-budget. */
  setAccountKind(id: string, kind: AccountKind, onBudget: boolean): Promise<void> {
    const name = this.state.accounts.find((a) => a.id === id)?.name ?? 'account';
    return this.patchRow<Account>('accounts', id, { kind, onBudget: kind === 'person' ? true : onBudget }, `change ${name}`);
  }

  /** Set the working balance an account should stay at or above, or `null` to stop watching it. */
  setMinBalance(id: string, minimum: Cents | null): Promise<void> {
    const name = this.state.accounts.find((a) => a.id === id)?.name ?? 'account';
    return this.patchRow<Account>('accounts', id, { minBalance: minimum ?? undefined }, `change the minimum for ${name}`);
  }

  /**
   * The last four digits of cards that pay from this account; quick add picks the account from
   * them. Blanks and repeats drop out; an empty list clears them. Throws unless each is four
   * digits and on no other open account, since one ending must lead to one account.
   */
  async setCards(id: string, endings: string[]): Promise<void> {
    const a = this.state.accounts.find((x) => x.id === id && !x.deleted);
    if (!a) throw new Error('No such account.');
    const cards = [...new Set(endings.map((e) => e.trim()).filter((e) => e))];
    if (cards.some((c) => !/^\d{4}$/.test(c))) throw new Error('A card ending is four digits.');
    for (const c of cards) {
      const other = this.state.accounts.find((x) => x.id !== id && !x.deleted && !x.closed && x.cards?.includes(c));
      if (other) throw new Error(`${c} is already on ${other.name}.`);
    }
    return this.patchRow<Account>('accounts', id, { cards: cards.length ? cards : undefined }, `change card endings for ${a.name}`);
  }

  /**
   * Start earmarking a tracking account from `start`, with each goal's amount as it stands that
   * day; the rest is Unassigned. Replaces any earlier earmarks on the account.
   */
  async startEarmarks(accountId: string, start: IsoDate, split: { categoryId: string; amount: Cents }[]): Promise<void> {
    const a = this.earmarkAccount(accountId);
    if (split.some((x) => x.amount <= 0)) throw new Error('Each goal needs an amount more than zero.');
    if (new Set(split.map((x) => x.categoryId)).size !== split.length) throw new Error('Each goal can appear once.');
    const plain = split.map((x) => ({ categoryId: x.categoryId, amount: x.amount }));
    return this.patchRow<Account>('accounts', accountId, { earmarks: { start, split: plain, moves: [] } }, `start earmarks in ${a.name}`);
  }

  /** Move earmarked money between goals, or to or from Unassigned (an absent side). */
  async moveEarmark(accountId: string, move: { date: IsoDate; from?: string; to?: string; amount: Cents }): Promise<void> {
    const a = this.earmarkAccount(accountId);
    if (!a.earmarks) throw new Error('Start earmarking this account first.');
    if (move.amount <= 0) throw new Error('Move an amount more than zero.');
    if ((move.from ?? '') === (move.to ?? '')) throw new Error('Move between two different buckets.');
    const m: EarmarkMove = { id: nanoid(), date: move.date, amount: move.amount, ...(move.from ? { from: move.from } : {}), ...(move.to ? { to: move.to } : {}) };
    // A plain copy: IndexedDB in the browser cannot store the reactive proxies `state` holds.
    const current = $state.snapshot(a.earmarks);
    return this.patchRow<Account>('accounts', accountId, { earmarks: { ...current, moves: [...current.moves, m] } }, `move earmarked money in ${a.name}`);
  }

  /** Stop earmarking an account; undo brings the earmarks back. */
  async stopEarmarks(accountId: string): Promise<void> {
    const a = this.earmarkAccount(accountId);
    return this.patchRow<Account>('accounts', accountId, { earmarks: undefined }, `stop earmarks in ${a.name}`);
  }

  /** What each goal holds of a tracking account; null when it is not earmarked. */
  earmarks(accountId: string): EarmarkResult | null {
    const a = this.accountsSnap.find((x) => x.id === accountId);
    return a ? earmarkBuckets(a, this.transactionsSnap) : null;
  }

  /** Earmarks belong on tracking accounts: on budget, the budget already gives every dollar a job. */
  private earmarkAccount(accountId: string): Account {
    const a = this.state.accounts.find((x) => x.id === accountId && !x.deleted);
    if (!a) throw new Error('No such account.');
    if (a.onBudget) throw new Error('Earmarks are for tracking accounts.');
    return a;
  }

  /** Open accounts under their minimum balance, in list order. */
  lowBalances(): LowBalance[] {
    return lowBalances(this.accountsSnap, this.transactionsSnap);
  }

  /** A closed account leaves pickers and the accounts list; its rows and history stay. */
  setAccountClosed(id: string, closed: boolean): Promise<void> {
    const name = this.state.accounts.find((a) => a.id === id)?.name ?? 'account';
    return this.patchRow<Account>('accounts', id, { closed }, `${closed ? 'close' : 'reopen'} ${name}`);
  }

  /** Swap sort positions with the neighbour in the same list; one undo entry. */
  private reorder<T extends Row & { sortOrder: number }>(table: TableName, rows: T[], id: string, direction: -1 | 1, label: string): Promise<void> {
    const sorted = [...rows].sort((a, b) => a.sortOrder - b.sortOrder);
    const i = sorted.findIndex((r) => r.id === id);
    const j = i + direction;
    if (i === -1 || j < 0 || j >= sorted.length) return Promise.resolve();
    const a = sorted[i]!, b = sorted[j]!;
    // Distinct positions even when imported rows share a sortOrder.
    const [pa, pb] = a.sortOrder === b.sortOrder ? [j, i] : [b.sortOrder, a.sortOrder];
    return this.patchRows<T>(table, [{ id: a.id, patch: { sortOrder: pa } as Partial<T> }, { id: b.id, patch: { sortOrder: pb } as Partial<T> }], label);
  }

  moveCategory(id: string, direction: -1 | 1): Promise<void> {
    const c = this.category(id);
    return this.reorder('categories', this.state.categories.filter((x) => x.groupId === c.groupId), id, direction, `move ${c.name}`);
  }

  moveGroup(id: string, direction: -1 | 1): Promise<void> {
    return this.reorder('groups', this.state.groups, id, direction, `move ${this.group(id).name}`);
  }

  /**
   * Swap an account with its neighbour in its own list (budget or tracking); one undo entry.
   * An open account steps past closed ones, which the list hides by default, so every click
   * visibly moves it; a closed account moves among all accounts of its list.
   */
  moveAccount(id: string, direction: -1 | 1): Promise<void> {
    const a = this.state.accounts.find((x) => x.id === id);
    if (!a) return Promise.resolve();
    const siblings = this.state.accounts.filter((x) => x.onBudget === a.onBudget && (a.closed || !x.closed));
    return this.reorder('accounts', siblings, id, direction, `move ${a.name}`);
  }

  addAccount(name: string, kind: AccountKind, onBudget: boolean): Promise<Account> {
    const sortOrder = Math.max(-1, ...this.state.accounts.map((a) => a.sortOrder)) + 1;
    return this.createRow<Account>('accounts', { name: name.trim(), kind, onBudget: kind === 'person' ? true : onBudget, closed: false, sortOrder, note: '' }, `add account ${name.trim()}`);
  }

  /** Split one bank row by an open claim and close the claim; one undo entry. */
  async applyClaim(claimId: string, txId: string, personAccountId: string): Promise<void> {
    const claim = this.state.claims.find((c) => c.id === claimId);
    const tx = this.transaction(txId);
    if (!claim) throw new Error(`no claim ${claimId}`);
    if (claim.status !== 'open') throw new Error('That claim is no longer open.');
    if (tx.shared || this.state.claims.some((c) => c.transactionId === tx.id && c.status === 'applied')) throw new Error('That transaction is already shared.');
    const categoryId = tx.lines.find((l) => !l.transferAccountId)?.categoryId;
    const lines = shareReceiptTax(tx.lines, sharedLines(tx.amount, claim.total, claim.percent, categoryId, personAccountId), claim.total);
    await this.commitEdits([
      { table: 'transactions', id: tx.id, patch: { lines, shared: { accountId: personAccountId, percent: claim.percent, total: claim.total }, status: categoryId ? 'ok' : 'new' } as Partial<Row> },
      { table: 'claims', id: claim.id, patch: { status: 'applied', transactionId: tx.id } as Partial<Row> },
    ], 'apply shared claim');
  }

  dismissClaim(claimId: string): Promise<void> {
    return this.patchRow<ShareClaim>('claims', claimId, { status: 'dismissed' }, 'dismiss claim');
  }

  deleteTransaction(id: string): Promise<void> {
    return this.patchRow<Transaction>('transactions', id, { deleted: true }, 'delete transaction');
  }

  /**
   * Join one move imported from both sides into a single transfer: `keepId` becomes the transfer
   * to `twinId`'s account, carrying its bank id and cleared state, and `twinId` is deleted. One undo entry.
   */
  joinTransfer(keepId: string, twinId: string): Promise<void> {
    const keep = $state.snapshot(this.transaction(keepId)) as Transaction, twin = $state.snapshot(this.transaction(twinId)) as Transaction;
    const edits: Edit[] = joinAsTransfer(keep, twin, this.accountsById()).map((e) => ({ table: 'transactions', id: e.id, patch: e.patch as Partial<Row> }));
    // The twin's photos stay with the move: they go to the row that stays rather than with the twin.
    edits.push(...photosMove(twinId, keepId, this.state.photos));
    return this.commitEdits(edits, 'make transfer');
  }

  // ── photos ──────────────────────────────────────────────────────────────

  /**
   * Create edits for photos kept with a transaction. Each photo's data is stored first, so a live
   * photo row on this device always has its data here (the sync engine uploads from it).
   */
  private async photoCreates(transactionId: string, kept: KeptPhoto[]): Promise<Edit[]> {
    const edits: Edit[] = [];
    const now = Date.now();
    for (const [i, k] of kept.entries()) {
      const id = nanoid();
      await this.repo.putPhotoData(id, k.data);
      const photo: Omit<Photo, keyof Row> = { transactionId, kind: 'receipt', width: k.width, height: k.height, bytes: k.data.length, addedAt: now + i };
      edits.push({ table: 'photos', id, create: photo });
    }
    return edits;
  }

  /** Keep photos with a transaction, in one undo entry. */
  async attachPhotos(transactionId: string, kept: KeptPhoto[]): Promise<void> {
    // Converting takes a while; a row deleted meanwhile takes no photos (they would be invisible).
    if (!kept.length || !this.state.transactions.some((t) => t.id === transactionId)) return;
    await this.commitEdits(await this.photoCreates(transactionId, kept), kept.length === 1 ? 'attach a photo' : `attach ${kept.length} photos`);
  }

  /** Photos waiting in the receipt inbox, oldest first. */
  get inboxPhotos(): Photo[] {
    return this.state.photos.filter((p) => p.kind === 'inbox' && !p.deleted).sort((a, b) => (a.addedAt ?? 0) - (b.addedAt ?? 0));
  }

  /** Put photos in the receipt inbox, in one undo entry. Their data is stored first, as a kept photo's is. */
  async addInboxPhotos(kept: KeptPhoto[]): Promise<void> {
    if (!kept.length) return;
    const edits: Edit[] = [];
    const now = Date.now();
    for (const [i, k] of kept.entries()) {
      const id = nanoid();
      await this.repo.putPhotoData(id, k.data);
      const photo: Omit<Photo, keyof Row> = { kind: 'inbox', width: k.width, height: k.height, bytes: k.data.length, addedAt: now + i };
      edits.push({ table: 'photos', id, create: photo });
    }
    await this.commitEdits(edits, `add ${kept.length} ${kept.length === 1 ? 'photo' : 'photos'} to the inbox`);
  }

  /** Take a photo out of the receipt inbox, as one undo entry. */
  removeInboxPhoto(id: string): Promise<void> {
    return this.patchRow<Photo>('photos', id, { deleted: true }, 'remove a photo from the inbox');
  }

  /**
   * An inbox photo is finished: attached to `transactionId` as a receipt, or deleted without one.
   * Not an undo step: quick add folds it into the entry of the row the photo became, with
   * `inboxBack` as its undo, as it does for a folder photo marked done.
   * @returns What the row held before, for `inboxBack`; null, and nothing written, when the photo
   *   is no longer in the inbox (removed or finished on another device and synced here).
   */
  async inboxDone(id: string, transactionId?: string): Promise<InboxPrior | null> {
    const row = this.state.photos.find((p) => p.id === id);
    if (!row || row.deleted || row.kind !== 'inbox') return null;
    const prior: InboxPrior = { kind: row.kind, transactionId: row.transactionId, addedAt: row.addedAt, deleted: row.deleted };
    const patch: Partial<Photo> = transactionId ? { kind: 'receipt', transactionId, addedAt: Date.now() } : { deleted: true };
    await this.writeBatch([{ table: 'photos', id, patch: patch as Partial<Row> }]);
    return prior;
  }

  /** Undoes `inboxDone`: the photo is put back exactly as `prior` says, in the inbox where it was. */
  async inboxBack(id: string, prior: InboxPrior): Promise<void> {
    await this.writeBatch([{ table: 'photos', id, patch: { ...prior } as Partial<Row> }]);
  }

  /**
   * Keep `kept` as the expense report's signature, or remove it with null. The previous signature
   * is tombstoned. Like every setting, this is not an undo step: undoing the photo alone would
   * leave the setting pointing at a removed photo.
   */
  async setSignature(kept: KeptPhoto | null): Promise<void> {
    const report = this.state.settings.report ?? REPORT_DEFAULTS;
    const old = report.signaturePhotoId;
    const ops: BatchOp[] = [];
    let id: string | undefined;
    if (kept) {
      id = nanoid();
      await this.repo.putPhotoData(id, kept.data);
      const photo: Omit<Photo, keyof Row> = { kind: 'signature', width: kept.width, height: kept.height, bytes: kept.data.length, addedAt: Date.now() };
      ops.push({ table: 'photos', id, create: photo });
    }
    if (old && this.state.photos.some((p) => p.id === old)) ops.push({ table: 'photos', id: old, patch: { deleted: true } });
    if (ops.length) await this.writeBatch(ops);
    const { signaturePhotoId: _gone, ...rest } = report;
    await this.updateSettings({ report: id ? { ...rest, signaturePhotoId: id } : rest });
  }

  /** Stamp the day an expense report took these transactions, as one undo entry. */
  async markReported(txIds: string[], on: IsoDate): Promise<void> {
    const ids = [...new Set(txIds)];
    if (!ids.length) return;
    await this.patchRows<Transaction>('transactions', ids.map((id) => ({ id, patch: { reportedOn: on } })), `mark ${ids.length} rows reported`);
  }

  /** Remove one photo. Its data stays on this device, so undo can bring it back and sync it again. */
  removePhoto(id: string): Promise<void> {
    return this.patchRow<Photo>('photos', id, { deleted: true }, 'remove a photo');
  }

  /**
   * A photo's JPEG: this device's copy, else downloaded from the data repo and kept here.
   * @returns `not-synced` when the repo has no file for it yet (the device that attached it has
   *   not uploaded it); `unavailable` without a sync connection or when the download fails.
   */
  async photoData(id: string): Promise<{ ok: true; data: Uint8Array } | { ok: false; reason: 'not-synced' | 'unavailable' }> {
    const repo = this.repo;
    const here = await repo.getPhotoData(id);
    if (here) return { ok: true, data: here };
    const client = this.syncClient;
    if (!client) return { ok: false, reason: 'unavailable' };
    let data: Uint8Array | null;
    try { data = await client.getBytes(photoPath(id)); } catch { return { ok: false, reason: 'unavailable' }; }
    if (!data) return { ok: false, reason: 'not-synced' };
    await repo.putPhotoData(id, data);
    return { ok: true, data };
  }

  /** A transaction's photos, in the order they were added. */
  photosOf(transactionId: string): Photo[] {
    return this.state.photos.filter((p) => p.transactionId === transactionId).sort((a, b) => (a.addedAt ?? 0) - (b.addedAt ?? 0));
  }

  /** Whether quick add starts with "Keep this photo with the transaction" ticked for this category. */
  setKeepPhotos(categoryId: string, on: boolean): Promise<void> {
    return this.patchRow<Category>('categories', categoryId, { keepPhotos: on }, on ? 'keep receipt photos' : 'stop keeping receipt photos');
  }

  /** Delete every listed row in one undo entry. */
  deleteTransactions(ids: string[]): Promise<void> {
    return this.patchRows<Transaction>('transactions', ids.map((id) => ({ id, patch: { deleted: true } })), `delete ${ids.length} transactions`);
  }

  /**
   * `accountId`'s side of every listed row (see setCleared) set to `cleared`, in one undo entry.
   * @param accountId Undefined sets each row's own side, for a list spanning accounts (Review, Search).
   */
  setClearedAll(txIds: string[], accountId: string | undefined, cleared: ClearedState): Promise<void> {
    const items = txIds.map((id) => {
      const tx = this.transaction(id);
      if (accountId === undefined || tx.accountId === accountId) return { id, patch: { cleared } as Partial<Transaction> };
      return { id, patch: { lines: $state.snapshot(tx.lines).map((l) => (l.transferAccountId === accountId ? { ...l, farCleared: cleared } : l)) } as Partial<Transaction> };
    });
    return this.patchRows<Transaction>('transactions', items, `${cleared === 'cleared' ? 'clear' : 'unclear'} ${txIds.length} transactions`);
  }

  /** Cleared state for one side of a row: the owning account's, or a transfer's far side. */
  setCleared(txId: string, accountId: string, cleared: ClearedState): Promise<void> {
    const tx = this.transaction(txId);
    const label = cleared === 'cleared' ? 'clear' : 'unclear';
    if (tx.accountId === accountId) return this.patchRow<Transaction>('transactions', txId, { cleared }, label);
    const lines = $state.snapshot(tx.lines).map((l) => (l.transferAccountId === accountId ? { ...l, farCleared: cleared } : l));
    return this.patchRow<Transaction>('transactions', txId, { lines }, label);
  }

  /** The patch that confirms a `new` row with a target for its single line; throws if a budget line would still lack a category. */
  private confirmPatch(tx: Transaction, target: LineTarget | undefined): Partial<Transaction> {
    const draft: TxDraft = {
      accountId: tx.accountId, date: tx.date, memo: tx.memo, cleared: tx.cleared,
      outflow: tx.amount < 0 ? -tx.amount : 0, inflow: tx.amount > 0 ? tx.amount : 0,
      split: tx.lines.length > 1,
      target: target ?? (tx.lines[0]?.categoryId ? { type: 'category', categoryId: tx.lines[0].categoryId } : { type: 'none' }),
      lines: tx.lines.length > 1 ? tx.lines.map((l) => ({ target: l.categoryId ? { type: 'category' as const, categoryId: l.categoryId } : { type: 'none' as const }, amount: l.amount, memo: l.memo })) : [],
      ...(tx.payeeId ? { payeeId: tx.payeeId } : {}),
    };
    const fields = fieldsFromDraft(draft, this.accountsById());
    if (fields.status !== 'ok') throw new Error('Pick a category first.');
    return { lines: carryTax(tx.lines, fields.lines), status: 'ok' };
  }

  async confirmTransaction(id: string, target?: LineTarget): Promise<void> {
    await this.patchRow<Transaction>('transactions', id, this.confirmPatch(this.transaction(id), target), 'confirm transaction');
  }

  /**
   * Set a row's payee or memo, or both, in one undo entry; its amount, lines and status stay as they are.
   * A different payee takes the old one's place everywhere: every row of the old payee moves to it and
   * the old name becomes its alias, so the next statement carrying that name lands on it too.
   * @param change.payeeName Found by name or alias, created when new; blank takes this row's payee off
   *   and merges nothing; absent keeps it.
   * @param change.memo Absent keeps the memo.
   * @returns How many rows moved to the new payee, this one included; 0 when no merge happened.
   */
  async editPayeeAndMemo(id: string, change: { payeeName?: string; memo?: string }): Promise<{ moved: number }> {
    const tx = this.transaction(id);
    const memo = change.memo === undefined ? {} : { memo: change.memo.trim() };
    const payee = change.payeeName === undefined ? undefined : this.ensurePayee(change.payeeName);
    const old = tx.payeeId ? this.state.payees.find((p) => p.id === tx.payeeId && !p.deleted) : undefined;
    // Payees the user keeps apart are different places: this row moves, its old payee stays.
    if (!payee?.id || !old || payee.id === old.id || this.keptApartFrom(payee.id, old)) {
      const patch = { ...(payee ? { payeeId: payee.id } : {}), ...memo };
      await this.commitEdits([...(payee?.edits ?? []), { table: 'transactions', id, patch: patch as Partial<Row> }], 'edit payee and memo');
      return { moved: 0 };
    }
    const edits = this.foldInto({ id: payee.id, edits: payee.edits }, [old]);
    const moved = edits.filter((e) => e.table === 'transactions').length;
    if (Object.keys(memo).length) edits.push({ table: 'transactions', id, patch: memo as Partial<Row> });
    await this.commitEdits(edits, 'edit payee and memo');
    return { moved };
  }


  async confirmAll(items: { id: string; target?: LineTarget }[]): Promise<void> {
    await this.patchRows<Transaction>('transactions',
      items.map((i) => ({ id: i.id, patch: this.confirmPatch(this.transaction(i.id), i.target) })),
      `confirm ${items.length} transactions`);
  }

  /**
   * Point every listed single-line transaction at `target`, in one undo entry; a row the
   * target completes is confirmed. Splits are skipped (each line has its own target), and so
   * are rows of the target account itself, which cannot transfer to itself. Throws, changing
   * nothing, when the target is invalid for a row (a transfer missing a category is not
   * invalid: that row waits in Review).
   */
  async retargetAll(ids: string[], target: LineTarget): Promise<{ changed: number; skipped: number }> {
    const accounts = this.accountsById();
    const edits: Edit[] = [];
    let skipped = 0;
    for (const id of ids) {
      const tx = this.state.transactions.find((t) => t.id === id && !t.deleted);
      if (!tx || tx.lines.length !== 1 || (target.type === 'transfer' && target.accountId === tx.accountId)) { skipped++; continue; }
      const fields = fieldsFromDraft({
        accountId: tx.accountId, date: tx.date, memo: tx.memo, cleared: tx.cleared,
        outflow: tx.amount < 0 ? -tx.amount : 0, inflow: tx.amount > 0 ? tx.amount : 0, split: false, target, lines: [],
      }, accounts);
      const lines = carryTax(tx.lines, fields.lines.map((l) => ({ ...l, memo: tx.lines[0]!.memo })));
      edits.push({ table: 'transactions', id, patch: { lines, status: fields.status } as Partial<Row> });
    }
    if (edits.length) await this.commitEdits(edits, `change ${edits.length} transactions`);
    return { changed: edits.length, skipped };
  }

  renamePayee(id: string, name: string): Promise<void> {
    const p = this.state.payees.find((x) => x.id === id);
    return this.patchRow<Payee>('payees', id, { name: name.trim() }, `rename ${p?.name ?? 'payee'}`);
  }

  /** Whether an existing payee `id` and `other` are kept apart; a payee not made yet is apart from nothing. */
  private keptApartFrom(id: string, other: Payee): boolean {
    const p = this.state.payees.find((x) => x.id === id);
    return !!p && keptApart(p, other);
  }

  /** Remember that these payees are different places, each from every other: one undo step. */
  keepPayeesApart(ids: string[]): Promise<void> {
    const group = this.state.payees.filter((p) => ids.includes(p.id) && !p.deleted);
    const lists = apartWhenKept(group);
    if (!lists.size) return Promise.resolve();
    return this.commitEdits([...lists].map(([id, apart]) => ({ table: 'payees', id, patch: { apart } as Partial<Row> })), `keep ${group.length} payees apart`);
  }

  /** Forget that two payees were kept apart: they may be grouped and suggested together again. */
  partPayees(a: string, b: string): Promise<void> {
    const pa = this.state.payees.find((p) => p.id === a);
    const pb = this.state.payees.find((p) => p.id === b);
    const lists = pa && pb ? apartWhenParted(pa, pb) : new Map<string, string[]>();
    if (!lists.size) return Promise.resolve();
    return this.commitEdits([...lists].map(([id, apart]) => ({ table: 'payees', id, patch: { apart } as Partial<Row> })), 'stop keeping 2 payees apart');
  }

  /** Point every transaction of the merged payees at the survivor, keep their names as aliases, tombstone them. */
  mergePayees(ids: string[], into: string): Promise<void> {
    const others = ids.filter((id) => id !== into);
    const survivor = this.state.payees.find((p) => p.id === into);
    if (!survivor || !others.length) throw new Error('pick at least two payees');
    return this.commitEdits(this.mergeEdits(this.state.payees.filter((p) => others.includes(p.id)), survivor), `merge ${ids.length} payees`);
  }

  /**
   * The writes that put `payee` (as `ensurePayee` gave it) in place of `old` everywhere. A payee
   * made here is folded into its create, so the merge's alias patch has a row to land on.
   */
  private foldInto(payee: { id: string; edits: Edit[] }, old: Payee[]): Edit[] {
    const created = payee.edits[0];
    const survivor: Pick<Payee, 'id' | 'aliases' | 'receiptLines' | 'apart'> = created
      ? { id: payee.id, aliases: [] }
      : this.state.payees.find((p) => p.id === payee.id)!;
    const merged = this.mergeEdits(old, survivor);
    const survivorPatch = merged.find((e) => e.table === 'payees' && e.id === payee.id)!;
    const edits: Edit[] = merged.filter((e) => e !== survivorPatch);
    edits.unshift(created && 'create' in created
      ? { ...created, create: { ...created.create, ...(survivorPatch as { patch: object }).patch } } as Edit
      : survivorPatch);
    return edits;
  }

  /**
   * Set one payee on several rows, as Review's payee edit does for one: each row's old payee is
   * merged into it (all its rows move, its name becomes an alias). A row with no payee just takes
   * it; a row already on it is left alone. One undo entry.
   * @param payeeName Found by name or alias, created when new.
   * @returns How many ticked rows changed, and how many other rows moved with their payee.
   * @throws Error('Type a payee') for a blank name.
   */
  async setPayeeAll(txIds: string[], payeeName: string): Promise<{ changed: number; moved: number }> {
    const payee = this.ensurePayee(payeeName);
    if (!payee.id) throw new Error('Type a payee');
    const live = new Map(this.state.transactions.filter((t) => !t.deleted).map((t) => [t.id, t]));
    const ids = [...new Set(txIds)].filter((id) => live.has(id));
    const toChange = ids.filter((id) => live.get(id)!.payeeId !== payee.id);
    if (!toChange.length) return { changed: 0, moved: 0 };
    const { oldIds } = payeeFold(this.transactionsSnap, toChange, payee.edits.length ? undefined : payee.id);
    // A payee kept apart from the new one is a different place: its ticked rows move, it stays.
    const old = this.state.payees.filter((p) => oldIds.includes(p.id) && !p.deleted && !this.keptApartFrom(payee.id!, p));
    const edits = old.length ? this.foldInto({ id: payee.id, edits: payee.edits }, old) : [...payee.edits];
    const repointed = new Set(edits.filter((e) => e.table === 'transactions').map((e) => e.id));
    for (const id of toChange) {
      if (!repointed.has(id)) edits.push({ table: 'transactions', id, patch: { payeeId: payee.id } as Partial<Row> });
    }
    const ticked = new Set(toChange);
    const moved = [...repointed].filter((id) => !ticked.has(id)).length;
    await this.commitEdits(edits, `set the payee of ${toChange.length} ${toChange.length === 1 ? 'row' : 'rows'}`);
    return { changed: toChange.length, moved };
  }

  /**
   * The writes that fold `gone` into `survivor`: their rows repointed, their names and aliases and
   * receipt lines added to the survivor's in one patch, then each tombstoned.
   */
  private mergeEdits(gone: Payee[], survivor: Pick<Payee, 'id' | 'aliases' | 'receiptLines' | 'apart'>): Edit[] {
    const ids = new Set(gone.map((p) => p.id));
    const aliases = [...new Set([...survivor.aliases, ...gone.flatMap((p) => [normalisePayeeKey(p.name), ...p.aliases])])];
    const receiptLines = gone.reduce((have, p) => rememberKeys(have, [...(p.receiptLines ?? [])]), [...(survivor.receiptLines ?? [])]);
    // A survivor made in this edit is not in the table yet; it still takes the merged payees' lists.
    const pool = [...this.state.payees.filter((p) => p.id !== survivor.id), { name: '', note: '', updatedAt: 0, deleted: false, ...survivor } as Payee];
    const apart = apartAfterMerge(pool, [...ids], survivor.id);
    const edits: Edit[] = this.state.transactions
      .filter((t) => t.payeeId && ids.has(t.payeeId))
      .map((t) => ({ table: 'transactions', id: t.id, patch: { payeeId: survivor.id } as Partial<Row> }));
    const survivorPatch: Partial<Payee> = { aliases };
    if (receiptLines.length) survivorPatch.receiptLines = receiptLines;
    if (apart.has(survivor.id)) survivorPatch.apart = apart.get(survivor.id);
    edits.push({ table: 'payees', id: survivor.id, patch: survivorPatch as unknown as Partial<Row> });
    for (const [id, list] of apart) if (id !== survivor.id) edits.push({ table: 'payees', id, patch: { apart: list } as Partial<Row> });
    for (const p of gone) edits.push({ table: 'payees', id: p.id, patch: { deleted: true } });
    return edits;
  }


  // ── file import (phase 4) ───────────────────────────────────────────────

  /** Everything the import planners read; a snapshot so the planners see plain rows. */
  importState() {
    return { transactions: this.transactionsSnap, payees: this.payeesSnap, claims: this.claimsSnap, accountsById: this.accountsById() };
  }

  /** One file's worth of creates and patches as one undo entry. */
  applyEdits(edits: Edit[], label: string): Promise<void> {
    return this.commitEdits(edits, label);
  }

  /** Not undoable on purpose: which bank file belongs to which account is bookkeeping, not a user edit. */
  async rememberAccountRef(accountId: string, externalRef: string): Promise<void> {
    await this.writePatch('accounts', accountId, { externalRef } as Partial<Row>);
  }

  async saveProfile(profile: Omit<CsvProfile, keyof Row> & { id?: string }): Promise<CsvProfile> {
    const existing = profile.id ? this.state.profiles.find((p) => p.id === profile.id) : undefined;
    if (existing) { await this.writePatch('profiles', existing.id, profile as Partial<Row>); return this.state.profiles.find((p) => p.id === existing.id)!; }
    const row = await this.repo.create<CsvProfile>('profiles', profile);
    this.applyToMirror('profiles', row);
    this.touched();
    return row;
  }

  async updateSettings(patch: Partial<Settings>): Promise<void> {
    const updatedAt = await this.repo.updateSettings(patch);
    Object.assign(this.state.settings, patch);
    this.state.settingsUpdatedAt = updatedAt;
    this.touched();
  }

  // ── loans and tracking balances (spec §4.8) ─────────────────────────────

  async setLoanTerms(accountId: string, loan: LoanTerms): Promise<void> {
    const name = this.state.accounts.find((a) => a.id === accountId)?.name ?? 'loan';
    await this.patchRow<Account>('accounts', accountId, { loan }, `loan terms ${name}`);
    await this.runInterestSweep();
  }

  /**
   * The payee and category a balance adjustment on this account starts from: the remembered
   * ones for tracking accounts (investment drift), a plain "Balance adjustment" for a loan or
   * an asset, whose corrections and revaluations are not investment income.
   */
  adjustmentMemory(accountId: string): { payeeName: string; categoryId?: string } {
    if (this.plainAdjustment(accountId)) return { payeeName: 'Balance adjustment' };
    return this.state.settings.adjustment ?? { payeeName: 'Balance adjustment' };
  }

  /** A loan or an asset adjusts with a plain row and never touches the investment memory. */
  private plainAdjustment(accountId: string): boolean {
    const kind = this.state.accounts.find((a) => a.id === accountId)?.kind;
    return kind === 'loan' || kind === 'asset';
  }

  /**
   * The edits for one balance adjustment of `delta` dated `date`, booked to the account's
   * adjustmentMemory, so an import can square its account in the same undo entry.
   */
  adjustmentEdits(accountId: string, delta: Cents, date: string): Edit[] {
    const adj = this.adjustmentMemory(accountId);
    const payee = this.ensurePayee(adj.payeeName);
    const line = { amount: delta, memo: '', ...(adj.categoryId ? { categoryId: adj.categoryId } : {}) };
    return [...payee.edits, { table: 'transactions', id: nanoid(), create: {
      accountId, date, memo: '', amount: delta, cleared: 'cleared', status: 'ok',
      source: { kind: 'manual', batchId: 'adjustment' }, lines: [line], ...(payee.id ? { payeeId: payee.id } : {}),
    } as Omit<Transaction, keyof Row> }];
  }

  /**
   * Post the interest rows loans without statements are owed up to today. A
   * sweep, not a user action: no undo entry, and idempotent by row id so two
   * devices or two triggers agree.
   */
  async runInterestSweep(today: string = todayKey()): Promise<number> {
    if (!this.repo) return 0;
    const ops: BatchOp[] = [];
    let payeeId: string | undefined;
    for (const a of this.state.accounts) {
      if (a.kind !== 'loan' || !a.loan?.generateInterest || a.closed) continue;
      const candidates = dueInterest($state.snapshot(a), this.transactionsSnap, today);
      if (!candidates.length) continue;
      // The mirror holds living rows only; a month whose row was deleted is still posted.
      const onDisk = await this.repo.existingIds('transactions', candidates.map((d) => d.id));
      const due = candidates.filter((d) => !onDisk.has(d.id));
      if (!due.length) continue;
      if (!payeeId) {
        const p = await this.autoPayee('Interest');
        payeeId = p.id;
        ops.push(...p.edits.map(toBatchOp));
      }
      for (const d of due) {
        ops.push({ table: 'transactions', id: d.id, create: {
          accountId: a.id, date: d.date, memo: 'Interest', amount: d.amount, cleared: 'cleared', status: 'ok',
          source: { kind: 'manual', batchId: 'interest' }, lines: [{ amount: d.amount, memo: '' }], payeeId,
        } as Omit<Transaction, keyof Row> });
      }
    }
    if (ops.length) await this.writeBatch(ops);
    return ops.filter((o) => o.table === 'transactions').length;
  }

  /** Make a tracking account show `target` by writing one adjustment for the difference; remembers the payee and category. */
  async setBalance(accountId: string, target: Cents, payeeName: string, categoryId?: string): Promise<Transaction | null> {
    const loan = this.state.accounts.find((a) => a.id === accountId)?.kind === 'loan';
    // A loan shows what is owed as negative; a statement's positive "owed" means the same.
    if (loan) target = -Math.abs(target);
    // The adjustment is dated today, so it squares today's balance; a future-dated row counts on its own day.
    const working = accountBalances(this.accountsSnap, this.transactionsSnap, todayKey()).get(accountId)?.working ?? 0;
    const delta = target - working;
    // The memory serves investment drift; a loan's or an asset's adjustment must not replace it.
    if (!this.plainAdjustment(accountId)) await this.updateSettings({ adjustment: { payeeName, ...(categoryId ? { categoryId } : {}) } });
    if (!delta) return null;
    const draft: TxDraft = {
      ...emptyDraft(accountId, todayKey()), cleared: 'cleared',
      inflow: delta > 0 ? delta : 0, outflow: delta < 0 ? -delta : 0,
      target: categoryId ? { type: 'category', categoryId } : { type: 'none' },
    };
    return this.addFromDraft(draft, 'adjustment', payeeName);
  }

  /** Loans with a repayment window that need attention on `today`: a year due within six months, or missed. */
  repaymentAlerts(today: string = todayKey()): RepaymentAlert[] {
    return repaymentAlerts(this.accountsSnap, this.transactionsSnap, today);
  }

  /**
   * Record a missed year's shortfall as added to income: one row into the loan dated the
   * year's deadline, which lowers what is owed as the tax rules do. Nothing when the year is
   * not missed on `today` (already paid, recorded, or its deadline not yet passed).
   */
  async recordShortfall(accountId: string, year: number, today: string = todayKey()): Promise<void> {
    const account = this.accountsSnap.find((a) => a.id === accountId);
    const y = account ? repaymentYears(account, this.transactionsSnap, today).find((x) => x.year === year) : undefined;
    if (!account || !y?.missed) return;
    const payee = this.ensurePayee('Added to income');
    await this.commitEdits([...payee.edits, { table: 'transactions', id: nanoid(), create: {
      accountId, date: y.deadline, memo: `${year} minimum not repaid; added to ${year} income`, amount: y.remaining,
      cleared: 'cleared', status: 'ok', source: { kind: 'manual', batchId: `${SHORTFALL_BATCH}${year}` },
      lines: [{ amount: y.remaining, memo: '' }], ...(payee.id ? { payeeId: payee.id } : {}),
    } as Omit<Transaction, keyof Row> }], `record ${year} shortfall for ${account.name}`);
  }

  // ── crypto prices (design 2026-12-12) ───────────────────────────────────

  /** Test seam: the CAD price source. */
  priceFetcher: (coinIds: string[]) => Promise<Map<string, number>> = (coinIds) => fetchCadPrices(coinIds);

  /**
   * Price runs queue behind each other. A run plans its edits from the rows as they stand
   * after its fetch; overlapping runs would plan against rows the other is about to write,
   * and a planned create over a row written meanwhile is silently skipped by the repo.
   */
  private priceQueue: Promise<unknown> = Promise.resolve();
  private queuePriceRun<T>(work: () => Promise<T>): Promise<T> {
    const run = this.priceQueue.then(work);
    this.priceQueue = run.catch(() => {});
    return run;
  }

  /** Set or clear the coin a tracking account holds. Past rows keep their CAD amounts; the next update uses this. */
  setCrypto(accountId: string, crypto: CryptoHolding | undefined): Promise<void> {
    const name = this.state.accounts.find((a) => a.id === accountId)?.name ?? 'account';
    return this.patchRow<Account>('accounts', accountId, { crypto }, crypto ? `holding in ${name}` : `stop pricing ${name}`);
  }

  /** Distinct coins held by accounts a price update covers. */
  private heldCoins(): string[] {
    return [...new Set(this.state.accounts.filter(isPriced).map((a) => a.crypto!.coinId))];
  }

  /**
   * Fetch prices and turn each account's day row into an edit: patch a living row, revive a
   * tombstoned one, create a missing one, and tombstone a living row the balance no longer
   * needs. Each row takes the payee and category on its account's holding. Throws the price
   * client's error.
   */
  private async priceEdits(today: IsoDate): Promise<{ edits: Edit[]; updated: number; missing: string[] }> {
    const coins = this.heldCoins();
    if (!coins.length) return { edits: [], updated: 0, missing: [] };
    const prices = await this.priceFetcher(coins);
    // The mirror holds living rows only; a day row the owner deleted is still on disk. Read
    // before planning, so the plan below runs from the mirror with no await in between.
    const priced = this.state.accounts.filter(isPriced);
    const onDisk = await this.repo.rowsOnDisk('transactions', priced.map((a) => priceRowId(a.id, today)));
    // Payees resolve by a name-derived id so two devices write one payee; resolved up front,
    // once per name, because autoPayee reads the disk and the planning below must not wait.
    const payees = new Map<string, { id?: string; edits: Edit[] }>();
    for (const acc of priced) {
      const key = normalisePayeeKey(acc.crypto!.payeeName);
      if (!payees.has(key)) payees.set(key, await this.autoPayee(acc.crypto!.payeeName));
    }
    const adjustments = priceAdjustments(this.accountsSnap, this.transactionsSnap, prices, today);
    const used = new Set<string>();
    const accounts = new Map(this.state.accounts.map((acc) => [acc.id, acc]));
    const edits: Edit[] = [];
    for (const a of adjustments) {
      const { payeeName, categoryId } = accounts.get(a.accountId)!.crypto!;
      const live = this.state.transactions.some((t) => t.id === a.id);
      if (!a.amount) {
        if (live) edits.push({ table: 'transactions', id: a.id, patch: { deleted: true } as Partial<Row> });
        continue;
      }
      const key = normalisePayeeKey(payeeName);
      used.add(key);
      const payee = payees.get(key)!;
      const fields: Partial<Transaction> = {
        memo: a.memo, amount: a.amount, payeeId: payee.id,
        lines: [{ amount: a.amount, memo: '', ...(categoryId ? { categoryId } : {}) }],
      };
      if (live) edits.push({ table: 'transactions', id: a.id, patch: fields as Partial<Row> });
      else if (onDisk.has(a.id)) {
        const tomb = onDisk.get(a.id) as unknown as Record<string, unknown>;
        const prior = Object.fromEntries(Object.keys(fields).map((k) => [k, tomb[k]])) as Partial<Row>;
        edits.push({ table: 'transactions', id: a.id, revive: fields as Partial<Row>, prior });
      }
      else edits.push({ table: 'transactions', id: a.id, create: {
        ...fields, accountId: a.accountId, date: a.date, cleared: 'cleared', status: 'ok', source: { kind: 'manual', batchId: 'prices' },
      } as Omit<Transaction, keyof Row> });
    }
    // Only payees a written row points at; the rest would be created or revived for nothing.
    edits.unshift(...[...used].flatMap((k) => payees.get(k)!.edits));
    return { edits, updated: adjustments.length, missing: coins.filter((c) => !prices.has(c)) };
  }

  /** Keys (`photoKey`) of receipt photos finished in quick add on this device. */
  async receiptPhotosDone(): Promise<Set<string>> {
    return new Set((await this.repo.getDevice<string[]>('receiptPhotosDone')) ?? []);
  }

  /** Remembers a receipt photo as finished, on this device only: photos live on one computer. */
  async markReceiptPhotoDone(key: string): Promise<void> {
    const done = await this.receiptPhotosDone();
    done.add(key);
    await this.repo.setDevice('receiptPhotosDone', [...done]);
  }

  /** Forgets that a receipt photo was finished, so the folder shows it again: undoing what finished it. */
  async unmarkReceiptPhotoDone(key: string): Promise<void> {
    const done = await this.receiptPhotosDone();
    if (done.delete(key)) await this.repo.setDevice('receiptPhotosDone', [...done]);
  }

  /**
   * The "Update prices" button: every held coin's CAD price, one day row per account, one
   * undo entry. Counts as this device's refresh for the day.
   * @returns How many accounts were priced, and coin ids the source had no price for.
   * @throws The price client's plain-words error; nothing is written then.
   */
  updatePrices(today: IsoDate = todayKey()): Promise<{ updated: number; missing: string[] }> {
    return this.queuePriceRun(async () => {
      const { edits, updated, missing } = await this.priceEdits(today);
      if (edits.length) await this.commitEdits(edits, 'update prices');
      await this.repo.setDevice('pricesLastRun', today);
      return { updated, missing };
    });
  }

  /**
   * At most one price update a day per device, on boot and on returning to the tab. A
   * background refresh, not a user action: no undo entry, and a failed fetch stays quiet
   * and leaves the day unmarked so the next visit tries again.
   */
  refreshPricesDaily(today: IsoDate = todayKey()): Promise<void> {
    return this.queuePriceRun(async () => {
      if (!this.repo || !this.heldCoins().length) return;
      if ((await this.repo.getDevice<string>('pricesLastRun')) === today) return;
      let result: Awaited<ReturnType<AppStore['priceEdits']>>;
      try { result = await this.priceEdits(today); } catch { return; }
      if (result.edits.length) await this.writeBatch([...result.edits, ...photosFollow(result.edits, this.state.photos)].map(toBatchOp));
      await this.repo.setDevice('pricesLastRun', today);
    });
  }

  // ── budget management (phase 3a) ────────────────────────────────────────

  private category(id: string): Category {
    const c = this.state.categories.find((x) => x.id === id);
    if (!c) throw new Error(`no category ${id}`);
    return c;
  }

  private group(id: string): CategoryGroup {
    const g = this.state.groups.find((x) => x.id === id);
    if (!g) throw new Error(`no group ${id}`);
    return g;
  }

  setGoal(categoryId: string, goal: Cents): Promise<void> {
    return this.patchRow<Category>('categories', categoryId, { goal }, `goal ${this.categoryName(categoryId)}`);
  }

  /** Adopt suggested goals for several categories at once; one undo entry. */
  setGoals(goals: { categoryId: string; goal: Cents }[]): Promise<void> {
    return this.patchRows<Category>('categories', goals.map((g) => ({ id: g.categoryId, patch: { goal: g.goal } })), 'adopt suggested goals');
  }

  async fillGoal(categoryId: string, month: MonthKey): Promise<void> {
    const c = this.category(categoryId);
    if (c.goal <= this.assignedOf(month)(categoryId)) return;
    await this.applyAssignments([{ categoryId, month, amount: c.goal }], `fill ${c.name}`);
  }

  /** Every visible category up to its goal; returns what it took from Ready to Assign. */
  async fillAllGoals(month: MonthKey): Promise<Cents> {
    const { patches, total } = fillPatches(this.state.categories, this.state.groups, this.assignedOf(month), month);
    await this.applyAssignments(patches, 'fill all goals');
    return total;
  }

  moveMoney(from: MoveEnd, to: MoveEnd, month: MonthKey, amount: Cents): Promise<void> {
    return this.applyAssignments(movePatches(from, to, month, amount, this.assignedOf(month)), `move ${formatMoney(amount)}`);
  }

  addCategory(groupId: string, name: string): Promise<Category> {
    const sortOrder = Math.max(-1, ...this.state.categories.filter((c) => c.groupId === groupId).map((c) => c.sortOrder)) + 1;
    return this.createRow<Category>('categories', { groupId, name, goal: 0, sortOrder, hidden: false, note: '' }, `add ${name}`);
  }

  renameCategory(id: string, name: string): Promise<void> {
    return this.patchRow<Category>('categories', id, { name }, `rename ${this.category(id).name}`);
  }

  setCategoryHidden(id: string, hidden: boolean): Promise<void> {
    return this.patchRow<Category>('categories', id, { hidden }, `${hidden ? 'hide' : 'unhide'} ${this.category(id).name}`);
  }

  addGroup(name: string): Promise<CategoryGroup> {
    const sortOrder = Math.max(-1, ...this.state.groups.map((g) => g.sortOrder)) + 1;
    return this.createRow<CategoryGroup>('groups', { name, sortOrder, hidden: false }, `add group ${name}`);
  }

  renameGroup(id: string, name: string): Promise<void> {
    return this.patchRow<CategoryGroup>('groups', id, { name }, `rename ${this.group(id).name}`);
  }

  setGroupHidden(id: string, hidden: boolean): Promise<void> {
    return this.patchRow<CategoryGroup>('groups', id, { hidden }, `${hidden ? 'hide' : 'unhide'} ${this.group(id).name}`);
  }

  private async restoreAssigned(categoryId: string, month: MonthKey, prior: Cents | undefined): Promise<void> {
    if (prior !== undefined) { await this.writeAssigned(categoryId, month, prior); return; }
    // writePatch tombstones, drops the row from the mirror and requests a sync in one go.
    await this.writePatch('assignments', assignmentId(categoryId, month), { deleted: true });
  }
}

export const app = new AppStore();
