<!-- Import (spec §5, §6): statements, CSVs through profiles, the shared sheet, and the one-time YNAB cutover. -->
<script lang="ts">
  import { nanoid } from 'nanoid';
  import { app } from '../state/app.svelte';
  import { undoStack } from '../state/undo.svelte';
  import { toast, undoToast } from './toast.svelte';
  import { navigate, router } from './router.svelte';
  import { csvObjects, parseCsv } from '../domain/csv';
  import { candidatesFromCsv, DATE_FORMATS, detectDateFormat, headerSignature } from '../domain/csvImport';
  import { foldEdits, planImport, type ImportCandidate, type ImportPlan } from '../domain/importPlan';
  import { decodeOfx, isOfx, parseOfx, type OfxStatement } from '../domain/ofx';
  import { untrack } from 'svelte';
  import { isOldExcel, looksLikeZip, readXlsxBook } from '../domain/xlsx';
  import { activityAccounts, activityRows, candidatesFromActivity, usdRange } from '../domain/investImport';
  import { fetchUsdCad } from '../prices/bankOfCanada';
  import { parseCents } from '../domain/money';
  import { isSheetHeader, parseSheet, planClaims, planSheet, type SheetPlan } from '../domain/sheet';
  import { accountBalances } from '../domain/ledger';
  import { formatMoney } from '../domain/money';
  import { monthLabel, todayKey } from '../domain/month';
  import { expectedFileBalance, splitLoanInterest } from '../domain/loanImport';
  import {
    buildYnabImport, defaultCutoverMonth, inferAccounts, isYnabPlan, isYnabRegister, readYnabPlan, readYnabRegister,
    type InferredAccount, type YnabAccountChoice, type YnabImport, type YnabPlanRow, type YnabRegisterRow,
  } from '../domain/ynab';
  import { ACCOUNT_KINDS, type AccountKind, type CsvProfile, type Transaction } from '../domain/types';
  import { PERSON_HELP } from './help';

  const KINDS = ACCOUNT_KINDS;

  // ── statements, CSVs, the sheet ────────────────────────────────────────
  type Entry =
    | { name: string; kind: 'ofx'; statement: OfxStatement }
    | { name: string; kind: 'csv'; header: string[]; rows: Record<string, string>[] }
    | { name: string; kind: 'sheet'; rows: string[][]; header: string[] }
    | { name: string; kind: 'activity'; rows: string[][]; accounts: string[]; date1904: boolean }
    | { name: string; kind: 'unknown'; reason: string };
  let queue = $state.raw<Entry[]>([]);
  let accountId = $state('');
  let error = $state('');
  let busy = $state(false);
  const current = $derived(queue[0]);
  const openAccounts = $derived(app.state.accounts.filter((a) => !a.closed).sort((a, b) => a.sortOrder - b.sortOrder));
  const personAccounts = $derived(app.state.accounts.filter((a) => a.kind === 'person' && !a.closed));

  async function onFiles(e: Event) {
    // currentTarget is only valid synchronously; the value reset below runs after awaits.
    const input = e.currentTarget as HTMLInputElement;
    const files = [...(input.files ?? [])];
    error = '';
    const entries: Entry[] = [];
    for (const f of files) {
      const bytes = await f.arrayBuffer();
      if (isOldExcel(new Uint8Array(bytes))) { entries.push({ name: f.name, kind: 'unknown', reason: 'That is an Excel 97-2003 file; save it as .xlsx and choose it again.' }); continue; }
      // Anything that starts as a zip is read as a workbook, so a damaged one says so instead of going to the CSV mapper.
      if (looksLikeZip(new Uint8Array(bytes))) {
        try {
          const { rows, date1904 } = await readXlsxBook(new Uint8Array(bytes));
          if (activityRows(rows)) entries.push({ name: f.name, kind: 'activity', rows, accounts: activityAccounts(rows), date1904 });
          else entries.push({ name: f.name, kind: 'unknown', reason: 'That spreadsheet is not an activity export Magpie can read.' });
        } catch (e) { entries.push({ name: f.name, kind: 'unknown', reason: (e as Error).message }); }
        continue;
      }
      const asText = new TextDecoder('utf-8').decode(bytes);
      if (isOfx(asText)) { entries.push({ name: f.name, kind: 'ofx', statement: parseOfx(decodeOfx(bytes)) }); continue; }
      const header = asText.split(/\r?\n/, 1)[0] ?? '';
      if (isYnabRegister(header) || isYnabPlan(header)) { entries.push({ name: f.name, kind: 'unknown', reason: 'That is a YNAB export; use the section below.' }); continue; }
      const rows = parseCsv(asText);
      if (rows[0] && isSheetHeader(rows[0])) { entries.push({ name: f.name, kind: 'sheet', rows, header: rows[0] }); continue; }
      if (rows[0] && rows.length > 1) { entries.push({ name: f.name, kind: 'csv', header: rows[0], rows: csvObjects(asText) }); continue; }
      entries.push({ name: f.name, kind: 'unknown', reason: 'Not a statement, sheet or CSV that Magpie can read.' });
    }
    queue = [...queue, ...entries];
    input.value = '';   // so choosing the same file again fires change
    pickAccount();
  }
  /** The account a ledger's Import button asked for; it wins over the file's own hints. */
  const requestedAccount = $derived(router.current.name === 'import' ? router.current.accountId ?? '' : '');
  function pickAccount() {
    const c = queue[0];
    if (!c) return;
    const requested = app.state.accounts.some((a) => a.id === requestedAccount && !a.closed) ? requestedAccount : '';
    // An activity file of several accounts waits for its Account # to be chosen.
    accountNo = c.kind === 'activity' && c.accounts.length === 1 ? c.accounts[0]! : '';
    if (requested && (c.kind === 'ofx' || c.kind === 'csv' || c.kind === 'activity')) accountId = requested;
    else if (c.kind === 'activity') accountId = accountForNo(accountNo);
    else if (c.kind === 'ofx' && c.statement.accountRef) accountId = app.state.accounts.find((a) => a.externalRef === c.statement.accountRef)?.id ?? '';
    else if (c.kind === 'csv') accountId = profileFor(c)?.accountId ?? '';
    else accountId = '';
    mapping = null;
  }
  function next() { queue = queue.slice(1); pickAccount(); }

  // A broker's activity export: which Account # to import, and USD/CAD rates for its US-dollar cash rows.
  let accountNo = $state('');
  /** The Magpie account an Account # was imported into before, remembered as its externalRef. */
  const accountForNo = (no: string) => (no ? app.state.accounts.find((a) => !a.closed && a.externalRef === no)?.id ?? '' : '');
  function chooseAccountNo(no: string) {
    accountNo = no;
    const known = accountForNo(no);
    if (known) accountId = known;
  }
  /** Rates fetched for `ratesKey`; an error blocks the file rather than guessing a rate. */
  let rates = $state.raw<{ key: string; map?: Map<string, number>; error?: string } | null>(null);
  /** Bumped by Retry, so a failed fetch is asked again. */
  let ratesAttempt = $state(0);
  const needsRates = $derived.by(() => {
    const c = current;
    if (c?.kind !== 'activity' || (c.accounts.length > 1 && !accountNo)) return null;
    try { return usdRange(c.rows, accountNo || undefined, c.date1904); } catch { return null; }
  });
  /** Which file, account and dates the rates in use must have been fetched for. */
  const ratesKey = $derived(needsRates && current ? `${current.name}|${accountNo}|${needsRates.start}|${needsRates.end}|${ratesAttempt}` : '');
  /** Rates for the shown file only: another file's are never used, even for a moment. */
  const ratesNow = $derived(rates && rates.key === ratesKey ? rates : null);
  $effect(() => {
    const range = needsRates;
    const key = ratesKey;
    if (!range || !key) return;
    if (untrack(() => rates?.key) === key) return;
    rates = { key };
    fetchUsdCad(range.start, range.end).then(
      (map) => { if (rates?.key === key) rates = { key, map }; },
      (e: Error) => { if (rates?.key === key) rates = { key, error: e.message }; },
    );
  });
  // The value the owner reads off the broker's site; the difference is booked as gain or loss.
  let valueText = $state('');
  /** Empty books nothing; text Magpie can't read stops the import rather than booking nothing silently. */
  const valueCheck = $derived.by((): { delta: number } | { error: string } | null => {
    if (current?.kind !== 'activity' || projectedToday === null || !valueText.trim()) return null;
    const value = parseCents(valueText);
    return value === null ? { error: 'Magpie cannot read that amount; type it as 12345.67.' } : { delta: value - projectedToday };
  });

  // CSV profiles: an unknown header walks the mapping form once.
  const profileFor = (c: Entry & { kind: 'csv' }) => app.state.profiles.find((p) => p.headerSignature === headerSignature(c.header));
  let mapping = $state<null | { name: string; date: string; payee: string; memo: string; id: string; amountMode: CsvProfile['amountMode']; amount: string; outflow: string; inflow: string; dateFormat: string }>(null);
  function startMapping(c: Entry & { kind: 'csv' }) {
    const lower = c.header.map((h) => h.toLowerCase());
    const find = (...words: string[]) => c.header[lower.findIndex((h) => words.some((w) => h.includes(w)))] ?? '';
    const date = find('date', 'posted');
    mapping = {
      name: c.name.replace(/\.csv$/i, ''), date, payee: find('description', 'payee', 'details', 'name', 'merchant'), memo: find('memo', 'note'), id: find('reference', 'ref', ' id', 'transaction id'),
      amountMode: find('debit', 'withdraw', 'outflow') ? 'outflow-inflow' : 'signed', amount: find('amount'), outflow: find('debit', 'withdraw', 'outflow'), inflow: find('credit', 'deposit', 'inflow'),
      dateFormat: detectDateFormat(c.rows.slice(0, 20).map((r) => r[date] ?? '')) ?? 'YYYY-MM-DD',
    };
  }
  const profileDraft = $derived.by((): CsvProfile | null => {
    const c = current;
    if (!c || c.kind !== 'csv') return null;
    const saved = profileFor(c);
    if (saved && !mapping) return saved;
    if (!mapping) return null;
    return {
      id: saved?.id ?? 'draft', updatedAt: 0, deleted: false, headerSignature: headerSignature(c.header), name: mapping.name,
      mapping: { date: mapping.date, payee: mapping.payee, ...(mapping.memo ? { memo: mapping.memo } : {}), ...(mapping.id ? { id: mapping.id } : {}),
        ...(mapping.amountMode === 'outflow-inflow' ? { outflow: mapping.outflow, inflow: mapping.inflow } : { amount: mapping.amount }) },
      dateFormat: mapping.dateFormat, amountMode: mapping.amountMode,
    };
  });

  // The plan for the current statement or CSV against the chosen account.
  const candidates = $derived.by((): { list: ImportCandidate[]; error: string } => {
    const c = current;
    try {
      if (c?.kind === 'ofx') {
        const list: ImportCandidate[] = c.statement.transactions.map((t) => ({ externalId: `fitid:${t.fitid}`, date: t.date, amount: t.amount, descriptor: t.descriptor, memo: t.name && t.memo ? t.memo : '', source: { kind: 'ofx', batchId: `ofx-${c.name}` } }));
        // A loan statement may state each payment's interest only as text (spec §4.8).
        const into = app.state.accounts.find((a) => a.id === accountId);
        return { list: into ? splitLoanInterest(list, into) : list, error: '' };
      }
      if (c?.kind === 'csv' && profileDraft) return { list: candidatesFromCsv(c.rows, profileDraft, `csv-${c.name}`), error: '' };
      if (c?.kind === 'activity') {
        if (c.accounts.length > 1 && !accountNo) return { list: [], error: '' };
        if (needsRates && !ratesNow?.map) return { list: [], error: ratesNow?.error ?? '' };
        return { list: candidatesFromActivity(c.rows, { accountNo: accountNo || undefined, rates: ratesNow?.map, batchId: `xlsx-${c.name}`, date1904: c.date1904 }), error: '' };
      }
    } catch (e) { return { list: [], error: (e as Error).message }; }
    return { list: [], error: '' };
  });
  // Planned once per account or mapping choice, never while a commit is applying: the plan
  // must be applied against the state it was computed from, and re-planning on every
  // write of the commit would snapshot the whole dataset dozens of times.
  let plan = $state.raw<ImportPlan | null>(null);
  /** The account's balance after the import, as of today, for the current-value adjustment. */
  let projectedToday = $state<number | null>(null);
  $effect(() => {
    const list = candidates.list;
    const acct = accountId;
    if (busy) return;
    if (!acct || !list.length) { plan = null; projectedToday = null; return; }
    try {
      const p = planImport(list, acct, app.importState());
      plan = p;
      // The value adjustment is dated today, so it squares today's balance; a future-dated row counts on its own day.
      const today = todayKey();
      projectedToday = (accountBalances(app.accountsSnap, app.transactionsSnap, today).get(acct)?.working ?? 0)
        + p.created.filter((c) => c.date <= today).reduce((s, c) => s + c.amount, 0);
    } catch { plan = null; projectedToday = null; }
  });
  // The file's balance as Magpie should show it (a loan's owed amount is negative here), and
  // for a loan that disagrees, an adjustment the user may tick into the same import. Both sides are
  // as of the statement's date, which the adjustment is dated: a payment made since counts on its own day.
  const fileCheck = $derived.by(() => {
    const c = current;
    const into = app.state.accounts.find((a) => a.id === accountId);
    if (c?.kind !== 'ofx' || c.statement.ledgerBalance === undefined || !plan || !into) return null;
    const date = c.statement.ledgerDate ?? todayKey();
    const shown = (accountBalances(app.accountsSnap, app.transactionsSnap, date).get(into.id)?.working ?? 0)
      + plan.created.filter((n) => n.date <= date).reduce((s, n) => s + n.amount, 0);
    const expected = expectedFileBalance(into, c.statement.ledgerBalance);
    return { expected, shown, delta: expected - shown, date, loan: into.kind === 'loan', name: into.name };
  });
  let adjust = $state(false);
  // A tick belongs to one file into one account.
  $effect(() => { void current; void accountId; adjust = false; valueText = ''; });
  const resolution = (c: ImportCandidate) => plan?.skipped.includes(c) ? 'skip' : plan?.matched.some((m) => m.candidate === c) ? 'match' : 'new';

  async function commitPlan() {
    const c = current;
    if (!plan || !c) return;
    busy = true;
    error = '';
    try {
      if (c.kind === 'csv' && profileDraft) {
        const { id, updatedAt, deleted, ...rest } = profileDraft;
        void updatedAt; void deleted;
        await app.saveProfile({ ...rest, accountId, ...(id !== 'draft' ? { id } : {}) });
      }
      const n = plan.created.length + plan.matched.length;
      // New bank rows may be what open claims were waiting for; the claim splits go into the
      // same undo entry, planned against the rows this import is about to create.
      let edits = plan.edits;
      let applied = 0;
      const person = app.state.settings.sheet?.personAccountId;
      const open = app.state.claims.filter((k) => k.status === 'open');
      if (person && open.length) {
        const s = app.importState();
        const now = Date.now();
        const createdRows = plan.edits
          .filter((e): e is typeof e & { create: Record<string, unknown> } => 'create' in e && e.table === 'transactions')
          .map((e) => ({ ...(e.create as Omit<Transaction, 'id' | 'updatedAt' | 'deleted'>), id: e.id, updatedAt: now, deleted: false }) as Transaction);
        const names = new Map(s.payees.map((p) => [p.id, p.name]));
        for (const p of plan.payeesToCreate) names.set(p.id, p.name);
        const cp = planClaims(open, [...s.transactions, ...createdRows], s.accountsById, person, (id) => (id ? names.get(id) ?? '' : ''), app.state.settings.cutoverMonth);
        edits = foldEdits([...plan.edits, ...cp.edits]);
        applied = cp.applied.length;
      }
      const squared = adjust && fileCheck?.loan && fileCheck.delta !== 0 ? fileCheck
        : valueCheck && 'delta' in valueCheck && valueCheck.delta !== 0 ? { delta: valueCheck.delta, date: todayKey() } : null;
      adjust = false;
      await app.applyEdits(squared ? [...edits, ...app.adjustmentEdits(accountId, squared.delta, squared.date)] : edits, `import ${n} rows`);
      if (c.kind === 'ofx' && c.statement.accountRef) await app.rememberAccountRef(accountId, c.statement.accountRef);
      if (c.kind === 'activity' && accountNo) await app.rememberAccountRef(accountId, accountNo);
      // A file of several accounts stays for the ones not imported yet.
      const left = c.kind === 'activity' ? c.accounts.filter((a) => a !== accountNo) : [];
      if (c.kind === 'activity' && c.accounts.length > 1 && left.length) {
        undoToast(plan.summary);
        plan = null;
        queue = [{ ...c, accounts: left }, ...queue.slice(1)];
        pickAccount();
        return;
      }
      undoToast(applied ? `${plan.summary}; ${applied} shared claims applied` : plan.summary);
      plan = null;
      next();
    } catch (e) { error = (e as Error).message; }
    finally { busy = false; }
  }

  // The shared sheet: two answers the first time, then rows become claims or person-account rows.
  let sheetMineFirst = $state(true);
  let sheetPerson = $state('');
  const sheetSettings = $derived(app.state.settings.sheet);
  const sheetPlan = $derived.by((): (SheetPlan & { claimsNow: number }) | null => {
    const c = current;
    if (c?.kind !== 'sheet' || !sheetSettings) return null;
    try {
      const rows = parseSheet(c.rows, sheetSettings.mineFirst);
      const s = app.importState();
      const cutover = app.state.settings.cutoverMonth;
      const p = planSheet(rows, sheetSettings.personAccountId, s, Date.now(), nanoid, cutover);
      const cp = planClaims([...s.claims.filter((k) => k.status === 'open'), ...p.claims], s.transactions, s.accountsById, sheetSettings.personAccountId, (id) => s.payees.find((x) => x.id === id)?.name ?? '', cutover);
      // Claims created and applied in the same import fold into one create, one undo entry.
      return { ...p, edits: foldEdits([...p.edits, ...cp.edits]), claimsNow: cp.applied.length };
    } catch { return null; }
  });
  async function saveSheetSettings() {
    if (!sheetPerson) return;
    await app.updateSettings({ sheet: { mineFirst: sheetMineFirst, personAccountId: sheetPerson } });
  }
  async function commitSheet() {
    const c = current;
    if (c?.kind !== 'sheet' || !sheetPlan || !sheetSettings) return;
    busy = true;
    error = '';
    try {
      const rows = sheetPlan.claims.length + sheetPlan.partnerPaid.length;
      if (sheetPlan.edits.length) await app.applyEdits(sheetPlan.edits, `import ${rows} sheet rows`);
      undoToast(`Sheet: ${sheetPlan.claims.length} claims, ${sheetPlan.partnerPaid.length} partner-paid rows, ${sheetPlan.claimsNow} applied now`);
      next();
    } catch (e) { error = (e as Error).message; }
    finally { busy = false; }
  }

  // ── YNAB (one-time cutover) ────────────────────────────────────────────
  let register = $state.raw<YnabRegisterRow[] | null>(null);
  let planRows = $state.raw<YnabPlanRow[] | null>(null);
  let build = $state.raw<YnabImport | null>(null);
  let choices = $state<(InferredAccount & { person: boolean })[]>([]);
  let ynabError = $state('');
  let cutoverChoice = $state('');
  const planMonths = $derived(planRows ? [...new Set(planRows.map((r) => r.month))].sort().reverse() : []);
  const isEmpty = $derived(!app.state.accounts.length && !app.state.categories.length && !app.state.transactions.length);

  async function onYnabFile(e: Event, which: 'register' | 'plan') {
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    if (!file) return;
    ynabError = '';
    build = null;
    const text = await file.text();
    const header = text.split(/\r?\n/, 1)[0] ?? '';
    try {
      if (which === 'register') {
        if (!isYnabRegister(header)) throw new Error('That is not a YNAB Register export.');
        register = readYnabRegister(text);
        choices = inferAccounts(register).map((a) => ({ ...a, person: false }));
      } else {
        if (!isYnabPlan(header)) throw new Error('That is not a YNAB Plan export.');
        planRows = readYnabPlan(text);
      }
      if (register && planRows) cutoverChoice = defaultCutoverMonth(register, planRows);
    } catch (err) { ynabError = (err as Error).message; }
  }
  function setPerson(i: number) {
    choices = choices.map((c, k) => (k === i
      ? { ...c, person: true, kind: 'person' as const, onBudget: true }
      : { ...c, person: false, kind: c.kind === 'person' ? 'other' as const : c.kind }));
  }
  function analyse() {
    if (!register || !planRows) return;
    ynabError = '';
    try {
      const accounts: Record<string, YnabAccountChoice> = Object.fromEntries(choices.map((c) => [c.name, { kind: c.kind, onBudget: c.onBudget, person: c.person }]));
      build = buildYnabImport(register, planRows, { accounts, now: Date.now(), ...(cutoverChoice ? { cutoverMonth: cutoverChoice } : {}) });
    } catch (err) { ynabError = (err as Error).message; }
  }
  async function doYnabImport() {
    if (!build) return;
    busy = true;
    try { await app.importYnab(build); navigate({ name: 'budget' }); }
    catch (err) { ynabError = (err as Error).message; }
    finally { busy = false; }
  }
