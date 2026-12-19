/**
 * The live link to the shared expense sheet (design D§4). Pure functions over the
 * year tabs the sheet's script reports (`src/lib/sheetlink/protocol.ts`): reading
 * rows, the cells Magpie writes for its own rows, and a hash that is identical
 * whether computed from what Magpie would write or from what the sheet displays,
 * so "the sheet still holds what Magpie wrote" is one string comparison.
 */
import type { CellValue, SheetOp, TabState } from '../sheetlink/protocol';
import { foldEdits, planImport, type ImportCandidate, type PlanEdit } from './importPlan';
import { matchTransactions } from './matcher';
import { parseCents } from './money';
import { receiptEditable, sameReceipt } from './receipts';
import { autoPayeeId } from './payees';
import { isSheetHeader, money, parseDate, planClaims, type SheetColumns, type SheetRow } from './sheet';
import { sharedLines, shareSplit } from './shares';
import type { Account, Cents, IsoDate, MonthKey, Payee, ShareClaim, SheetRowLink, Transaction } from './types';
import { fnv1a } from './ynab';
import { carryTax } from './tax';

/** One dated row of a year tab, in the user's terms (mine, theirs, the partner's percent). */
export interface LinkedSheetRow extends Omit<SheetRow, 'key'> {
  /** The row's Magpie ID; '' when unstamped or a repeat of an ID already seen above it. */
  id: string;
  year: string;
  /** 1-based sheet row. */
  row: number;
  /** `cellsHash` of the row as displayed; also the content key the CSV import used. */
  hash: string;
  carryOver: boolean;
  /** The row's display values across the full width, as read. */
  shown: string[];
}

/** The values a row is compared by, normalised: cents, ISO date, the partner's percent, trimmed text. */
export interface RowContent {
  date: IsoDate; mine: Cents; theirs: Cents; percent: number; where: string; what: string;
}

/** Equal for equal content, however it was formatted. The same tuple `parseSheet` keys rows by. */
export function cellsHash(c: RowContent): string {
  return fnv1a([c.date, c.mine, c.theirs, c.percent, c.where.trim(), c.what.trim()].join('|'));
}

/** Why a row someone typed into cannot be read; `cell` holds the offending display value. */
export type RowProblem = 'noDate' | 'badDate' | 'badAmount' | 'noAmount' | 'badPercent' | 'noPercent';

/** A data row with something typed in its input columns that Magpie cannot read, so it acts on nothing in it. */
export interface UnreadableRow {
  year: string;
  /** 1-based sheet row. */
  row: number;
  id: string;
  problem: RowProblem;
  cell: string;
  where: string;
  /** The row's date when that part reads, so rows before the cutover can be left alone. */
  date?: IsoDate;
}

/** A percent as the sheet shows it: a number, optionally with a percent sign. */
const PERCENT = /^-?\d+(?:\.\d+)?\s*%?$/;

/**
 * What is wrong with a dated row's amounts and percent, or null when they all read. Both Paid
 * cells empty or zero means nothing was entered; an empty percent is never read as 0.
 */
function amountProblem(cells: string[], cols: SheetColumns): { problem: RowProblem; cell: string } | null {
  for (const c of cols.paid) {
    const v = (cells[c] ?? '').trim();
    if (v && parseCents(v) === null) return { problem: 'badAmount', cell: v };
  }
  if (!money(cells[cols.paid[0]]) && !money(cells[cols.paid[1]])) return { problem: 'noAmount', cell: '' };
  const pct = (cells[cols.percent] ?? '').trim();
  if (!pct) return { problem: 'noPercent', cell: '' };
  if (!PERCENT.test(pct)) return { problem: 'badPercent', cell: pct };
  return null;
}

/** A row Magpie may write a new row into: shown as read when `shows` is given, else a row the read skipped for holding nothing. */
export interface FreeRow { row: number; shows?: [col: number, shown: string][] }

/**
 * Whether an undated row holds an entry someone made, beyond the sheet's default row: a date,
 * an amount other than zero (or one that does not read), a Where or a What. The percent is
 * pre-filled on the default row, so a percent alone is not an entry.
 */
function isEntry(r: TabState['rows'][number], cols: SheetColumns): boolean {
  return r.typed.some((c) => {
    const v = (r.cells[c] ?? '').trim();
    if (c === cols.paid[0] || c === cols.paid[1]) return parseCents(v) !== 0;
    return c === cols.date || c === cols.where || c === cols.what;
  });
}

/**
 * The dated rows of one tab, row 2 down (the carry-over row is returned flagged, so callers
 * can ignore it explicitly). A repeated ID (a row copied by hand) keeps its ID on the first
 * occurrence only; later ones read as unstamped and are listed in `duplicateIds`.
 *
 * A data row with something typed in one of its input columns that does not read (no date, a
 * date, amount or percent in a shape Magpie does not know, no amount at all) is listed in
 * `problems` instead of `rows`. Rows holding only formula output, the sheet's default row
 * (zero amounts, a percent) or something typed only outside the input columns are padding;
 * those without an ID are listed in `free`, top first.
 */
