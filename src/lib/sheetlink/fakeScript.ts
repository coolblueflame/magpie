/**
 * An in-memory stand-in for scripts/sheet-link.js, for unit tests of the engine and the
 * store and for the e2e route stub. Every year tab exists (created on first touch) in the
 * expense layout; ops apply the way the script applies them, and cells read back as Google
 * Sheets would display them.
 */
import type { SheetClientLike } from './client';
import { SCRIPT_VERSION, type ApplyRequest, type CellValue, type ReadRequest, type ScriptResponse, type SheetOp, type TabState } from './protocol';
import { CARRY_OVER, ID_COL, LINK_HEADER, typedCols } from '../domain/sheetLinkFixture';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** What the sheet would display for a written value in a column of the expense layout. */
function display(col: number, v: CellValue): string {
  if (typeof v === 'object') { const [y, m, d] = v.date.split('-').map(Number); return `${MONTHS[m! - 1]} ${d}, ${y}`; }
  if (typeof v === 'number' && (col === 1 || col === 2)) return `${v < 0 ? '-' : ''}$${Math.abs(v).toFixed(2)}`;
  return String(v);
}

/**
 * @param opts.secret the secret `client` sends (default 's'); the script expects `opts.expected` (default 's').
 * @param opts.version the version the script reports (default SCRIPT_VERSION).
 */
export function fakeScript(opts: { version?: number; secret?: string; expected?: string } = {}) {
  const tabs = new Map<string, string[][]>();
  const calls: string[] = [];
  let n = 0;
  /** `beforeApply` runs between Magpie's read and its write, as a partner's edit might. */
  const hooks: { beforeApply?: () => void } = {};
  const state = { expected: opts.expected ?? 's', version: opts.version ?? SCRIPT_VERSION };
  /** One tab's rows from sheet row 2 (the carry-over row) down; created on first touch. */
  const tab = (year: string): string[][] => {
    let rows = tabs.get(year);
    if (!rows) tabs.set(year, (rows = [CARRY_OVER.slice()]));
    return rows;
  };
  const read = (year: string): TabState => ({
    year, exists: true, header: LINK_HEADER, idCol: ID_COL,
    rows: tab(year).map((c, i) => ({ row: i + 2, id: c[ID_COL] ?? '', cells: c.slice(), typed: typedCols(c) })).filter((r) => r.cells[0] || r.id || r.typed.length),
  });
  const time = (s: string) => { const t = Date.parse(s); return Number.isNaN(t) ? Infinity : t; };
  /** Applies one op; false when it was skipped because the row no longer shows what Magpie read. */
  const apply = (rows: string[][], op: SheetOp): boolean => {
    const data = rows.slice(1);
    if (op.op === 'stampIds') {
      const seen = new Set<string>();
      for (const r of data) {
        if (r[0] && (!r[ID_COL] || seen.has(r[ID_COL]!))) r[ID_COL] = `sh_${++n}`;
        if (r[ID_COL]) seen.add(r[ID_COL]!);
      }
    } else if (op.op === 'sort') {
      // Stable, dates first in order, text and blank dates last: what Range.sort does.
      const sorted = [...data].sort((a, b) => time(a[op.dateCol]!) - time(b[op.dateCol]!));
      rows.splice(1, data.length, ...sorted);
    } else {
      const found = data.find((x) => x[ID_COL] === op.id);
      if (op.expect && (!found || op.expect.some(([c, v]) => (found[c] ?? '') !== v))) return false;
      if (op.op === 'delete') { if (found) { for (const c of op.clearCols) found[c] = ''; found[ID_COL] = ''; } return true; }
      // Fixture rows hold no formulas, so "nothing typed" is "empty".
      const free = (x: string[] | undefined) => !!x && !x[ID_COL] && op.cells.every(([c]) => !x[c]);
      const named = op.into ? rows[op.into.row - 2] : undefined;
      const namedOk = !!named && !named[ID_COL] && (op.into!.shows ? op.into!.shows.every(([c, v]) => (named[c] ?? '') === v) : free(named));
      let r = found ?? (namedOk ? named : undefined) ?? data.find(free);
      if (!r) { r = Array<string>(LINK_HEADER.length).fill(''); rows.push(r); }
      for (const [col, v] of op.cells) r[col] = display(col, v);
      r[ID_COL] = op.id;
    }
    return true;
  };
  /** The script's doPost, given the parsed request body. */
  async function handle(req: ReadRequest | ApplyRequest): Promise<ScriptResponse> {
    calls.push(req.op);
    if (req.secret !== state.expected) return { ok: false, error: 'wrong secret' };
    if (req.op === 'read') return { ok: true, version: state.version, tabs: req.years.map(read) };
    hooks.beforeApply?.();
    const skipped: string[] = [];
    for (const c of req.changes) for (const op of c.ops) if (!apply(tab(c.year), op) && 'id' in op) skipped.push(op.id);
    return { ok: true, version: state.version, tabs: req.changes.map((c) => read(c.year)), ...(skipped.length ? { skipped } : {}) };
  }
  const client: SheetClientLike = { send: (req) => handle({ ...req, secret: opts.secret ?? 's' } as ReadRequest | ApplyRequest) };
  return {
    client, handle, calls, tab, state, hooks,
    /** The 2026 tab, which most unit tests use. */
    get rows() { return tab('2026'); },
    /** A typed row as the user would enter it: date, the two Paid columns, percent, where, what; no ID yet. */
    type(year: string, cells: [string, string, string, string, string, string]) {
      const r = Array<string>(LINK_HEADER.length).fill('');
      cells.forEach((v, i) => { r[i] = v; });
      tab(year).push(r);
    },
  };
}
