/**
 * Persistence gateway: the only code that touches IndexedDB.
 *
 * Invariants the sync layer will depend on (PB §2.3, §2.4):
 * - every create stamps id/updatedAt/editedAt; every write restamps with nextStamp
 * - deletes are tombstones, never physical removals
 * - loadState() returns living rows only
 * - a patch is one read-modify-write inside one rw transaction
 */
import { nanoid } from 'nanoid';
import type { Table } from 'dexie';
import {
  assignmentId, DEFAULT_SETTINGS,
  type Account, type Assignment, type Category, type CategoryGroup, type Cents, type CsvProfile, type MonthKey,
  type Payee, type Photo, type Row, type Settings, type ShareClaim, type SheetRowLink, type Transaction, type YnabHistory,
} from '../domain/types';
import type { MagpieDb } from './db';
import { canonical, supersedes } from '../sync/merge';
import { ROW_TABLES } from '../sync/files';

export type TableName =
  | 'accounts' | 'groups' | 'categories' | 'assignments' | 'transactions'
  | 'payees' | 'claims' | 'profiles' | 'history' | 'sheetRows' | 'photos';

export interface AppState {
  accounts: Account[];
  groups: CategoryGroup[];
  categories: Category[];
  assignments: Assignment[];
  transactions: Transaction[];
  payees: Payee[];
  claims: ShareClaim[];
  profiles: CsvProfile[];
  history: YnabHistory[];
  sheetRows: SheetRowLink[];
  photos: Photo[];
  settings: Settings;
  /** Merge key for the settings singleton; 0 = never written. */
  settingsUpdatedAt: number;
}

export interface Snapshot {
  accounts: Account[];
  groups: CategoryGroup[];
  categories: Category[];
  assignments: Assignment[];
  transactions: Transaction[];
  payees: Payee[];
  claims: ShareClaim[];
  profiles: CsvProfile[];
  history: YnabHistory[];
  sheetRows: SheetRowLink[];
  photos: Photo[];
  settings: Partial<Settings>;
  settingsUpdatedAt: number;
}

/**
 * Now, or one tick past what the row already claims. updatedAt is the merge
 * key; a write that lowers it loses to the copy it meant to replace, so a
 * change must always supersede what it changed, even a future-stamped row.
 */
export function nextStamp(current: number): number {
  return Math.max(Date.now(), current + 1);
}

export function stampNew(): { id: string; updatedAt: number; editedAt: number; deleted: false } {
  const now = Date.now();
  return { id: nanoid(), updatedAt: now, editedAt: now, deleted: false };
}

type Stamped<T> = { data: T; updatedAt: number };

export type BatchOp =
  | { table: TableName; id: string; patch: Partial<Row> }
  | { table: TableName; id: string; create: Omit<Row, keyof Row> };

export class Repo {
  constructor(private db: MagpieDb) {}

  private table<T extends Row>(name: TableName): Table<T, string> {
    return this.db[name] as unknown as Table<T, string>;
  }

  async loadState(): Promise<AppState> {
    const [accounts, groups, categories, assignments, transactions, payees, claims, profiles, history, sheetRows, photos, settingsRow] = await Promise.all([
      this.db.accounts.toArray(), this.db.groups.toArray(), this.db.categories.toArray(),
      this.db.assignments.toArray(), this.db.transactions.toArray(), this.db.payees.toArray(),
      this.db.claims.toArray(), this.db.profiles.toArray(), this.db.history.toArray(),
      this.db.sheetRows.toArray(), this.db.photos.toArray(), this.db.kv.get('settings'),
    ]);
    const live = <T extends Row>(rows: T[]) => rows.filter((r) => !r.deleted);
    const s = (settingsRow?.value ?? { data: {}, updatedAt: 0 }) as Stamped<Partial<Settings>>;
    return {
      accounts: live(accounts), groups: live(groups), categories: live(categories),
      assignments: live(assignments), transactions: live(transactions), payees: live(payees),
      claims: live(claims), profiles: live(profiles), history: live(history), sheetRows: live(sheetRows), photos: live(photos),
      settings: { ...DEFAULT_SETTINGS, ...s.data },
      settingsUpdatedAt: s.updatedAt,
    };
  }

  async isEmpty(): Promise<boolean> {
    const counts = await Promise.all([this.db.accounts.count(), this.db.categories.count(), this.db.transactions.count()]);
    return counts.every((c) => c === 0);
  }

  /** A draft may bring its own id (deterministic rows do). */
  async create<T extends Row>(table: TableName, draft: Omit<T, keyof Row> & { id?: string }): Promise<T> {
    const row = { ...stampNew(), ...draft } as unknown as T;
    await this.table<T>(table).put(row);
    return row;
  }