export function readTab(tab: TabState, mineFirst: boolean): { rows: LinkedSheetRow[]; cols: SheetColumns; duplicateIds: string[]; problems: UnreadableRow[]; free: FreeRow[] } {
  const cols = isSheetHeader(tab.header);
  if (!cols) throw new Error(`The ${tab.year} tab does not look like the shared expense sheet.`);
  const inputCols = [cols.date, cols.paid[0], cols.paid[1], cols.percent, cols.where, cols.what];
  const rows: LinkedSheetRow[] = [];
  const problems: UnreadableRow[] = [];
  const free: FreeRow[] = [];
  const seen = new Set<string>();
  const duplicateIds: string[] = [];
  for (const r of tab.rows) {
    const shownDate = (r.cells[cols.date] ?? '').trim();
    const date = parseDate(shownDate);
    const where = (r.cells[cols.where] ?? '').trim();
    const carryOver = /carry.?over/i.test(where);
    // Row 2 is the carry-over row, whatever it holds; it is never an expense.
    const isData = r.row >= 3 && !carryOver;
    if (!date) {
      if (isData && isEntry(r, cols)) {
        problems.push({ year: tab.year, row: r.row, id: r.id, problem: shownDate ? 'badDate' : 'noDate', cell: shownDate, where });
      } else if (isData && !r.id) {
        free.push({ row: r.row, shows: inputCols.map((c) => [c, r.cells[c] ?? '']) });
      }
      continue;
    }
    let id = r.id;
    if (id && seen.has(id)) { duplicateIds.push(id); id = ''; }
    if (id) seen.add(id);
    const bad = isData ? amountProblem(r.cells, cols) : null;
    if (bad) { problems.push({ year: tab.year, row: r.row, id, ...bad, where, date }); continue; }
    const first = money(r.cells[cols.paid[0]]);
    const second = money(r.cells[cols.paid[1]]);
    const pctRaw = parseFloat((r.cells[cols.percent] ?? '').replace('%', '').trim() || '0');
    const secondPct = Number.isFinite(pctRaw) ? pctRaw : 0;
    const what = (r.cells[cols.what] ?? '').trim();
    const content: RowContent = {
      date, mine: mineFirst ? first : second, theirs: mineFirst ? second : first,
      percent: mineFirst ? secondPct : 100 - secondPct, where, what,
    };
    rows.push({ ...content, id, year: tab.year, row: r.row, hash: cellsHash(content), carryOver, shown: r.cells });
  }
  // A data row the read left out held no date, no ID and nothing typed: blank or formula output.
  const reported = new Set(tab.rows.map((r) => r.row));
  const last = Math.max(0, ...reported);
  for (let row = 3; row < last; row++) if (!reported.has(row)) free.push({ row });
  free.sort((a, b) => a.row - b.row);
  return { rows, cols, duplicateIds, problems, free };
}

/**
 * The sheet's "what" for a row Magpie writes: the category, then the row's memo after a spaced
 * hyphen ("Groceries - chips for movie night"); either alone when the other is blank.
 */
export function describe(categoryName: string, memo: string): string {
  return [categoryName.trim(), memo.trim()].filter(Boolean).join(' - ');
}

/** The content Magpie writes for a transaction it owns: the user paid the bank amount, the partner nothing. */
export function contentFor(tx: Transaction, percent: number, payeeName: string, categoryName: string): RowContent {
  return { date: tx.date, mine: -tx.amount, theirs: 0, percent, where: payeeName.trim(), what: describe(categoryName, tx.memo) };
}

/**
 * The cells for a Magpie-owned row (D§4.5). Money goes as dollars, which the script writes as
 * given; spending is positive and a refund negative. The percent column holds the second
 * named person's share, so it flips when the user is named second.
 */
export function cellsFor(tx: Transaction, percent: number, payeeName: string, categoryName: string, cols: SheetColumns, mineFirst: boolean): [number, CellValue][] {
  return cellsOf(contentFor(tx, percent, payeeName, categoryName), cols, mineFirst);
}

/**
 * A purchase the partner paid that the user entered in her account: it goes to the sheet as
 * her row. Rows read from the sheet or a file carry a bank-side id, and YNAB history is never
 * written, so neither qualifies.
 */
export function writesAsHers(tx: Transaction | undefined, personAccountId: string): tx is Transaction {
  return !!tx && !tx.deleted && tx.accountId === personAccountId && (tx.receipt?.total ?? 0) > 0 && receiptEditable(tx);
}

/**
 * A payment between the user and the partner: one whole transfer between her account and one
 * of the user's, after the cutover, entered in Magpie or imported from a bank file. YNAB history
 * is never written, and a shared purchase's transfer to her is a split, not a payment.
 */
export function writesAsPayment(tx: Transaction | undefined, personAccountId: string, cutoverMonth?: MonthKey): tx is Transaction {
  if (!tx || tx.deleted || tx.shared || tx.receipt || tx.source.kind === 'ynab' || tx.lines.length !== 1) return false;
  if (cutoverMonth && tx.date.slice(0, 7) < cutoverMonth) return false;
  const to = tx.lines[0]!.transferAccountId;
  return tx.accountId === personAccountId ? !!to && to !== personAccountId : to === personAccountId;
}

