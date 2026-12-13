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
import { isSheetHeader, money, parseDate, planClaims, type SheetColumns, type SheetRow } from './sheet';
import { sharedLines, shareSplit } from './shares';
import type { Account, Cents, IsoDate, MonthKey, Payee, ShareClaim, SheetRowLink, Transaction } from './types';
import { fnv1a } from './ynab';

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
}

/** The values a row is compared by, normalised: cents, ISO date, the partner's percent, trimmed text. */
export interface RowContent {
  date: IsoDate; mine: Cents; theirs: Cents; percent: number; where: string; what: string;
}

/** Equal for equal content, however it was formatted. The same tuple `parseSheet` keys rows by. */
export function cellsHash(c: RowContent): string {
  return fnv1a([c.date, c.mine, c.theirs, c.percent, c.where.trim(), c.what.trim()].join('|'));
}

/**
 * The dated rows of one tab, row 2 down (the carry-over row is returned flagged, so callers
 * can ignore it explicitly). A repeated ID (a row copied by hand) keeps its ID on the first
 * occurrence only; later ones read as unstamped and are listed in `duplicateIds`.
 */
export function readTab(tab: TabState, mineFirst: boolean): { rows: LinkedSheetRow[]; cols: SheetColumns; duplicateIds: string[] } {
  const cols = isSheetHeader(tab.header);
  if (!cols) throw new Error(`The ${tab.year} tab does not look like the shared expense sheet.`);
  const rows: LinkedSheetRow[] = [];
  const seen = new Set<string>();
  const duplicateIds: string[] = [];
  for (const r of tab.rows) {
    const date = parseDate((r.cells[cols.date] ?? '').trim());
    if (!date) continue;
    let id = r.id;
    if (id && seen.has(id)) { duplicateIds.push(id); id = ''; }
    if (id) seen.add(id);
    const first = money(r.cells[cols.paid[0]]);
    const second = money(r.cells[cols.paid[1]]);
    const pctRaw = parseFloat((r.cells[cols.percent] ?? '').replace('%', '').trim() || '0');
    const secondPct = Number.isFinite(pctRaw) ? pctRaw : 0;
    const where = (r.cells[cols.where] ?? '').trim();
    const what = (r.cells[cols.what] ?? '').trim();
    const content: RowContent = {
      date, mine: mineFirst ? first : second, theirs: mineFirst ? second : first,
      percent: mineFirst ? secondPct : 100 - secondPct, where, what,
    };
    rows.push({ ...content, id, year: tab.year, row: r.row, hash: cellsHash(content), carryOver: /carry.?over/i.test(where) });
  }
  return { rows, cols, duplicateIds };
}

/** The content Magpie writes for a transaction it owns: the user paid the bank amount, the partner nothing. */
export function contentFor(tx: Transaction, percent: number, payeeName: string, categoryName: string): RowContent {
  return { date: tx.date, mine: -tx.amount, theirs: 0, percent, where: payeeName.trim(), what: categoryName.trim() };
}

/**
 * The cells for a Magpie-owned row (D§4.5). Money goes as dollars, which the script writes as
 * given; spending is positive and a refund negative. The percent column holds the second
 * named person's share, so it flips when the user is named second.
 */
export function cellsFor(tx: Transaction, percent: number, payeeName: string, categoryName: string, cols: SheetColumns, mineFirst: boolean): [number, CellValue][] {
  const c = contentFor(tx, percent, payeeName, categoryName);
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
  | { kind: 'noTab'; year: string };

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
}

export interface SheetLinkPlan {
  /** Writes for the script, per year tab, in the order they must run. */
  changes: { year: string; ops: SheetOp[] }[];
  /** Local writes, folded so a later patch of a row created here lands in its create. */
  edits: PlanEdit[];
  flags: SheetFlag[];
}

const yearOf = (date: IsoDate) => date.slice(0, 4);

/** The category a shared row is reported under: the line that carries one. */
const categoryOf = (tx: Transaction) => tx.lines.find((l) => l.categoryId)?.categoryId;

/**
 * Years the next read must cover: the current year, every year a Magpie-owned link lives
 * in, and every year its transaction now falls in (a re-dated row moves tabs). In January
 * last year is read too, so late entries for December still arrive.
 */