  /**
   * Read-modify-put inside one rw transaction: a sync write-back can commit a
   * newer merged row in the gap, and a patch built on a stale read would
   * erase that merge with a stamp high enough to propagate the erasure.
   * put() rather than update() so optional keys can be cleared reliably.
   */
  async patch<T extends Row>(table: TableName, id: string, patch: Partial<T>): Promise<T | undefined> {
    const t = this.table<T>(table);
    return this.db.transaction('rw', t, async () => {
      const row = await t.get(id);
      if (!row) return undefined;
      const next = { ...row, ...patch, updatedAt: nextStamp(row.updatedAt), editedAt: Date.now() } as T;
      await t.put(next);
      return next;
    });
  }

  /**
   * Several creates and patches, across tables, in ONE rw transaction. Each
   * patch is still a read-modify-write against the row as it is on disk at
   * that moment. Returns the rows as written, in order, so the caller can
   * update its mirror in one pass.
   */
  async applyBatch(ops: BatchOp[]): Promise<{ table: TableName; row: Row }[]> {
    const names = [...new Set(ops.map((o) => o.table))];
    const out: { table: TableName; row: Row }[] = [];
    await this.db.transaction('rw', names.map((n) => this.table(n)), async () => {
      for (const op of ops) {
        const t = this.table(op.table);
        if ('create' in op) {
          // A create is a claim that the id is new. If a row already exists on disk, live or
          // tombstoned, putting over it would resurrect a deletion with a stamp that wins
          // everywhere; the caller's view was stale, so the create is skipped.
          if (await t.get(op.id)) continue;
          const row = { ...stampNew(), ...op.create, id: op.id } as Row;
          await t.put(row);
          out.push({ table: op.table, row });
        } else {
          const row = await t.get(op.id);
          if (!row) continue;
          const next = { ...row, ...op.patch, updatedAt: nextStamp(row.updatedAt), editedAt: Date.now() } as Row;
          await t.put(next);
          out.push({ table: op.table, row: next });
        }
      }
    });
    return out;
  }

  async remove(table: TableName, id: string): Promise<void> {
    await this.patch(table, id, { deleted: true } as Partial<Row>);
  }

  /** Upsert by deterministic id so two devices assigning the same month collapse into one row. */
  async putAssignment(categoryId: string, month: MonthKey, amount: Cents): Promise<Assignment> {
    const id = assignmentId(categoryId, month);
    return this.db.transaction('rw', this.db.assignments, async () => {
      const prior = await this.db.assignments.get(id);
      const row: Assignment = {
        id, categoryId, month, amount,
        updatedAt: nextStamp(prior?.updatedAt ?? 0), editedAt: Date.now(), deleted: false,
      };
      await this.db.assignments.put(row);
      return row;
    });
  }

  async getSettings(): Promise<Settings> {
    const row = await this.db.kv.get('settings');
    const s = (row?.value ?? { data: {} }) as Stamped<Partial<Settings>>;
    return { ...DEFAULT_SETTINGS, ...s.data };
  }

  /** Sparse on purpose: only explicit choices are stored; defaults apply on read (PB §2.3). */
  async updateSettings(patch: Partial<Settings>): Promise<number> {
    return this.db.transaction('rw', this.db.kv, async () => {
      const row = await this.db.kv.get('settings');
      const prior = (row?.value ?? { data: {}, updatedAt: 0 }) as Stamped<Partial<Settings>>;
      const updatedAt = nextStamp(prior.updatedAt);
      await this.db.kv.put({ key: 'settings', value: { data: { ...prior.data, ...patch }, updatedAt } });
      return updatedAt;
    });
  }

  /** Every row of every table, tombstones included, plus sparse settings: the JSON export and, later, sync. */
  async loadSnapshot(): Promise<Snapshot> {
    const [accounts, groups, categories, assignments, transactions, payees, claims, profiles, history, sheetRows, photos, settingsRow] = await Promise.all([
      this.db.accounts.toArray(), this.db.groups.toArray(), this.db.categories.toArray(), this.db.assignments.toArray(),
      this.db.transactions.toArray(), this.db.payees.toArray(), this.db.claims.toArray(), this.db.profiles.toArray(),
      this.db.history.toArray(), this.db.sheetRows.toArray(), this.db.photos.toArray(), this.db.kv.get('settings'),
    ]);
    const s = (settingsRow?.value ?? { data: {}, updatedAt: 0 }) as Stamped<Partial<Settings>>;
    return { accounts, groups, categories, assignments, transactions, payees, claims, profiles, history, sheetRows, photos, settings: s.data, settingsUpdatedAt: s.updatedAt };
  }