/**
 * The content of a payment's row: the payer paid it all and the other person's share is all of
 * it, so the user paying is their Paid at her 100%, and her paying is her Paid at her 0%.
 */
export function paymentContentFor(tx: Transaction, personAccountId: string, payeeName: string): RowContent {
  // What it moves into her account, the way her balance sees it: positive when the user paid her.
  const toHer = tx.accountId === personAccountId ? tx.amount : -tx.lines[0]!.amount;
  const what = describe('Payment', tx.memo);
  return toHer >= 0
    ? { date: tx.date, mine: toHer, theirs: 0, percent: 100, where: payeeName.trim(), what }
    : { date: tx.date, mine: 0, theirs: -toHer, percent: 0, where: payeeName.trim(), what };
}

/** The content of her row: she paid the receipt total, the user nothing, at her percent. */
export function hersContentFor(tx: Transaction, payeeName: string, categoryName: string): RowContent {
  return { date: tx.date, mine: 0, theirs: tx.receipt!.total, percent: tx.receipt!.percent, where: payeeName.trim(), what: describe(categoryName, tx.memo) };
}

function cellsOf(c: RowContent, cols: SheetColumns, mineFirst: boolean): [number, CellValue][] {
  const [mineCol, theirsCol] = mineFirst ? cols.paid : [cols.paid[1], cols.paid[0]];
  return [
    [cols.date, { date: c.date }],
    ...([[mineCol, c.mine / 100], [theirsCol, c.theirs / 100]] as [number, CellValue][]).sort((a, b) => a[0] - b[0]),
    [cols.percent, mineFirst ? c.percent : 100 - c.percent],
    [cols.where, c.where],
    [cols.what, c.what],
  ];
}

// ── the planner (D§4.2 to §4.7) ─────────────────────────────────────────────

/** Something only the user can settle, shown in Review. Recomputed every cycle; never stored. */
export type SheetFlag =
  | { kind: 'changedInSheet'; rowId: string; transactionId: string; sheet: LinkedSheetRow; magpie: [number, CellValue][] }
  | { kind: 'vanished'; rowId: string; transactionId: string }
  | { kind: 'stillInSheet'; rowId: string; sheet: LinkedSheetRow }
  | { kind: 'possibleDuplicate'; rowId: string; claimId: string; transactionId: string }
  | { kind: 'partnerRowDeleted'; rowId: string; transactionId: string }
  | { kind: 'noTab'; year: string }
  /** A row someone typed into that Magpie cannot read; it stays until the row is fixed in the sheet. */
  | ({ kind: 'unreadable' } & Omit<UnreadableRow, 'date'>);

export interface SheetLinkInput {
  /** The tabs read this cycle; a year not listed is unknown, not empty, and nothing in it is judged. */
  tabs: TabState[];
  mineFirst: boolean;
  personAccountId: string;
  cutoverMonth?: MonthKey;
  transactions: Transaction[];
  claims: ShareClaim[];
  links: SheetRowLink[];
  payees: Payee[];
  accountsById: Map<string, Account>;
  payeeName: (id?: string) => string;
  categoryName: (id?: string) => string;
  now: number;
  ids: () => string;
  /**
   * Rows the previous round's apply just upserted, by ID, with the content each was meant to
   * hold (the plan's `upserted`). Their cells as read now are what the sheet made of the write.
   */
  justWritten?: Record<string, string>;
}

export interface SheetLinkPlan {
  /** Writes for the script, per year tab, in the order they must run. */
  changes: { year: string; ops: SheetOp[] }[];
  /** Local writes, folded so a later patch of a row created here lands in its create. */
  edits: PlanEdit[];
  flags: SheetFlag[];
  /** Every upsert in `changes`, by row ID, with the content hash it writes; fed back as `justWritten`. */
  upserted: Record<string, string>;
}

const yearOf = (date: IsoDate) => date.slice(0, 4);

/** The category a shared row is reported under: the line that carries one. */
const categoryOf = (tx: Transaction) => tx.lines.find((l) => l.categoryId)?.categoryId;

/**
 * Years the next read must cover: the current year, every year a Magpie-owned link or a
 * waiting merge lives in, every year its transaction now falls in (a re-dated row moves tabs),
 * and the year of every purchase the partner paid or payment that is waiting to be written. In January
 * last year is read too, so late entries for December still arrive.
 */
export function yearsToRead(transactions: Transaction[], links: SheetRowLink[], today: IsoDate, personAccountId?: string, cutoverMonth?: MonthKey): string[] {
  const years = new Set([yearOf(today)]);
  if (today.slice(5, 7) === '01') years.add(String(Number(yearOf(today)) - 1));
  const txById = new Map(transactions.map((t) => [t.id, t]));
  // A purchase she paid is linked or written only once its year's tab has been read.
  if (personAccountId) for (const t of transactions) if (writesAsHers(t, personAccountId) || writesAsPayment(t, personAccountId, cutoverMonth)) years.add(yearOf(t.date));
  for (const l of links) {
    // A partner's row with a merge waiting is read wherever it lives, so the write does not wait for its year.
    if (!l.deleted && l.want) years.add(l.year);
    if (l.deleted || l.owner !== 'magpie') continue;
    years.add(l.year);
    const tx = l.transactionId ? txById.get(l.transactionId) : undefined;
    if (tx && !tx.deleted) years.add(yearOf(tx.date));
  }
  return [...years].sort();
}

