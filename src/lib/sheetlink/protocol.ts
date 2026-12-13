/**
 * The wire contract between Magpie and the script bound to the shared sheet
 * (`scripts/sheet-link.js`, design D§4.1). The script holds primitives only; every
 * decision is made in TypeScript. Bump `SCRIPT_VERSION` together with the
 * script's `VERSION` whenever the contract changes: the user must re-paste the
 * script, and an older script must be refused rather than half-understood.
 */
import type { IsoDate } from '../domain/types';

/** The script version this build speaks. The engine refuses to write to an older script. */
export const SCRIPT_VERSION = 2;

/** A value for one cell: text, a number written as given, or a calendar date. */
export type CellValue = string | number | { date: IsoDate };

/** One write, applied in list order inside a single script lock. Columns are 0-based. */
export type SheetOp =
  /** Give every dated data row without an ID, or repeating one seen above it, a fresh `sh_` ID; creates the hidden ID column on first use. */
  | { op: 'stampIds' }
  /**
   * Write `cells` into the row carrying `id`. With `expect` (the row's display values as Magpie
   * read them), the row must still show exactly those, else the op is skipped and reported: an
   * edit made in the sheet since the read is never written over. Without `expect` (a new row),
   * a row carrying `id` is written as found. None: `into.row`, if it has no ID and still shows
   * `into.shows` (or, without `shows`, has nothing typed in the columns written); else the first
   * row with no ID and nothing typed in the columns written; else a new row below the last with
   * its formulas copied down.
   */
  | { op: 'upsert'; id: string; cells: [col: number, value: CellValue][]; expect?: [col: number, shown: string][]; into?: { row: number; shows?: [col: number, shown: string][] } }
  /** Clear `clearCols` and the ID of the row carrying `id`, skipped like an upsert when `expect` no longer holds. Never deletes a sheet row, so formulas stay. */
  | { op: 'delete'; id: string; clearCols: number[]; expect?: [col: number, shown: string][] }
  /** Sort the data rows (row 3 down) by `dateCol` ascending; undated rows end up last. */
  | { op: 'sort'; dateCol: number };

export interface ReadRequest { secret: string; op: 'read'; years: string[] }
export interface ApplyRequest { secret: string; op: 'apply'; changes: { year: string; ops: SheetOp[] }[] }

/**
 * One year tab as the script sees it. `rows` are row 2 down, holding only rows with a date,
 * an ID or something typed; `row` is the 1-based sheet row; `cells` are display values across
 * the full width; `typed` lists the 0-based columns holding a value someone entered rather
 * than a formula's output; `idCol` is 0-based, -1 before the ID column exists.
 */
export interface TabState {
  year: string;
  exists: boolean;
  header: string[];
  idCol: number;
  rows: { row: number; id: string; cells: string[]; typed: number[] }[];
}

export type ScriptResponse =
  /** `skipped`: IDs of upserts and deletes not applied because the row changed since Magpie read it. */
  | { ok: true; version: number; tabs: TabState[]; skipped?: string[] }
  | { ok: false; error: string };