  /** Write settings and their stamp exactly as given: a backup restore keeps the merge key it had. */
  async restoreSettings(data: Partial<Settings>, updatedAt: number): Promise<void> {
    await this.db.kv.put({ key: 'settings', value: { data: { ...data }, updatedAt } });
  }

  /**
   * Write-back after a sync merge (PB §2.6). Not a swap: the merge ran against
   * a snapshot read seconds earlier, so every incoming row is re-checked with
   * the merge rule against what is on disk NOW, inside one transaction. A
   * user edit made during the cycle survives; a tombstone is overruled only by
   * a genuinely newer edit.
   */
  async replaceAll(snap: Snapshot): Promise<void> {
    const tables = ROW_TABLES.map((t) => this.table(t));
    await this.db.transaction('rw', [...tables, this.db.kv], async () => {
      for (const t of ROW_TABLES) {
        const table = this.table(t);
        const mine = new Map((await table.toArray()).map((r) => [r.id, r]));
        const writes = (snap[t] as Row[]).filter((r) => { const m = mine.get(r.id); return !m || supersedes(r, m); });
        if (writes.length) await table.bulkPut(writes);
      }
      const row = await this.db.kv.get('settings');
      const prior = (row?.value ?? { data: {}, updatedAt: 0 }) as Stamped<Partial<Settings>>;
      const newer = snap.settingsUpdatedAt > prior.updatedAt
        || (snap.settingsUpdatedAt === prior.updatedAt && canonical(snap.settings) < canonical(prior.data));
      if (newer) await this.db.kv.put({ key: 'settings', value: { data: { ...snap.settings }, updatedAt: snap.settingsUpdatedAt } });
    });
  }

  /** Every row of one table, tombstones included. */
  async allRows(table: TableName): Promise<Row[]> {
    return this.table(table).toArray();
  }

  /** Which of the given ids exist on disk, tombstones included. */
  /** Rows by id as they are on disk, tombstones included; missing ids are absent from the map. */
  async rowsOnDisk(table: TableName, ids: string[]): Promise<Map<string, Row>> {
    const rows = await this.table(table).bulkGet(ids);
    return new Map(rows.filter((r): r is Row => !!r).map((r) => [r.id, r]));
  }

  async existingIds(table: TableName, ids: string[]): Promise<Set<string>> {
    const rows = await this.table(table).bulkGet(ids);
    return new Set(rows.filter((r): r is Row => !!r).map((r) => r.id));
  }

  /** Keep a photo's JPEG on this device. */
  async putPhotoData(id: string, data: Uint8Array): Promise<void> {
    await this.db.photoData.put({ id, data });
  }

  /** A photo's JPEG as kept on this device, if it is. */
  async getPhotoData(id: string): Promise<Uint8Array | undefined> {
    return (await this.db.photoData.get(id))?.data;
  }

  /** Ids of every photo whose JPEG this device holds. */
  async photoDataIds(): Promise<Set<string>> {
    return new Set((await this.db.photoData.toCollection().primaryKeys()) as string[]);
  }

  /** Device-local values (the sync token, the file cache): never in a snapshot, never in a backup. */
  async getDevice<T>(key: string): Promise<T | undefined> {
    return (await this.db.device.get(key))?.value as T | undefined;
  }

  async setDevice(key: string, value: unknown): Promise<void> {
    if (value === undefined) await this.db.device.delete(key);
    else await this.db.device.put({ key, value });
  }

  /** Change a device-local value from what it holds at that moment, in one transaction; resolves to the new value. */
  async updateDevice<T>(key: string, change: (now: T | undefined) => T): Promise<T> {
    return this.db.transaction('rw', this.db.device, async () => {
      const value = change((await this.db.device.get(key))?.value as T | undefined);
      await this.db.device.put({ key, value });
      return value;
    });
  }

  /** Drop the whole database. The caller must open a fresh one afterwards. */
  async deleteDatabase(): Promise<void> {
    await this.db.delete();
  }

  /** Bulk write of already-stamped rows across tables, all or nothing. */
  async importRows(rows: Partial<Record<TableName, Row[]>>): Promise<void> {
    const names = Object.keys(rows) as TableName[];
    const tables = names.map((n) => this.table(n));
    await this.db.transaction('rw', tables, async () => {
      for (const n of names) await this.table(n).bulkPut(rows[n]!);
    });
  }
}