/**
 * Everything one cycle decides: what to write to the sheet, what to change locally, and
 * what to ask the user. Pure and idempotent: planning the state an apply produced yields
 * no ops and no edits.
 */
export function planSheetLink(input: SheetLinkInput): SheetLinkPlan {
  const { mineFirst, personAccountId, cutoverMonth } = input;
  const edits: PlanEdit[] = [];
  const flags: SheetFlag[] = [];
  const ops = new Map<string, SheetOp[]>();
  const opsFor = (year: string) => { let o = ops.get(year); if (!o) ops.set(year, (o = [])); return o; };
  const touchedYears = new Set<string>();

  const txById = new Map(input.transactions.filter((t) => !t.deleted).map((t) => [t.id, t]));
  const claimById = new Map(input.claims.filter((c) => !c.deleted).map((c) => [c.id, c]));
  const links = input.links.filter((l) => !l.deleted);
  // Tombstoned links still count as known: a row the user dismissed or un-shared must not
  // come back as a new one, and the store cannot re-create a tombstoned id anyway.
  const linkById = new Map(input.links.map((l) => [l.id, l]));

  // Each read tab, parsed once: rows by ID, its columns, and whether it needs IDs stamped.
  interface Tab { exists: boolean; rows: LinkedSheetRow[]; byId: Map<string, LinkedSheetRow>; cols?: SheetColumns; needsStamp: boolean; free: FreeRow[] }
  const tabs = new Map<string, Tab>();
  // IDs of rows present but unreadable: their links are left exactly as they are, neither
  // missing nor changed, until the row reads again.
  const unreadable = new Set<string>();
  const unreadableRows: UnreadableRow[] = [];
  for (const t of input.tabs) {
    if (!t.exists) { tabs.set(t.year, { exists: false, rows: [], byId: new Map(), needsStamp: false, free: [] }); continue; }
    const { rows, cols, problems, free } = readTab(t, mineFirst);
    const byId = new Map(rows.filter((r) => r.id).map((r) => [r.id, r]));
    tabs.set(t.year, { exists: true, rows, byId, cols, needsStamp: rows.some((r) => !r.carryOver && !r.id), free });
    for (const p of problems) { if (p.id) unreadable.add(p.id); unreadableRows.push(p); }
  }
  const noTab = (year: string) => { if (!flags.some((f) => f.kind === 'noTab' && f.year === year)) flags.push({ kind: 'noTab', year }); };
  const clearCols = (c: SheetColumns) => [c.date, c.paid[0], c.paid[1], c.percent, c.where, c.what];
  const isShared = (tx: Transaction | undefined): tx is Transaction => !!tx && tx.shared?.accountId === personAccountId;
  const afterCutover = (date: IsoDate) => !cutoverMonth || date.slice(0, 7) >= cutoverMonth;
  // An undated row's month is unknown, so it is flagged whatever the cutover.
  for (const { date, ...p } of unreadableRows) if (!date || afterCutover(date)) flags.push({ kind: 'unreadable', ...p });

  // ── rows Magpie owns ──
  const upserted: Record<string, string> = {};
  const justWritten = input.justWritten ?? {};
  /** What Magpie writes for a row it owns: the user's shared bank row, a purchase the partner paid, or a payment. */
  const desiredOf = (tx: Transaction, pid = personAccountId) => {
    const payee = input.payeeName(tx.payeeId), category = input.categoryName(categoryOf(tx));
    const content = tx.shared ? contentFor(tx, tx.shared.percent, payee, category)
      : writesAsHers(tx, pid) ? hersContentFor(tx, payee, category) : paymentContentFor(tx, pid, payee);
    return { hash: cellsHash(content), cells: (c: SheetColumns) => cellsOf(content, c, mineFirst) };
  };
  /** The cells a write may only change if the sheet still shows them as read. */
  const expectOf = (row: LinkedSheetRow, cs: number[]): [number, string][] => cs.map((c) => [c, row.shown[c] ?? '']);
  const upsert = (year: string, id: string, cells: [number, CellValue][], hash: string, row?: LinkedSheetRow) => {
    // A row already carrying the ID is rewritten in place; a new one goes into the tab's next free
    // row, each free row offered once per plan. Sort runs last, so row numbers hold until then.
    const into = row ? undefined : tabs.get(year)?.free.shift();
    opsFor(year).push({ op: 'upsert', id, cells, ...(row ? { expect: expectOf(row, cells.map(([c]) => c)) } : {}), ...(into ? { into } : {}) });
    touchedYears.add(year);
    upserted[id] = hash;
  };
  const clearRow = (year: string, id: string, c: SheetColumns, row: LinkedSheetRow) => {
    opsFor(year).push({ op: 'delete', id, clearCols: clearCols(c), expect: expectOf(row, clearCols(c)) });
    touchedYears.add(year);
  };
  /** Patch only what differs, so a settled link plans no edits. */
  const patchLink = (link: SheetRowLink, patch: Partial<SheetRowLink>) => {
    const diff = Object.fromEntries(Object.entries(patch).filter(([k, v]) => (link as unknown as Record<string, unknown>)[k] !== v));
    if (Object.keys(diff).length) edits.push({ table: 'sheetRows', id: link.id, patch: diff });
  };
  /** The row just written or confirmed: what the sheet shows is the new baseline. */
  const record = (link: SheetRowLink, row: LinkedSheetRow, desired: string, extra: Partial<SheetRowLink> = {}) =>
    patchLink(link, { ...extra, pushed: row.hash, wrote: justWritten[link.id] ?? (row.hash === desired ? desired : link.wrote) });

  for (const link of links.filter((l) => l.owner === 'magpie')) {
    if (unreadable.has(link.id)) continue;
    const tab = tabs.get(link.year);
    if (!tab) continue;                       // not read this cycle: nothing known
    const tx = link.transactionId ? txById.get(link.transactionId) : undefined;
    const row = tab.byId.get(link.id);
    // The link outlives an un-share or a delete, so an undo or a re-share writes the row again.
    const pid = link.personAccountId ?? personAccountId;
    if (!tx || (tx.shared ? tx.shared.accountId !== pid : !writesAsHers(tx, pid) && !writesAsPayment(tx, pid, cutoverMonth))) {
      if (row && tab.cols) clearRow(link.year, link.id, tab.cols, row);
      patchLink(link, { pushed: undefined, wrote: undefined });
      continue;
    }
    const desired = desiredOf(tx, pid);
    const target = yearOf(tx.date);
    if (target !== link.year) {
      // The link keeps the old year until the row is seen in the new tab, so an apply that
      // fails halfway is planned again rather than leaving the old row behind.
      const dest = tabs.get(target);
      if (!dest) continue;
      if (!dest.exists || !dest.cols) { noTab(target); continue; }
      if (row && tab.cols) clearRow(link.year, link.id, tab.cols, row);
      const moved = dest.byId.get(link.id);
      if (!moved) upsert(target, link.id, desired.cells(dest.cols), desired.hash);
      else if (!row) record(link, moved, desired.hash, { year: target });
      continue;
    }
    if (!tab.exists || !tab.cols) { noTab(link.year); continue; }
    if (!row) {
      if (link.pushed !== undefined) flags.push({ kind: 'vanished', rowId: link.id, transactionId: tx.id });
      else upsert(link.year, link.id, desired.cells(tab.cols), desired.hash);
      continue;
    }
    if (link.id in justWritten || row.hash === desired.hash) { record(link, row, desired.hash); continue; }
    if (link.pushed !== undefined && row.hash !== link.pushed) {
      flags.push({ kind: 'changedInSheet', rowId: link.id, transactionId: tx.id, sheet: row, magpie: desired.cells(tab.cols) });
      continue;
    }
    if (link.pushed === undefined || desired.hash !== link.wrote) upsert(link.year, link.id, desired.cells(tab.cols), desired.hash, row);
  }

  // ── rows the sheet owns, already linked ──
  for (const link of links.filter((l) => l.owner === 'sheet')) {
    if (unreadable.has(link.id)) continue;
    const tab = tabs.get(link.year);
    if (!tab || !tab.exists) continue;
    const row = tab.byId.get(link.id);
    if (link.claimId) {
      const claim = claimById.get(link.claimId);
      if (!claim) { edits.push({ table: 'sheetRows', id: link.id, patch: { deleted: true } }); continue; }
      const tx = claim.transactionId ? txById.get(claim.transactionId) : undefined;
      if (claim.status === 'applied' && claim.paid === claim.total) {
        // Taken over (decided with Ben): Magpie owns it from here, starting from what the sheet holds.
        // What the user typed stays until the transaction changes in Magpie: `wrote` is set to
        // what Magpie would write now, though the typed cells differ.
        if (row && tx && tx.shared) edits.push({ table: 'sheetRows', id: link.id, patch: { owner: 'magpie', transactionId: tx.id, personAccountId, pushed: row.hash, wrote: desiredOf(tx).hash } });
        else edits.push({ table: 'sheetRows', id: link.id, patch: { deleted: true } });
        continue;
      }
      if (!row) {
        // Gone from the sheet: an open claim is withdrawn; an applied both-paid split stays as the user left it.
        if (claim.status === 'open') edits.push({ table: 'claims', id: claim.id, patch: { status: 'dismissed' } });
        edits.push({ table: 'sheetRows', id: link.id, patch: { deleted: true } });
        continue;
      }
      if (claim.status === 'applied' && !isShared(tx)) { flags.push({ kind: 'stillInSheet', rowId: link.id, sheet: row }); continue; }
      if (row.hash === link.seen) continue;
      const total = row.mine + row.theirs;
      edits.push({ table: 'claims', id: claim.id, patch: { date: row.date, total, paid: row.mine, percent: row.percent, description: row.where, ...(row.what ? { categoryHint: row.what } : {}) } });
      if (claim.status === 'applied' && tx) {
        edits.push({ table: 'transactions', id: tx.id, patch: {
          lines: carryTax(tx.lines, sharedLines(tx.amount, total, row.percent, categoryOf(tx), personAccountId)),
          shared: { accountId: personAccountId, percent: row.percent, total }, status: 'new',
        } });
      }
      edits.push({ table: 'sheetRows', id: link.id, patch: { seen: row.hash } });
      continue;
    }
    const tx = link.transactionId ? txById.get(link.transactionId) : undefined;
    if (!tx) { edits.push({ table: 'sheetRows', id: link.id, patch: { deleted: true } }); continue; }
    if (!row) { flags.push({ kind: 'partnerRowDeleted', rowId: link.id, transactionId: tx.id }); continue; }
    if (link.want && tab.cols) {
      // Whenever the row shows the merge (this cycle's write, a write whose reply was lost, or
      // another device's), that read is the new baseline and the merged lines stay. The percent
      // is compared within half a point: a cell showing whole percents, or 100 minus a fraction
      // read back, does not match exactly.
      const shows = row.mine + row.theirs === link.want.total && Math.abs(row.percent - link.want.percent) < 0.5;
      if (shows) {
        patchLink(link, row.hash === link.seen ? { want: undefined } : { seen: row.hash, want: undefined });
        continue;
      }
      if (link.id in justWritten || row.hash !== link.seen) {
        // Changed in the sheet before the merge got there (or after it): the sheet wins, as for every sheet edit.
        patchLink(link, { want: undefined });
      } else {
        const content: RowContent = { date: row.date, mine: row.mine, theirs: link.want.total - row.mine, percent: link.want.percent, where: row.where, what: row.what };
        // Only the partner's Paid cell and the percent change; the whole row must still read as it did.
        const theirsCol = mineFirst ? tab.cols.paid[1] : tab.cols.paid[0];
        const pct = mineFirst ? content.percent : 100 - content.percent;
        // A cell typed as "35%" has percent format, where 50 would show as 5000%: write the fraction.
        const asFraction = (row.shown[tab.cols.percent] ?? '').trim().endsWith('%');
        const cells: [number, CellValue][] = [[theirsCol, content.theirs / 100], [tab.cols.percent, asFraction ? pct / 100 : pct]];
        opsFor(link.year).push({ op: 'upsert', id: link.id, cells: cells.sort((a, b) => a[0] - b[0]), expect: expectOf(row, clearCols(tab.cols)) });
        upserted[link.id] = cellsHash(content);
        continue;
      }
    }
    const receipt = { total: row.mine + row.theirs, percent: row.percent };
    if (row.hash === link.seen) {
      // A row read before transactions kept their receipt gets it once. Sync merges whole rows, so
      // this patch would win over an unsynced edit to the same row on another device.
      if (!sameReceipt(tx.receipt, receipt)) edits.push({ table: 'transactions', id: tx.id, patch: { receipt } });
      continue;
    }
    const amount = -shareSplit(receipt.total, receipt.percent).mine;
    const categoryId = categoryOf(tx);
    edits.push({ table: 'transactions', id: tx.id, patch: { date: row.date, amount, lines: carryTax(tx.lines, [{ amount, memo: '', ...(categoryId ? { categoryId } : {}) }]), status: 'new', receipt } });
    edits.push({ table: 'sheetRows', id: link.id, patch: { seen: row.hash } });
  }

  // ── rows the sheet owns, not linked yet ──
  const newClaims: ShareClaim[] = [];
  const partnerRows: LinkedSheetRow[] = [];
  const earlyRows: LinkedSheetRow[] = [];
  for (const [year, tab] of tabs) {
    if (!tab.exists) continue;
    // The CSV import keyed identical rows by order of appearance; the same count finds them again.
    const nth = new Map<string, number>();
    for (const row of tab.rows) {
      if (row.carryOver || (row.mine === 0 && row.theirs === 0)) continue;
      const n = (nth.get(row.hash) ?? 0) + 1;
      nth.set(row.hash, n);
      const known = row.id ? linkById.get(row.id) : undefined;
      if (known?.deleted && known.owner === 'magpie' && tab.cols) {
        // Magpie wrote this row and no longer stands behind it (an undone share, an un-share
        // that synced in before the clear landed): clear it rather than read it as typed.
        opsFor(year).push({ op: 'delete', id: row.id, clearCols: clearCols(tab.cols), expect: expectOf(row, clearCols(tab.cols)) });
        touchedYears.add(year);
        // Forgotten on the tombstone too: a redo clears the tombstone and must write, not call the row missing.
        if (known.pushed !== undefined || known.wrote !== undefined) edits.push({ table: 'sheetRows', id: row.id, patch: { pushed: undefined, wrote: undefined } });
        continue;
      }
      // A Magpie row with no link here was written by another device whose link has not synced in yet.
      if (!row.id || known || row.id.startsWith('mg_')) continue;
      if (!afterCutover(row.date)) {
        // Before the cutover a row of hers only confirms a purchase entered in Magpie; it creates nothing.
        if (row.mine === 0 && shareSplit(row.theirs, row.percent).mine !== 0) earlyRows.push(row);
        continue;
      }
      const legacy = `${row.hash}:${n}`;
      if (row.mine !== 0) {
        const old = claimById.get(`claim_${legacy}`);
        const claimId = old?.id ?? `claim_${row.id}`;
        if (!old) {
          const claim: ShareClaim = {
            id: claimId, updatedAt: input.now, editedAt: input.now, deleted: false, date: row.date, total: row.mine + row.theirs,
            paid: row.mine, percent: row.percent, description: row.where, ...(row.what ? { categoryHint: row.what } : {}), status: 'open',
          };
          newClaims.push(claim);
          const { id, updatedAt, editedAt, deleted, ...create } = claim;
          void updatedAt; void editedAt; void deleted;
          edits.push({ table: 'claims', id, create });
        }
        edits.push({ table: 'sheetRows', id: row.id, create: { year, owner: 'sheet', claimId, seen: row.hash } });
        continue;
      }
      const old = input.transactions.find((t) => !t.deleted && t.accountId === personAccountId && t.externalId === `sheet:${legacy}`);
      if (old) { edits.push({ table: 'sheetRows', id: row.id, create: { year, owner: 'sheet', transactionId: old.id, seen: row.hash } }); continue; }
      if (shareSplit(row.mine + row.theirs, row.percent).mine !== 0) partnerRows.push(row);
    }
  }

  // The partner's new rows arrive the way an import would: matched to a row the user entered by hand, or created.
  if (partnerRows.length) {
    const candidates: ImportCandidate[] = partnerRows.map((r) => ({
      externalId: `sheet:${r.id}`, date: r.date, amount: -shareSplit(r.mine + r.theirs, r.percent).mine,
      descriptor: r.where, memo: r.what, source: { kind: 'sheet', batchId: `sheet-${input.now}` },
    }));
    // A purchase Magpie wrote is already her row in the sheet, so a row she types later is not it.
    const written = new Set(links.filter((l) => l.owner === 'magpie' && l.transactionId).map((l) => l.transactionId!));
    const transactions = input.transactions.filter((t) => !(t.accountId === personAccountId && written.has(t.id)));
    const plan = planImport(candidates, personAccountId, { transactions, payees: input.payees, accountsById: input.accountsById }, input.ids);
    // Two devices reading the same new row must create the same rows, so the merge keeps one:
    // ids come from the sheet row's ID and, as for every background writer, the payee's name.
    const rename = new Map<string, string>();
    for (const e of plan.edits) {
      if (!('create' in e)) continue;
      if (e.table === 'transactions' && typeof e.create.externalId === 'string') rename.set(e.id, `sheet_${e.create.externalId.slice('sheet:'.length)}`);
      if (e.table === 'payees') rename.set(e.id, autoPayeeId(e.create.name as string));
    }
    const renamed = (id: unknown) => (typeof id === 'string' ? rename.get(id) ?? id : id);
    const receiptOfRow = new Map(partnerRows.map((r) => [`sheet:${r.id}`, { total: r.mine + r.theirs, percent: r.percent }]));
    plan.edits = plan.edits.map((e) => {
      if (!('create' in e)) return e;
      if (e.table !== 'transactions') return { ...e, id: renamed(e.id) as string };
      const receipt = typeof e.create.externalId === 'string' ? receiptOfRow.get(e.create.externalId) : undefined;
      return { ...e, id: renamed(e.id) as string, create: { ...e.create, ...(e.create.payeeId ? { payeeId: renamed(e.create.payeeId) } : {}), ...(receipt ? { receipt } : {}) } };
    });
    edits.push(...plan.edits);
    for (const r of partnerRows) {
      const externalId = `sheet:${r.id}`;
      const matched = plan.matched.find((m) => m.candidate.externalId === externalId)?.txId;
      const created = plan.edits.find((e) => e.table === 'transactions' && 'create' in e && e.create.externalId === externalId)?.id;
      const txId = matched ?? created;
      if (txId) edits.push({ table: 'sheetRows', id: r.id, create: { year: r.year, owner: 'sheet', transactionId: txId, seen: r.hash } });
    }
  }

  // ── purchases the partner paid, entered in Magpie: link to her row when it is there, else write ──
  const linkedTx = () => new Set([
    ...links.flatMap((l) => (l.transactionId ? [l.transactionId] : [])),
    ...edits.flatMap((e) => (e.table === 'sheetRows' && 'create' in e && typeof e.create.transactionId === 'string' ? [e.create.transactionId] : [])),
    ...edits.flatMap((e) => (e.table === 'transactions' && 'patch' in e && typeof e.patch.externalId === 'string' ? [e.id] : [])),
  ]);
  const hers = () => { const taken = linkedTx(); return [...txById.values()].filter((t) => writesAsHers(t, personAccountId) && !taken.has(t.id)); };
  const waiting = hers();
  if (earlyRows.length && waiting.length) {
    // Matched on the receipt total, not the user's share: a share stored before the rounding rule
    // changed can be a penny off what the share rounds to now.
    const candidates: ImportCandidate[] = earlyRows.map((r) => ({
      externalId: `sheet:${r.id}`, date: r.date, amount: -r.theirs,
      descriptor: r.where, memo: r.what, source: { kind: 'sheet', batchId: `sheet-${input.now}` },
    }));
    const byTotal = waiting.map((t) => ({ ...t, amount: -t.receipt!.total }));
    const plan = planImport(candidates, personAccountId, { transactions: byTotal, payees: input.payees, accountsById: input.accountsById }, input.ids);
    const rowOf = new Map(earlyRows.map((r) => [`sheet:${r.id}`, r]));
    for (const m of plan.matched) {
      const r = rowOf.get(m.candidate.externalId)!;
      edits.push({ table: 'transactions', id: m.txId, patch: { externalId: m.candidate.externalId, cleared: 'cleared' } });
      edits.push({ table: 'sheetRows', id: r.id, create: { year: r.year, owner: 'sheet', transactionId: m.txId, seen: r.hash } });
    }
  }
  for (const tx of hers()) {
    const year = yearOf(tx.date);
    const tab = tabs.get(year);
    // An unread tab may hold her row for it, and an unstamped row cannot be matched yet: wait for both.
    if (!tab || tab.needsStamp) continue;
    edits.push({ table: 'sheetRows', id: `mg_${tx.id}`, create: { owner: 'magpie', year, transactionId: tx.id, personAccountId } });
  }
  // Payments have no row of hers to find first: linked once their tab is read, written next cycle.
  const taken = linkedTx();
  for (const tx of txById.values()) {
    if (!writesAsPayment(tx, personAccountId, cutoverMonth) || taken.has(tx.id)) continue;
    const year = yearOf(tx.date);
    const tab = tabs.get(year);
    if (!tab || tab.needsStamp) continue;
    edits.push({ table: 'sheetRows', id: `mg_${tx.id}`, create: { owner: 'magpie', year, transactionId: tx.id, personAccountId } });
  }

  // Open claims meet the user's unshared bank rows, as a statement import would.
  const open = [...input.claims.filter((c) => !c.deleted && c.status === 'open'), ...newClaims];
  const applied = planClaims(open, input.transactions, input.accountsById, personAccountId, input.payeeName, cutoverMonth);
  edits.push(...applied.edits);
  const appliedIds = new Set(applied.applied.map((a) => a.claimId));

  // A claim still open that matches a row Magpie already wrote is likely the same purchase typed again.
  // A payment the user made is typed as a row they paid too, so it is checked the same way.
  const userPaid = (t: Transaction | undefined): t is Transaction =>
    !!t && (t.shared?.accountId === personAccountId || (writesAsPayment(t, personAccountId, cutoverMonth) && t.accountId !== personAccountId && t.amount < 0));
  const owned = links.filter((l) => l.owner === 'magpie' && l.transactionId).map((l) => txById.get(l.transactionId!)).filter(userPaid);
  const stillOpen = open.filter((c) => !appliedIds.has(c.id));
  if (owned.length && stillOpen.length) {
    const rowOfClaim = new Map<string, string>();
    for (const l of links) if (l.claimId) rowOfClaim.set(l.claimId, l.id);
    for (const e of edits) if (e.table === 'sheetRows' && 'create' in e && typeof e.create.claimId === 'string') rowOfClaim.set(e.create.claimId, e.id);
    const { pairs } = matchTransactions(
      owned.map((t) => ({ id: t.id, date: t.date, amount: t.amount, name: input.payeeName(t.payeeId) || t.memo })),
      stillOpen.map((c) => ({ id: c.id, date: c.date, amount: -c.paid, name: c.description })),
    );
    for (const p of pairs) {
      const rowId = rowOfClaim.get(p.existingId);
      if (rowId) flags.push({ kind: 'possibleDuplicate', rowId, claimId: p.existingId, transactionId: p.incomingId });
    }
  }

  // ── per tab: stamp first, writes, then sort ──
  const changes: SheetLinkPlan['changes'] = [];
  for (const [year, tab] of tabs) {
    if (!tab.exists || !tab.cols) continue;
    const list = ops.get(year) ?? [];
    const dated = tab.rows.filter((r) => !r.carryOver).sort((a, b) => a.row - b.row);
    const outOfOrder = dated.some((r, i) => i > 0 && r.date < dated[i - 1]!.date);
    const all: SheetOp[] = [
      ...(tab.needsStamp ? [{ op: 'stampIds' } as const] : []),
      ...list,
      // Order alone is fixed once per cycle, on its first plan: a date the sort cannot place
      // (one typed as text) must not make every round sort again.
      ...(touchedYears.has(year) || (outOfOrder && !input.justWritten) ? [{ op: 'sort', dateCol: tab.cols.date } as const] : []),
    ];
    if (all.length) changes.push({ year, ops: all });
  }
  return { changes, edits: foldEdits(edits), flags, upserted };
}
