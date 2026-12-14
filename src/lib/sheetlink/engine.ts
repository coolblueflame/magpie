/**
 * The shared sheet's sync loop (design D§4.4), beside the GitHub SyncEngine and shaped
 * like it: a debounced trigger, one cycle at a time with a trailing re-run, and nothing
 * written once disposed. A cycle reads the tabs it needs, plans, writes the plan's local
 * edits, sends the sheet writes, then plans again on what the script returned so the
 * hashes of what landed are recorded. Every failure leaves local data as it was.
 */
import type { PlanEdit } from '../domain/importPlan';
import { planSheetLink, yearsToRead, type SheetFlag, type SheetLinkInput } from '../domain/sheetLink';
import type { IsoDate } from '../domain/types';
import { todayKey } from '../domain/month';
import type { SheetClientLike } from './client';
import { SCRIPT_VERSION, type ScriptResponse, type TabState } from './protocol';

export type { SheetClientLike } from './client';

export type SheetLinkStatus = 'disabled' | 'idle' | 'working' | 'error' | 'offline';

export interface SheetEngineDeps {
  client: SheetClientLike;
  /** Read from the store at cycle time, and again after each write; null when the link is not set up. */
  input: () => Promise<Omit<SheetLinkInput, 'tabs'> | null> | Omit<SheetLinkInput, 'tabs'> | null;
  /** The store's non-undoable write path. */
  write: (edits: PlanEdit[]) => Promise<void>;
  debounceMs?: number;
  today?: () => IsoDate;
}

/** A plan's writes depend on what the previous apply returned; an ordinary cycle applies once, a year move at most twice. */
const MAX_APPLY_ROUNDS = 3;

class ScriptError extends Error {}

/** What is wrong with a script response, in words for the user, or null when it can be used. */
export function scriptProblem(res: ScriptResponse): string | null {
  if (!res.ok) {
    if (res.error === 'wrong secret') return "The sheet's script refused the secret. Check it matches the script's SECRET property.";
    if (res.error === 'busy') return 'The shared sheet is busy with another write. Magpie tries again on the next sync.';
    return res.error;
  }
  if (res.version < SCRIPT_VERSION) return "The sheet's script is out of date. Re-paste it from docs/SHEET-LINK-SETUP.md.";
  return null;
}

export class SheetLinkEngine {
  status: SheetLinkStatus = 'idle';
  detail = '';
  flags: SheetFlag[] = [];
  onStatus?: (status: SheetLinkStatus, detail: string, flags: SheetFlag[]) => void;

  private timer: ReturnType<typeof setTimeout> | undefined;
  private running = false;
  private pending = false;
  private disposed = false;

  constructor(private deps: SheetEngineDeps) {}

  private setStatus(status: SheetLinkStatus, detail = ''): void {
    if (this.disposed) return;
    this.status = status;
    this.detail = detail;
    this.onStatus?.(status, detail, this.flags);
  }

  /** Debounced trigger: call after every write that may touch a shared transaction. */
  requestSync(): void {
    if (this.disposed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.syncNow(), this.deps.debounceMs ?? 4000);
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
  }

  /** One cycle; if one is mid-flight, queues a trailing run instead. */
  async syncNow(): Promise<void> {
    if (this.disposed) return;
    if (this.running) { this.pending = true; return; }
    this.running = true;
    clearTimeout(this.timer);
    this.setStatus('working');
    try {
      await this.cycle();
      this.setStatus('idle');
    } catch (e) {
      // Only a network TypeError means offline; any other is a bug in the cycle and must say so.
      if (e instanceof TypeError && /fetch|network|load failed|connection/i.test(e.message)) {
        this.setStatus('offline', "The shared sheet's script could not be reached.");
      } else {
        this.setStatus('error', e instanceof Error ? e.message : String(e));
      }
    } finally {
      this.running = false;
      if (this.pending && !this.disposed) { this.pending = false; void this.syncNow(); }
    }
  }

  private check(res: ScriptResponse): TabState[] {
    const problem = scriptProblem(res);
    if (problem || !res.ok) throw new ScriptError(problem ?? '');
    return res.tabs;
  }

  private async cycle(): Promise<void> {
    const gone = () => this.disposed;
    const first = await this.deps.input();
    if (gone()) return;
    if (!first) throw new ScriptError('Choose the partner\'s account for the shared sheet in Settings first.');
    const years = yearsToRead(first.transactions, first.links, (this.deps.today ?? todayKey)(), first.personAccountId, first.cutoverMonth);
    const tabs = new Map(this.check(await this.deps.client.send({ op: 'read', years })).map((t) => [t.year, t]));
    if (gone()) return;
    // Absent on the first plan; after each apply, the rows it upserted, so the next plan
    // records what the sheet made of them instead of writing them again.
    let justWritten: Record<string, string> | undefined;
    let replanned = false;
    for (let round = 0; ; round++) {
      const input = await this.deps.input();
      if (gone()) return;
      if (!input) return;
      const plan = planSheetLink({ ...input, tabs: [...tabs.values()], ...(justWritten ? { justWritten } : {}) });
      this.flags = plan.flags;
      if (plan.edits.length) await this.deps.write(plan.edits);
      if (gone()) return;
      if (!plan.changes.length) {
        // Edits can make a write due: a link the plan just created is written by the next plan.
        // That plan runs on the same read, once, so a plan that keeps editing cannot loop.
        if (!plan.edits.length || replanned) return;
        replanned = true;
        continue;
      }
      replanned = false;
      if (round >= MAX_APPLY_ROUNDS) throw new ScriptError('The shared sheet did not settle: Magpie kept finding rows to write. Check the sheet for rows that look wrong.');
      const res = await this.deps.client.send({ op: 'apply', changes: plan.changes });
      if (gone()) return;
      for (const t of this.check(res)) tabs.set(t.year, t);
      // A write the script skipped (the row changed since the read) did not happen: the row
      // now holds someone else's edit, which the next plan must see as one.
      const skipped = new Set(res.ok ? res.skipped ?? [] : []);
      justWritten = Object.fromEntries(Object.entries(plan.upserted).filter(([id]) => !skipped.has(id)));
    }
  }
}