export function yearsToRead(transactions: Transaction[], links: SheetRowLink[], today: IsoDate): string[] {
  const years = new Set([yearOf(today)]);
  if (today.slice(5, 7) === '01') years.add(String(Number(yearOf(today)) - 1));
  const txById = new Map(transactions.map((t) => [t.id, t]));
  for (const l of links) {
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
  const wrote = new Set<string>();

  const txById = new Map(input.transactions.filter((t) => !t.deleted).map((t) => [t.id, t]));
  const claimById = new Map(input.claims.filter((c) => !c.deleted).map((c) => [c.id, c]));
  const links = input.links.filter((l) => !l.deleted);
  // Tombstoned links still count as known: a row the user dismissed or un-shared must not
  // come back as a new one, and the store cannot re-create a tombstoned id anyway.
  const linkById = new Map(input.links.map((l) => [l.id, l]));

  // Each read tab, parsed once: rows by ID, its columns, and whether it needs IDs stamped.
  interface Tab { exists: boolean; rows: LinkedSheetRow[]; byId: Map<string, LinkedSheetRow>; cols?: SheetColumns; needsStamp: boolean }
  const tabs = new Map<string, Tab>();
  for (const t of input.tabs) {
    if (!t.exists) { tabs.set(t.year, { exists: false, rows: [], byId: new Map(), needsStamp: false }); continue; }
    const { rows, cols } = readTab(t, mineFirst);
    const byId = new Map(rows.filter((r) => r.id).map((r) => [r.id, r]));
    tabs.set(t.year, { exists: true, rows, byId, cols, needsStamp: rows.some((r) => !r.carryOver && !r.id) });
  }
  const noTab = (year: string) => { if (!flags.some((f) => f.kind === 'noTab' && f.year === year)) flags.push({ kind: 'noTab', year }); };
  const clearCols = (c: SheetColumns) => [c.date, c.paid[0], c.paid[1], c.percent, c.where, c.what];
  const isShared = (tx: Transaction | undefined): tx is Transaction => !!tx && tx.shared?.accountId === personAccountId;
  const afterCutover = (date: IsoDate) => !cutoverMonth || date.slice(0, 7) >= cutoverMonth;

  // ── rows Magpie owns ──
  for (const link of links.filter((l) => l.owner === 'magpie')) {
    const tab = tabs.get(link.year);
    if (!tab) continue;                       // not read this cycle: nothing known
    const tx = link.transactionId ? txById.get(link.transactionId) : undefined;
    const row = tab.byId.get(link.id);
    if (!isShared(tx)) {
      if (row && tab.cols) { opsFor(link.year).push({ op: 'delete', id: link.id, clearCols: clearCols(tab.cols) }); wrote.add(link.year); }
      edits.push({ table: 'sheetRows', id: link.id, patch: { deleted: true } });
      continue;
    }
    const target = yearOf(tx.date);
    if (target !== link.year) {
      const dest = tabs.get(target);
      if (!dest) continue;
      if (row && tab.cols) { opsFor(link.year).push({ op: 'delete', id: link.id, clearCols: clearCols(tab.cols) }); wrote.add(link.year); }
      edits.push({ table: 'sheetRows', id: link.id, patch: { year: target, pushed: undefined } });
      if (!dest.exists || !dest.cols) { noTab(target); continue; }
      opsFor(target).push({ op: 'upsert', id: link.id, cells: cellsFor(tx, tx.shared!.percent, input.payeeName(tx.payeeId), input.categoryName(categoryOf(tx)), dest.cols, mineFirst) });
      wrote.add(target);
      continue;
    }
    if (!tab.exists || !tab.cols) { noTab(link.year); continue; }
    const percent = tx.shared!.percent;
    const payee = input.payeeName(tx.payeeId);
    const category = input.categoryName(categoryOf(tx));
    const desired = cellsHash(contentFor(tx, percent, payee, category));
    const cells = cellsFor(tx, percent, payee, category, tab.cols, mineFirst);
    if (row) {
      if (row.hash === desired) {
        if (link.pushed !== desired) edits.push({ table: 'sheetRows', id: link.id, patch: { pushed: desired } });
      } else if (link.pushed && row.hash !== link.pushed) {
        flags.push({ kind: 'changedInSheet', rowId: link.id, transactionId: tx.id, sheet: row, magpie: cells });
      } else {
        opsFor(link.year).push({ op: 'upsert', id: link.id, cells });
        wrote.add(link.year);
      }
    } else if (link.pushed) {
      flags.push({ kind: 'vanished', rowId: link.id, transactionId: tx.id });
    } else {
      opsFor(link.year).push({ op: 'upsert', id: link.id, cells });
      wrote.add(link.year);
    }
  }

  // ── rows the sheet owns, already linked ──
  for (const link of links.filter((l) => l.owner === 'sheet')) {
    const tab = tabs.get(link.year);
    if (!tab || !tab.exists) continue;
    const row = tab.byId.get(link.id);
    if (link.claimId) {
      const claim = claimById.get(link.claimId);
      if (!claim) { edits.push({ table: 'sheetRows', id: link.id, patch: { deleted: true } }); continue; }
      const tx = claim.transactionId ? txById.get(claim.transactionId) : undefined;
      if (claim.status === 'applied' && claim.paid === claim.total) {
        // Taken over (decided with Ben): Magpie owns it from here, starting from what the sheet holds.
        if (row && tx) edits.push({ table: 'sheetRows', id: link.id, patch: { owner: 'magpie', transactionId: tx.id, pushed: row.hash } });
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
          lines: sharedLines(tx.amount, total, row.percent, categoryOf(tx), personAccountId),
          shared: { accountId: personAccountId, percent: row.percent, total }, status: 'new',
        } });
      }
      edits.push({ table: 'sheetRows', id: link.id, patch: { seen: row.hash } });
      continue;
    }
    const tx = link.transactionId ? txById.get(link.transactionId) : undefined;
    if (!tx) { edits.push({ table: 'sheetRows', id: link.id, patch: { deleted: true } }); continue; }
    if (!row) { flags.push({ kind: 'partnerRowDeleted', rowId: link.id, transactionId: tx.id }); continue; }
    if (row.hash === link.seen) continue;
    const amount = -shareSplit(row.mine + row.theirs, row.percent).mine;
    const categoryId = categoryOf(tx);
    edits.push({ table: 'transactions', id: tx.id, patch: { date: row.date, amount, lines: [{ amount, memo: '', ...(categoryId ? { categoryId } : {}) }], status: 'new' } });
    edits.push({ table: 'sheetRows', id: link.id, patch: { seen: row.hash } });
  }

  // ── rows the sheet owns, not linked yet ──
  const newClaims: ShareClaim[] = [];
  const partnerRows: LinkedSheetRow[] = [];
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
        opsFor(year).push({ op: 'delete', id: row.id, clearCols: clearCols(tab.cols) });
        wrote.add(year);
        continue;
      }
      if (!row.id || known || !afterCutover(row.date)) continue;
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
    const plan = planImport(candidates, personAccountId, { transactions: input.transactions, payees: input.payees, accountsById: input.accountsById }, input.ids);
    edits.push(...plan.edits);
    for (const r of partnerRows) {
      const externalId = `sheet:${r.id}`;
      const matched = plan.matched.find((m) => m.candidate.externalId === externalId)?.txId;
      const created = plan.edits.find((e) => e.table === 'transactions' && 'create' in e && e.create.externalId === externalId)?.id;
      const txId = matched ?? created;
      if (txId) edits.push({ table: 'sheetRows', id: r.id, create: { year: r.year, owner: 'sheet', transactionId: txId, seen: r.hash } });
    }
  }

  // Open claims meet the user's unshared bank rows, as a statement import would.
  const open = [...input.claims.filter((c) => !c.deleted && c.status === 'open'), ...newClaims];
  const applied = planClaims(open, input.transactions, input.accountsById, personAccountId, input.payeeName, cutoverMonth);
  edits.push(...applied.edits);
  const appliedIds = new Set(applied.applied.map((a) => a.claimId));

  // A claim still open that matches a row Magpie already wrote is likely the same purchase typed again.
  const owned = links.filter((l) => l.owner === 'magpie' && l.transactionId).map((l) => txById.get(l.transactionId!)).filter(isShared);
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
      ...(wrote.has(year) || outOfOrder ? [{ op: 'sort', dateCol: tab.cols.date } as const] : []),
    ];
    if (all.length) changes.push({ year, ops: all });
  }
  return { changes, edits: foldEdits(edits), flags };
}