</script>

<section class="import" class:empty={isEmpty}>
  <div class="statements">
  <h2>Import{#if requestedAccount && app.state.accounts.some((a) => a.id === requestedAccount)} <span class="dim">into {app.state.accounts.find((a) => a.id === requestedAccount)?.name}</span>{/if}</h2>
  <p class="dim">Statement files (QFX/OFX), CSV exports, or the shared expense sheet. Several at once is fine; they queue.</p>
  <p><input type="file" multiple data-testid="file-any" onchange={(e) => void onFiles(e)} /></p>
  {#if error}<p class="error" data-testid="import-error">{error}</p>{/if}
  {#if queue.length > 1}<p class="dim" data-testid="queue-count">{queue.length - 1} more file{queue.length > 2 ? 's' : ''} queued</p>{/if}

  {#if current}
    <div class="panel" data-testid="panel">
      <h3>{current.name} <span class="dim">· {current.kind === 'ofx' ? 'statement' : current.kind}</span></h3>
      {#if current.kind === 'unknown'}
        <p class="error">{current.reason}</p>
        <p><button data-testid="skip-file" onclick={next}>Skip</button></p>
      {:else if current.kind === 'sheet'}
        {#if !sheetSettings}
          <p>First time with the sheet. Two answers, remembered from now on.</p>
          <p>Which column is you?
            <label><input type="radio" name="mine" data-testid="sheet-mine-first" checked={sheetMineFirst} onchange={() => (sheetMineFirst = true)} /> {current.header[isSheetHeader(current.header)!.paid[0]]}</label>
            <label><input type="radio" name="mine" data-testid="sheet-mine-second" checked={!sheetMineFirst} onchange={() => (sheetMineFirst = false)} /> {current.header[isSheetHeader(current.header)!.paid[1]]}</label>
          </p>
          <p>Which account is the other person?
            <select data-testid="sheet-person" bind:value={sheetPerson}>
              <option value="">Choose…</option>
              {#each personAccounts as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
            </select>
            {#if !personAccounts.length}<span class="error">No person account yet; add one under Accounts (kind: person).</span>{/if}
          </p>
          <p><button data-testid="sheet-save-settings" disabled={!sheetPerson} onclick={() => void saveSheetSettings()}>Continue</button></p>
        {:else if sheetPlan}
          <p data-testid="sheet-summary">
            {sheetPlan.claims.length} rows you paid become claims ({sheetPlan.claimsNow} match a bank row already);
            {sheetPlan.partnerPaid.length} rows the other person paid become transactions in {app.state.accounts.find((a) => a.id === sheetSettings.personAccountId)?.name};
            {sheetPlan.skipped} already imported{#if sheetPlan.beforeCutover}; {sheetPlan.beforeCutover} before {monthLabel(app.state.settings.cutoverMonth ?? '')} belong to the YNAB history and are left alone{/if}.
          </p>
          <p><button data-testid="commit-sheet" class="primary" disabled={busy || (!sheetPlan.edits.length && !sheetPlan.claimsNow)} onclick={() => void commitSheet()}>Import sheet</button> <button onclick={next}>Skip</button></p>
        {:else}
          <p class="error">Could not read the sheet rows.</p><p><button onclick={next}>Skip</button></p>
        {/if}
      {:else}
        {#if current.kind === 'csv' && !profileFor(current) && !mapping}
          <p>New CSV layout. Tell Magpie which column is which; it is remembered for files with this header.</p>
          <p><button data-testid="start-mapping" onclick={() => startMapping(current as Entry & { kind: 'csv' })}>Map columns</button></p>
        {/if}
        {#if current.kind === 'csv' && mapping}
          {@const header = current.header}
          <div class="mapping">
            <label>Profile name <input data-testid="map-name" bind:value={mapping.name} /></label>
            <label>Date column <select data-testid="map-date" bind:value={mapping.date}>{#each header as h}<option value={h}>{h}</option>{/each}</select></label>
            <label>Date format <select data-testid="map-dateformat" bind:value={mapping.dateFormat}>{#each DATE_FORMATS as f}<option value={f}>{f}</option>{/each}</select></label>
            <label>Payee column <select data-testid="map-payee" bind:value={mapping.payee}>{#each header as h}<option value={h}>{h}</option>{/each}</select></label>
            <label>Memo column <select data-testid="map-memo" bind:value={mapping.memo}><option value="">none</option>{#each header as h}<option value={h}>{h}</option>{/each}</select></label>
            <label>Id column <select data-testid="map-id" bind:value={mapping.id}><option value="">none</option>{#each header as h}<option value={h}>{h}</option>{/each}</select></label>
            <label>Amounts
              <select data-testid="map-mode" bind:value={mapping.amountMode}>
                <option value="signed">one signed column</option>
                <option value="negate">one column, positive means spending</option>
                <option value="outflow-inflow">outflow and inflow columns</option>
              </select>
            </label>
            {#if mapping.amountMode === 'outflow-inflow'}
              <label>Outflow column <select data-testid="map-outflow" bind:value={mapping.outflow}>{#each header as h}<option value={h}>{h}</option>{/each}</select></label>
              <label>Inflow column <select data-testid="map-inflow" bind:value={mapping.inflow}>{#each header as h}<option value={h}>{h}</option>{/each}</select></label>
            {:else}
              <label>Amount column <select data-testid="map-amount" bind:value={mapping.amount}>{#each header as h}<option value={h}>{h}</option>{/each}</select></label>
            {/if}
          </div>
        {/if}
        {#if current.kind === 'activity' && current.accounts.length > 1}
          <p><label>Account # in the file
            <select data-testid="inv-account-no" value={accountNo} onchange={(e) => chooseAccountNo(e.currentTarget.value)}>
              <option value="">Choose…</option>
              {#each current.accounts as no (no)}<option value={no}>{no}</option>{/each}
            </select></label></p>
        {/if}
        {#if current.kind === 'activity' && needsRates && !ratesNow?.map && !ratesNow?.error}<p class="dim" data-testid="inv-rates-loading">Getting US dollar rates from the Bank of Canada…</p>{/if}
        {#if candidates.error}<p class="error" data-testid="candidates-error">{candidates.error}</p>{/if}
        {#if current.kind === 'activity' && ratesNow?.error}<p><button data-testid="inv-rates-retry" onclick={() => ratesAttempt++}>Retry</button></p>{/if}
        {#if !plan}<p><button data-testid="skip-file" onclick={next}>Skip this file</button></p>{/if}
        {#if candidates.list.length}
          <p>
            <label>Into account
              <select data-testid="imp-account" bind:value={accountId}>
                <option value="">Choose…</option>
                {#each openAccounts as a (a.id)}<option value={a.id}>{a.name}</option>{/each}
              </select>
            </label>
            {#if current.kind === 'ofx' && current.statement.accountType}<span class="dim">file says {current.statement.accountType.toLowerCase()}</span>{/if}
          </p>
          {#if plan}
            <p data-testid="imp-summary" class="ok">{plan.summary}</p>
            {#if current.kind === 'ofx' && current.statement.ledgerBalance !== undefined && fileCheck}
              <p data-testid="imp-ledger" class={fileCheck.delta === 0 ? 'ok' : 'warn'}>
                The file's balance is {formatMoney(current.statement.ledgerBalance)}{#if fileCheck.loan} owed, {formatMoney(fileCheck.expected)} in Magpie{/if}; on {fileCheck.date} Magpie will show {formatMoney(fileCheck.shown)}.
                {#if fileCheck.delta !== 0}A difference means rows are missing on one side or the file's balance is stale; the import is still safe.{/if}
              </p>
              {#if fileCheck.loan && fileCheck.delta !== 0}
                <label class="adjust" data-testid="imp-adjust-label"><input type="checkbox" data-testid="imp-adjust" bind:checked={adjust} />
                  Also write an adjustment of {formatMoney(fileCheck.delta)} dated {fileCheck.date} so {fileCheck.name} matches the file</label>
              {/if}
            {/if}
            {#if current.kind === 'activity'}
              <p class="adjust">
                <label>Current value of the account <input data-testid="inv-value" inputmode="decimal" placeholder="from the broker's site" bind:value={valueText} /></label>
                {#if valueCheck && 'error' in valueCheck}
                  <span data-testid="inv-value-error" class="error">{valueCheck.error}</span>
                {:else if valueCheck}
                  <span data-testid="inv-adjust-note" class="dim">
                    {#if valueCheck.delta === 0}Matches; nothing to book.{:else}Books a {valueCheck.delta > 0 ? 'gain' : 'loss'} of {formatMoney(Math.abs(valueCheck.delta))} dated today, as a balance adjustment.{/if}
                  </span>
                {/if}
              </p>
              {#if ratesNow?.map}<p class="dim small" data-testid="inv-rates-credit">US dollar rows converted at daily rates from the Bank of Canada.</p>{/if}
            {/if}
            <table>
              <thead><tr><th>Date</th><th>Description</th><th class="money">Amount</th><th>Result</th></tr></thead>
              <tbody>
                {#each candidates.list as c (c.externalId)}
                  <tr data-testid={`cand-${c.externalId}`} class={resolution(c)}>
                    <td class="date">{c.date}</td><td>{c.descriptor}{#if c.memo} <span class="dim">· {c.memo}</span>{/if}</td>
                    <td class={`money ${c.amount < 0 ? 'neg' : 'pos'}`}>{formatMoney(c.amount)}</td><td class="res">{resolution(c)}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
            <p><button data-testid="commit-import" class="primary" disabled={busy || (!!valueCheck && 'error' in valueCheck)} onclick={() => void commitPlan()}>Import</button> <button data-testid="skip-file" onclick={next}>Skip this file</button></p>
          {/if}
        {/if}
      {/if}
    </div>
  {/if}

  </div>
  <div class="ynab">
  <h2 class="ynab">{isEmpty ? 'Start here: import your YNAB budget' : 'YNAB export (one-time cutover)'}</h2>
  <p class="dim">In YNAB, open the budget menu and choose Export budget; unzip it and pick the two files below.</p>
  <div class="files">
    <label>Register CSV <input type="file" accept=".csv,text/csv" data-testid="file-register" onchange={(e) => void onYnabFile(e, 'register')} /></label>
    <label>Plan CSV <input type="file" accept=".csv,text/csv" data-testid="file-plan" onchange={(e) => void onYnabFile(e, 'plan')} /></label>
  </div>
  {#if ynabError}<p class="error" data-testid="ynab-error">{ynabError}</p>{/if}
  {#if register && planRows}
    <h3>Accounts</h3>
    <p class="dim">Kind and on-budget were guessed from the rows; YNAB never categorises tracking accounts.</p>
    <p class="dim" data-testid="person-help"><b>Person:</b> {PERSON_HELP} Mark the account you used for that in YNAB, if any.</p>
    <table>
      <thead><tr><th>Account</th><th>Rows</th><th>Kind</th><th>On budget</th><th title={PERSON_HELP}>Person</th></tr></thead>
      <tbody>
        {#each choices as c, i (c.name)}
          <tr data-testid={`account-row-${i}`}>
            <td>{c.name}</td><td class="money">{c.rows}</td>
            <td><select data-testid={`kind-${i}`} bind:value={c.kind} disabled={c.person}>{#each KINDS as k}<option value={k}>{k}</option>{/each}</select></td>
            <td><input type="checkbox" data-testid={`onbudget-${i}`} bind:checked={c.onBudget} disabled={c.person} /></td>
            <td><input type="radio" name="person" data-testid={`person-${i}`} checked={c.person} onchange={() => setPerson(i)} /></td>
          </tr>
        {/each}
      </tbody>
    </table>
    <p>
      <label>Cutover month (Magpie's rules take over here; earlier months stay as YNAB had them)
        <select data-testid="cutover-month" bind:value={cutoverChoice} onchange={() => (build = null)}>
          {#each planMonths.slice(0, 24) as m (m)}<option value={m}>{monthLabel(m)}</option>{/each}
        </select>
      </label>
    </p>
    <p><button data-testid="analyse" onclick={analyse}>Analyse</button></p>
  {/if}
  {#if build}
    {@const r = build.report}
    <h3>What would be imported</h3>
    <p data-testid="report-counts">
      {r.counts.accounts} accounts, {r.counts.categories} categories in {r.counts.groups} groups, {r.counts.payees} payees,
      {r.counts.transactions} transactions ({r.counts.splits} splits, {r.counts.transfers} transfers, {r.counts.newRows} still to categorise),
      {r.counts.assignments} assignments, {r.counts.history} months of history. Cutover month: {monthLabel(build.cutoverMonth)}.
    </p>
    <p data-testid="report-mismatches" class={r.cutoverMismatches || r.activityMismatches ? 'error' : 'ok'}>
      {r.cutoverMismatches} cutover mismatches, {r.activityMismatches} activity mismatches
    </p>
    {#if r.creditCardFolded > 0}
      <p data-testid="report-cc">Ready to Assign is {formatMoney(r.creditCardFolded)} higher than in YNAB: money YNAB kept aside for card payments is simply money here.</p>
    {:else if r.creditCardFolded < 0}
      <p data-testid="report-cc">Ready to Assign is {formatMoney(-r.creditCardFolded)} lower than in YNAB: card balances YNAB had not covered with payment money count as real debt here.</p>
    {/if}
    <h4>{monthLabel(build.cutoverMonth)} available, YNAB vs Magpie</h4>
    <table>
      <thead><tr><th>Category</th><th class="money">YNAB</th><th class="money">Magpie</th></tr></thead>
      <tbody>
        {#each r.cutover as c (c.categoryId)}
          <tr data-testid={`verify-${c.categoryId}`} class:mismatch={c.ynab !== c.magpie}><td>{c.name}</td><td class="money">{formatMoney(c.ynab)}</td><td class="money">{formatMoney(c.magpie)}</td></tr>
        {/each}
      </tbody>
    </table>
    <h4>Account balances</h4>
    <ul>{#each r.balances as b (b.name)}<li>{b.name}: <span class="money">{formatMoney(b.working)}</span></li>{/each}</ul>
    {#if isEmpty}
      <p><button data-testid="import" class="primary" onclick={() => void doYnabImport()} disabled={busy}>{busy ? 'Importing…' : 'Import'}</button></p>
    {:else}
      <p class="error" data-testid="import-blocked">This database already has data. Delete all data in <a href="#/settings">Settings</a> first.</p>
    {/if}
  {/if}
  </div>
</section>

<style>
  .import { max-width: 1100px; margin: 0 auto; padding: 16px 24px; display: flex; flex-direction: column; }
  /* An empty database wants the YNAB cutover first; afterwards statements lead. */
  .import.empty .ynab { order: 0; }
  .import.empty .statements { order: 1; margin-top: 40px; border-top: 1px solid var(--line); padding-top: 24px; }
  .import:not(.empty) h2.ynab { margin-top: 40px; border-top: 1px solid var(--line); padding-top: 24px; }
  .panel { background: var(--bg1); border: 1px solid var(--line); border-radius: 8px; padding: 12px 16px; margin-bottom: 16px; }
  .panel h3 { margin: 0 0 8px; }
  .files { display: flex; gap: 24px; flex-wrap: wrap; }
  .files label { display: flex; flex-direction: column; gap: 4px; }
  .mapping { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px 16px; margin: 8px 0; }
  .mapping label { display: grid; gap: 3px; color: var(--dim); font-size: 0.9rem; }
  .dim { color: var(--dim); }
  .error { color: var(--red); }
  .ok { color: var(--teal); }
  .warn { color: var(--amber); }
  .adjust { display: flex; gap: 6px; align-items: center; margin: 4px 0 8px; }
  .primary { border-color: var(--blue); color: var(--blue); }
  table { border-collapse: collapse; margin: 8px 0 16px; width: 100%; }
  th, td { padding: 4px 10px; border-bottom: 1px solid var(--line); text-align: left; }
  th.money, td.money { text-align: right; }
  td.date { font-family: var(--font-mono); font-size: 0.9rem; white-space: nowrap; }
  tr.skip td { color: var(--dim); }
  tr.match td.res { color: var(--blue); }
  tr.new td.res { color: var(--amber); }
  tr.mismatch td { color: var(--red); }
  select { font: inherit; color: var(--text); background: var(--bg2); border: 1px solid var(--line); border-radius: 4px; }
  a { color: var(--blue); }
</style>
