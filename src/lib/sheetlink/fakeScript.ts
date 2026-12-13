/**
 * An in-memory stand-in for scripts/sheet-link.js holding one 2026 tab in the expense
 * layout, for unit tests of the engine and the store. It applies ops the way the script
 * does and reads back what Google Sheets would display.
 */
import type { SheetClientLike } from './client';
import { SCRIPT_VERSION, type CellValue, type ScriptResponse, type SheetOp, type TabState } from './protocol';
import { CARRY_OVER, ID_COL, LINK_HEADER } from '../domain/sheetLinkFixture';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** What the sheet would display for a written value in a column of the expense layout. */
function display(col: number, v: CellValue): string {
  if (typeof v === 'object') { const [y, m, d] = v.date.split('-').map(Number); return `${MONTHS[m! - 1]} ${d}, ${y}`; }
  if (typeof v === 'number' && (col === 1 || col === 2)) return `${v < 0 ? '-' : ''}$${Math.abs(v).toFixed(2)}`;
  return String(v);
}

/** An in-memory script holding one 2026 tab, applying ops as scripts/sheet-link.js does. */
export function fakeScript(opts: { version?: number; secret?: string } = {}) {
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
