<!-- Inline editor for one transaction: date, payee, amounts, a target or split lines, cleared (spec §6 Ledger). -->
<script lang="ts">
  import { sums } from './sums';
  import SimilarPayees from './SimilarPayees.svelte';
  import { app } from '../state/app.svelte';
  import { formatCents, formatMoney, parseCents } from '../domain/money';
  import type { LineTarget, TxDraft } from '../domain/transactions';
  import type { Transaction } from '../domain/types';
  import { alreadyEntered, cardAccount, editedReceipt, NEARBY_DAYS, receiptEditable, receiptLabel } from '../domain/receipts';
  import { shareSplit } from '../domain/shares';
  import type { Tax } from '../domain/tax';
  import CategoryPicker from './CategoryPicker.svelte';
  import TransactionPhotos from './TransactionPhotos.svelte';
  import { focusOnMount } from './focusOnMount';

  let { draft: initial, txId, payeeName: initialPayee = '', note = '', shared: initialShared = null, chooseAccount = false, focus = 'date', card = $bindable(''), receiptPercent = $bindable(''), receiptTotal: initialReceiptTotal = '', warn = {}, dateHint, offerKeepPhoto = false, keepPhoto = $bindable(false), onSkip, onMerge, onSave, onCancel, onDelete, onOutside }: {
    draft: TxDraft; txId?: string; payeeName?: string; note?: string; shared?: { accountId: string; percent: number } | null;
    /** With chooseAccount: the receipt total to start with when a person paid. Editing a row (txId) starts from its own receipt. */
    receiptTotal?: string;
    /** Fields filled from a receipt photo that need checking, each with the reason; a field's warning goes when it is typed in. */
    warn?: { card?: string; date?: string; amount?: string; payee?: string };
    /** A date backed by a bank row, offered as a button beside the date. */
    dateHint?: { date: string; label: string };
    /** Show a card-ending field and an account select as the first fields, for an editor not opened from a ledger. */
    chooseAccount?: boolean;
    /** With chooseAccount, the card ending as typed; kept by the caller between receipts. */
    card?: string;
    /** With chooseAccount, the person account's share of a receipt they paid, as typed; kept by the caller between receipts. */
    receiptPercent?: string;
    /** With chooseAccount: list the chosen account's rows near this date, each with a button that calls this instead of saving. */
    onSkip?: (tx: Transaction, accountId: string, date: string) => void;
    /** With onSkip: a second button that puts what was typed onto that row; `receipt` is set when a person paid. */
    onMerge?: (tx: Transaction, draft: TxDraft, payeeName: string, receipt: { total: number; percent: number } | null, shared: { accountId: string; percent: number } | null) => Promise<void>;
    /** Show "Keep this photo with the transaction" (quick add, while a photo is shown). */
    offerKeepPhoto?: boolean;
    /** With offerKeepPhoto: whether it is ticked. It follows the chosen categories' "Keep receipt photos" until ticked or unticked by hand. */
    keepPhoto?: boolean;
    /** The field that takes the keyboard on mount. */
    focus?: 'date' | 'payee';
    /** shared: undefined = unchanged (keep the stored split as edited), an object = re-derive, null = clear. */
    onSave: (draft: TxDraft, payeeName: string, shared: { accountId: string; percent: number } | null | undefined) => void | Promise<void>;
    onCancel: () => void; onDelete?: () => void;
    /**
     * Given, a press outside the editor with nothing changed calls it with what was pressed (the
     * parent closes the editor, or leaves that to the row's own toggle); with changes, the editor
     * stays open and says to save or cancel.
     */
    onOutside?: (target: Element) => void;
  } = $props();

  // The editor is mounted per edit, so capturing the initial props is the intent.
  // svelte-ignore state_referenced_locally
  let d = $state<TxDraft>({ ...$state.snapshot(initial), lines: $state.snapshot(initial).lines.map((l) => ({ ...l })) });
  // svelte-ignore state_referenced_locally
  let payee = $state(initialPayee);
  /** The existing payee just typed, when it differs from the one the row came with: payees like it are offered for merging. */
  // The row's own payee, by any of its names, is not a new choice; opening a row offers nothing.
  const similarId = $derived.by(() => {
    const id = app.payeeNamed(payee)?.id;
    return id && id !== app.payeeNamed(initialPayee)?.id ? id : undefined;
  });
  // svelte-ignore state_referenced_locally
  let outflow = $state(initial.outflow ? formatCents(initial.outflow) : '');
  // svelte-ignore state_referenced_locally
  let inflow = $state(initial.inflow ? formatCents(initial.inflow) : '');
  // svelte-ignore state_referenced_locally
  let lineText = $state<string[]>(initial.lines.map((l) => formatCents(Math.abs(l.amount))));
  let error = $state('');
  // svelte-ignore state_referenced_locally
  let warnings = $state({ ...warn });
  // svelte-ignore state_referenced_locally
  let sharedPerson = $state(initialShared?.accountId ?? '');
  // svelte-ignore state_referenced_locally
  let sharedPercent = $state(initialShared ? String(initialShared.percent) : '');
  const openAccounts = $derived(app.state.accounts.filter((a) => !a.closed)
    .sort((a, b) => Number(b.onBudget) - Number(a.onBudget) || a.sortOrder - b.sortOrder));
  const personAccounts = $derived(app.state.accounts.filter((a) => a.kind === 'person' && !a.closed));
  const canShare = $derived(() => { const a = app.state.accounts.find((x) => x.id === d.accountId); return !!a?.onBudget && a.kind !== 'person' && personAccounts.length > 0; });
  /** A split both people paid toward keeps the sheet's numbers (design D§4.2). */
  const shareLocked = $derived(!!txId && !app.canEditShare(txId));
  const writesToSheet = $derived(app.sheetConnected && !!sharedPerson && sharedPerson === app.state.settings.sheet?.personAccountId);
  const sharedChoice = $derived.by((): { accountId: string; percent: number } | null => {
    if (!canShare() || !sharedPerson) return null;
    const p = Number(sharedPercent);
    return Number.isFinite(p) && p > 0 && p <= 100 ? { accountId: sharedPerson, percent: p } : null;
  });

  const total = $derived((parseCents(inflow || '0') ?? 0) - (parseCents(outflow || '0') ?? 0));
  const sign = $derived(total < 0 ? -1 : 1);
  const lineSum = $derived(d.lines.reduce((s, l) => s + l.amount, 0));
  const remainder = $derived(total - lineSum);
  const canSave = $derived(total !== 0 && (!d.split || (remainder === 0 && d.lines.length > 0)));
  const accountsById = $derived(new Map(app.state.accounts.map((a) => [a.id, a])));
  /** A transfer between a budget account and a tracking account also needs a category (spec §4.3). */
  const xferNeedsCategory = (t: LineTarget) =>
    t.type === 'transfer' && accountsById.get(d.accountId)?.onBudget !== accountsById.get(t.accountId)?.onBudget;

  function focusWhen(node: HTMLElement, on: boolean) { if (on) focusOnMount(node); }

  // A card ending picks the account it is listed on.
  const cardKnown = $derived(cardAccount(app.state.accounts, card.trim()));
  function onCard() { warnings.card = undefined; if (cardKnown) d.accountId = cardKnown.id; }
  // A card kept from the last receipt must not sit beside an account picked by hand that it is not on.
  function onAccountPicked() { if (cardKnown && cardKnown.id !== d.accountId) card = ''; }

  // A receipt the person paid: the row holds the user's share of its total. Editing a row in their
  // account shows its receipt too, so a change to the amount cannot leave the receipt behind.
  // svelte-ignore state_referenced_locally
  const storedTx = txId ? app.transactionsSnap.find((t) => t.id === txId) : undefined;
  const storedReceipt = storedTx?.receipt;
  // A row read from the sheet takes its receipt from there, so only a row entered in Magpie shows it.
  const paidByPerson = $derived((chooseAccount || (!!storedTx && receiptEditable(storedTx))) && accountsById.get(d.accountId)?.kind === 'person');
  // svelte-ignore state_referenced_locally
  if (storedReceipt && receiptPercent === '') receiptPercent = String(storedReceipt.percent);
  // svelte-ignore state_referenced_locally
  let receiptTotal = $state(initialReceiptTotal || (storedReceipt ? formatCents(storedReceipt.total) : ''));
  const receiptCents = $derived(parseCents(receiptTotal || '0') ?? 0);
  function applyReceipt() {
    const p = Number(receiptPercent);
    if (receiptCents <= 0 || receiptPercent.trim() === '' || !Number.isFinite(p) || p < 0 || p > 100) return;
    outflow = formatCents(shareSplit(receiptCents, p).mine);
    inflow = '';
  }

  // Rows already near this date in the chosen account: the partner may have entered this receipt.
  const nearby = $derived(onSkip && /^\d{4}-\d{2}-\d{2}$/.test(d.date) && accountsById.get(d.accountId)
    ? alreadyEntered(app.transactionsSnap, accountsById.get(d.accountId)!, d.date, paidByPerson ? -receiptCents : total)
    : []);
  const payeeOf = (t: Transaction) => (t.payeeId ? app.state.payees.find((p) => p.id === t.payeeId)?.name ?? '' : '');
  /** A split must add up before its lines can go onto another row. */
  const canMerge = $derived(!d.split || (remainder === 0 && d.lines.length > 0));
  /** The receipt total and percent typed for a purchase a person paid, when both are usable. */
  const typedReceipt = $derived.by(() => {
    const p = Number(receiptPercent);
    return paidByPerson && receiptCents > 0 && receiptPercent.trim() !== '' && Number.isFinite(p) && p >= 0 && p <= 100
      ? { total: receiptCents, percent: p } : null;
  });
  /** A save or merge under way: a second press while it runs (converting a kept photo takes seconds) would enter it twice. */
  let busy = $state(false);
  async function merge(tx: Transaction) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      await onMerge?.(tx, withTax({ ...$state.snapshot(d), outflow: total < 0 ? -total : 0, inflow: total > 0 ? total : 0 }), payee.trim(), typedReceipt, sharedChoice);
    } catch (e) { error = (e as Error).message; } finally { busy = false; }
  }

  // Ticked by default while any chosen category keeps receipt photos, until the person decides.
  let keepDecided = false;
  const keepByCategory = $derived.by(() => {
    const ids = d.split ? d.lines.map((l) => l.target.type === 'category' ? l.target.categoryId : undefined) : [d.target.type === 'category' ? d.target.categoryId : undefined];
    return ids.some((id) => id && app.state.categories.find((c) => c.id === id)?.keepPhotos);
  });
  $effect(() => { if (offerKeepPhoto && !keepDecided) keepPhoto = keepByCategory; });

  // GST and PST as printed on the receipt, kept as typed text per line (or for the one-line row).
  // A purchase a person paid stores your share of the receipt's tax, so its boxes show it worked back.
  // svelte-ignore state_referenced_locally
  const workBack = !!storedTx && receiptEditable(storedTx) && !!storedReceipt && storedTx.amount !== 0 && !initial.split;
  const taxText = (c: number | undefined) => (c === undefined ? '' : formatCents(c));
  function shownTax(t: Tax | undefined): Tax | undefined {
    if (!t || !workBack) return t;
    const k = storedReceipt!.total / Math.abs(storedTx!.amount);
    return { gst: Math.round(t.gst * k), pst: Math.round(t.pst * k) };
  }
  // svelte-ignore state_referenced_locally
  const initialTax = shownTax(initial.tax);
  let gstText = $state(taxText(initialTax?.gst));
  let pstText = $state(taxText(initialTax?.pst));
  // svelte-ignore state_referenced_locally
  let lineGst = $state<string[]>(initial.lines.map((l) => taxText(l.tax?.gst)));
  // svelte-ignore state_referenced_locally
  let linePst = $state<string[]>(initial.lines.map((l) => taxText(l.tax?.pst)));
  let taxOpen = $state(false);
  const taxTyped = $derived([gstText, pstText, ...lineGst, ...linePst].some((t) => t.trim() !== ''));
  // Open while the row has tax or a chosen category keeps receipt photos; what is typed never hides.
  const taxShown = $derived(taxOpen || taxTyped || keepByCategory);
  /**
   * One-line boxes hold the whole receipt's tax while the row is a share of a receipt (a share
   * chosen, or a receipt total a person paid); otherwise, and per line when split, the line's own.
   * Every switch between the two converts what is in the boxes, so their number keeps its meaning.
   */
  const receiptMode = () => !!sharedChoice || (paidByPerson && !!typedReceipt);
  const taxIsReceipts = $derived(!d.split && receiptMode());
  /** The receipt's whole total, and the part of it this row's one line holds, in cents. */
  const receiptWhole = () => (paidByPerson && typedReceipt ? typedReceipt.total : storedTx?.shared?.total ?? Math.abs(total));
  const yourPart = () => (paidByPerson && typedReceipt ? shareSplit(typedReceipt.total, typedReceipt.percent).mine : Math.abs(total));
  function rescale(text: string, k: number): string {
    const c = parseCents(text);
    return c === null || !Number.isFinite(k) ? text : formatCents(Math.round(c * k));
  }

  function taxFrom(gst: string, pst: string): Tax | undefined {
    if (!gst.trim() && !pst.trim()) return undefined;
    const g = gst.trim() ? parseCents(gst) : 0;
    const p = pst.trim() ? parseCents(pst) : 0;
    if (g === null || p === null) throw new Error('GST and PST must be amounts.');
    return { gst: g, pst: p };
  }
  /** The draft to hand on, its tax read from the boxes; an empty pair means no tax. */
  function withTax(snap: TxDraft): TxDraft {
    const { tax: _drop, ...rest } = snap;
    if (snap.split) {
      return { ...rest, lines: snap.lines.map((l, i) => {
        const { tax: _old, ...line } = l;
        const t = taxFrom(lineGst[i] ?? '', linePst[i] ?? '');
        return t ? { ...line, tax: t } : line;
      }) };
    }
    let t = taxFrom(gstText, pstText);
    // A purchase a person paid keeps your share of the receipt's tax, as the row is your share of its
    // total. A shared row's receipt tax is scaled by the store, which knows the share's lines.
    if (t && paidByPerson && typedReceipt) {
      const k = yourPart() / typedReceipt.total;
      t = { gst: Math.round(t.gst * k), pst: Math.round(t.pst * k) };
    }
    return t ? { ...rest, tax: t } : rest;
  }

  // The category last pre-filled from the payee, so a later payee may replace it but never one the person picked.
  let prefilled = $state<string | null>(null);
  function prefillCategory() {
    if (d.split || !accountsById.get(d.accountId)?.onBudget) return;
    const mine = d.target.type === 'none' || (d.target.type === 'category' && d.target.categoryId === prefilled);
    if (!mine) return;
    const categoryId = app.categoryForPayee(payee);
    d.target = categoryId ? { type: 'category', categoryId } : { type: 'none' };
    prefilled = categoryId ?? null;
  }
  // A new entry handed a payee (one a receipt photo suggested) gets its category as if it were typed.
  // svelte-ignore state_referenced_locally
  if (!txId && initialPayee) prefillCategory();

  function setLineAmount(i: number, text: string) {
    lineText[i] = text;
    const v = parseCents(text);
    if (v !== null) d.lines[i]!.amount = sign * v;
  }
  function toggleSplit() {
    if (!d.split) {
      d.split = true;
      d.lines = [{ target: d.target, amount: total, memo: '' }, { target: { type: 'none' }, amount: 0, memo: '' }];
      lineText = [formatCents(Math.abs(total)), ''];
      // The first line starts as the whole row, so the row's tax goes with it, as that line's own.
      const k = receiptMode() ? yourPart() / receiptWhole() : 1;
      lineGst = [rescale(gstText, k), ''];
      linePst = [rescale(pstText, k), ''];
      gstText = pstText = '';
    } else {
      const first = Math.abs(d.lines[0]?.amount ?? 0);
      d.split = false;
      d.target = d.lines[0]?.target ?? { type: 'none' };
      d.lines = [];
      lineText = [];
      // Back on one line of a share, the boxes speak for the whole receipt again.
      const k = receiptMode() && first ? receiptWhole() / first : 1;
      gstText = rescale(lineGst[0] ?? '', k);
      pstText = rescale(linePst[0] ?? '', k);
      lineGst = [];
      linePst = [];
    }
  }
  function addLine() {
    d.lines.push({ target: { type: 'none' }, amount: remainder, memo: '' });
    lineText.push(remainder ? formatCents(Math.abs(remainder)) : '');
    lineGst.push('');
    linePst.push('');
  }
  function removeLine(i: number) { d.lines.splice(i, 1); lineText.splice(i, 1); lineGst.splice(i, 1); linePst.splice(i, 1); }
  function withCategory(t: LineTarget, categoryId: string | undefined): LineTarget {
    return t.type === 'transfer' ? { ...t, ...(categoryId ? { categoryId } : { categoryId: undefined }) } : t;
  }
  async function save() {
    if (busy) return;
    busy = true;
    error = '';
    try {
      // Only a changed share re-derives the lines; a memo edit on a claim-based split must not.
      const key = (s: { accountId: string; percent: number } | null | undefined) => (s ? `${s.accountId}|${s.percent}` : '');
      const sharedArg = key(initialShared) === key(sharedChoice) ? undefined : (sharedChoice ?? null);
      // A new row's receipt goes along only while the amount is still the share of it (an outflow
      // edited by hand drops it). An existing row's goes when it or the amount changed, and the
      // store refuses a mismatch then; a cleared receipt total removes it.
      const edited = txId && paidByPerson ? editedReceipt(storedReceipt, typedReceipt, !receiptTotal.trim(), total !== storedTx?.amount) : undefined;
      const receipt = txId
        ? (edited !== undefined ? { receipt: edited } : {})
        : (typedReceipt && -shareSplit(typedReceipt.total, typedReceipt.percent).mine === total ? { receipt: typedReceipt } : {});
      await onSave(withTax({ ...$state.snapshot(d), outflow: total < 0 ? -total : 0, inflow: total > 0 ? total : 0, ...receipt }), payee.trim(), sharedArg);
    } catch (e) { error = (e as Error).message; } finally { busy = false; }
  }
  // Everything a person can change, so a press outside can tell an untouched editor from one with work in it.
  const changeKey = () => JSON.stringify([$state.snapshot(d), payee, outflow, inflow, $state.snapshot(lineText), gstText, pstText, $state.snapshot(lineGst), $state.snapshot(linePst), sharedPerson, sharedPercent, receiptTotal, receiptPercent, card]);
  // Taken after the payee pre-fill above, which is the editor's own doing, not the person's.
  const untouched = changeKey();
  let root: HTMLDivElement | undefined;
  let unsaved = $state(false);
  let holdClick = false;
  function onWindowPointerDown(e: PointerEvent) {
    holdClick = false;
    const target = e.target as Element | null;
    // The page's own scrollbar reports the root element: scrolling is not leaving the editor.
    if (!onOutside || !root || !target || root.contains(target) || target === document.documentElement) return;
    if (changeKey() === untouched) { onOutside(target); return; }
    unsaved = true;
    holdClick = true;
  }
  /** The click after a refused press would otherwise open another row, or toggle this one shut, over the changes. */
  function onWindowClick(e: MouseEvent) {
    if (!holdClick) return;
    holdClick = false;
    e.stopPropagation();
    e.preventDefault();
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && canSave) void save();
    if (e.key === 'Escape') onCancel();
  }
</script>

{#snippet flag(field: 'card' | 'date' | 'amount' | 'payee')}
  {#if warnings[field]}<span class="warn" data-testid={`ed-warn-${field}`} title={warnings[field]} aria-label={`Check this: ${warnings[field]}`}>⚠</span>{/if}
{/snippet}

<svelte:window onpointerdown={onWindowPointerDown} onclickcapture={onWindowClick} />

<div class="editor" data-testid="editor" bind:this={root}>
  {#if note}<p class="note">{note}</p>{/if}
  <div class="grid">
    {#if chooseAccount}
      <div class="account">
        <label><span>Card{@render flag('card')}</span> <input data-testid="ed-card" class="card" inputmode="numeric" maxlength="4" placeholder="Last 4" bind:value={card} oninput={onCard} onkeydown={onKey} /></label>
        <label>Account
          <select data-testid="ed-account" bind:value={d.accountId} onchange={onAccountPicked} onkeydown={onKey}>
            {#each openAccounts as a (a.id)}<option value={a.id}>{a.name}</option>{/each}
          </select>
        </label>
        {#if /^\d{4}$/.test(card.trim()) && !cardKnown}
          <span class="hint" data-testid="ed-card-unknown">No account has a card ending {card.trim()}. Add it from the account's "…" menu on Accounts.</span>
        {/if}
      </div>
    {/if}
    {#if paidByPerson}
      <div class="account">
        <label><span>Receipt total{@render flag('amount')}</span> <input data-testid="ed-receipt-total" use:sums class="money" bind:value={receiptTotal} oninput={() => { warnings.amount = undefined; applyReceipt(); }} onkeydown={onKey} /></label>
        <label>Their share % <input data-testid="ed-receipt-percent" use:sums={'number'} class="money" bind:value={receiptPercent} oninput={applyReceipt} onkeydown={onKey} /></label>
        <span class="hint">{accountsById.get(d.accountId)?.name} paid. This row holds your share (the outflow), so it says what you owe them.</span>
      </div>
    {/if}
    <label><span>Date{@render flag('date')}</span> <input type="date" data-testid="ed-date" bind:value={d.date} use:focusWhen={focus === 'date'} oninput={() => (warnings.date = undefined)} onkeydown={onKey} />
      {#if dateHint && d.date !== dateHint.date}
        <button type="button" class="hint-btn" data-testid="ed-date-hint" title={dateHint.label} onclick={() => { d.date = dateHint.date; warnings.date = undefined; }}>Use {dateHint.date}</button>
      {/if}
    </label>
    <label><span>Payee{@render flag('payee')}</span> <input data-testid="ed-payee" list="payee-list" bind:value={payee} use:focusWhen={focus === 'payee'} oninput={() => { warnings.payee = undefined; prefillCategory(); }} onkeydown={onKey} /></label>
    <datalist id="payee-list">{#each app.state.payees as p (p.id)}<option value={p.name}></option>{/each}</datalist>
    <label><span>Outflow{#if !paidByPerson}{@render flag('amount')}{/if}</span> <input data-testid="ed-outflow" use:sums class="money" bind:value={outflow} oninput={() => { if (!paidByPerson) warnings.amount = undefined; }} onkeydown={onKey} /></label>
    <label>Inflow <input data-testid="ed-inflow" use:sums class="money" bind:value={inflow} onkeydown={onKey} /></label>
    <label class="wide">Memo <input data-testid="ed-memo" bind:value={d.memo} onkeydown={onKey} /></label>
    <label class="check"><input type="checkbox" data-testid="ed-cleared" checked={d.cleared === 'cleared'}
      onchange={(e) => (d.cleared = e.currentTarget.checked ? 'cleared' : 'uncleared')} /> Cleared</label>
  </div>
  {#if !d.split}
    <div class="target">
      <label>Category <CategoryPicker testid="ed-target" value={d.target} accountId={d.accountId} onChange={(t) => (d.target = t)} /></label>
      {#if xferNeedsCategory(d.target)}
        <label>Budget category for this transfer
          <CategoryPicker testid="ed-xfer-category" mode="categories" accountId={d.accountId}
            value={d.target.type === 'transfer' && d.target.categoryId ? { type: 'category', categoryId: d.target.categoryId } : { type: 'none' }}
            onChange={(t) => (d.target = withCategory(d.target, t.type === 'category' ? t.categoryId : undefined))} />
        </label>
      {/if}
    </div>
  {:else}
    <table class="lines">
      <tbody>
        {#each d.lines as line, i (i)}
          <tr>
            <td><CategoryPicker testid={`ed-line-${i}-target`} value={line.target} accountId={d.accountId} onChange={(t) => (line.target = t)} /></td>
            {#if xferNeedsCategory(line.target)}
              <td><CategoryPicker testid={`ed-line-${i}-xfer-category`} mode="categories" accountId={d.accountId}
                value={line.target.type === 'transfer' && line.target.categoryId ? { type: 'category', categoryId: line.target.categoryId } : { type: 'none' }}
                onChange={(t) => (line.target = withCategory(line.target, t.type === 'category' ? t.categoryId : undefined))} /></td>
            {/if}
            <td><input data-testid={`ed-line-${i}-amount`} use:sums class="money" value={lineText[i] ?? ''} oninput={(e) => setLineAmount(i, e.currentTarget.value)} /></td>
            {#if taxShown}
              <td><input data-testid={`ed-line-${i}-gst`} use:sums class="money tax" placeholder="GST" aria-label="GST" bind:value={lineGst[i]} onkeydown={onKey} /></td>
              <td><input data-testid={`ed-line-${i}-pst`} use:sums class="money tax" placeholder="PST" aria-label="PST" bind:value={linePst[i]} onkeydown={onKey} /></td>
            {/if}
            <td><input data-testid={`ed-line-${i}-memo`} placeholder="Memo" bind:value={line.memo} /></td>
            <td><button data-testid={`ed-line-remove-${i}`} title="Remove line" onclick={() => removeLine(i)}>×</button></td>
          </tr>
        {/each}
        <tr><td colspan="7">
          <button data-testid="ed-line-add" onclick={addLine}>Add line</button>
          <span data-testid="ed-remainder" class="remainder" class:neg={remainder !== 0}>Remainder {formatMoney(remainder)}</span>
        </td></tr>
      </tbody>
    </table>
  {/if}
  <!-- Split sits with the category it divides, and the share (which re-derives the lines) under it. -->
  <div class="split-row">
    <button data-testid="ed-split" onclick={toggleSplit}>{d.split ? 'Unsplit' : 'Split'}</button>
    {#if !taxShown}<button data-testid="ed-tax" onclick={() => (taxOpen = true)}>Tax</button>{/if}
    {#if taxShown && !d.split}
      <label>GST <input data-testid="ed-gst" use:sums class="money tax" bind:value={gstText} onkeydown={onKey} /></label>
      <label>PST <input data-testid="ed-pst" use:sums class="money tax" bind:value={pstText} onkeydown={onKey} /></label>
      {#if taxIsReceipts}<span class="hint" data-testid="ed-tax-share">On the receipt; your share is kept.</span>{/if}
    {/if}
  </div>
  {#if canShare()}
    <div class="shared">
      <label>Shared with
        <select data-testid="ed-shared-person" bind:value={sharedPerson} disabled={shareLocked}>
          <option value="">Not shared</option>
          {#each personAccounts as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
        </select>
      </label>
      {#if sharedPerson}
        <label>Their share % <input data-testid="ed-shared-percent" use:sums={'number'} class="money" bind:value={sharedPercent} onkeydown={onKey} disabled={shareLocked} /></label>
        {#if shareLocked}
          <span class="dim" data-testid="ed-shared-locked">Edit this one in the sheet: you both paid part of it.</span>
        {:else}
          <span class="dim">Saving re-derives the lines: your share to the category, the rest to {personAccounts.find((p) => p.id === sharedPerson)?.name}.</span>
          {#if writesToSheet}<span class="dim" data-testid="ed-shared-sheet-note">Also writes this row to the shared sheet.</span>{/if}
        {/if}
      {/if}
    </div>
  {/if}
  {#if nearby.length}
    <div class="nearby">
      <span class="hint">Already entered? {accountsById.get(d.accountId)?.name} within {NEARBY_DAYS} days of {d.date}:</span>
      <ul data-testid="ed-nearby">
        {#each nearby as n (n.tx.id)}
          <li data-testid={`ed-nearby-${n.tx.id}`}>
            <span class="date">{n.tx.date}</span>
            <span>{payeeOf(n.tx)}</span>
            <span class="hint">{n.tx.memo}</span>
            <span class="money">{formatMoney(n.tx.amount)}</span>
            <span class="hint">{receiptLabel(n.tx)}</span>
            <span class="fits">{n.fits ? 'amount fits' : ''}</span>
            <span class="row-actions">
              <button onclick={() => onSkip?.(n.tx, d.accountId, d.date)}>Already entered</button>
              {#if onMerge}
                <button disabled={!canMerge || busy} title="Put what you typed here (payee, memo, category or split) onto this row" onclick={() => void merge(n.tx)}>Merge</button>
              {/if}
            </span>
          </li>
        {/each}
      </ul>
    </div>
  {/if}
  {#if txId}<TransactionPhotos transactionId={txId} />{/if}
  {#if offerKeepPhoto}
    <label class="check keep"><input type="checkbox" data-testid="qa-keep-photo" checked={keepPhoto}
      onchange={(e) => { keepDecided = true; keepPhoto = e.currentTarget.checked; }} /> Keep this photo with the transaction</label>
  {/if}
  <div class="actions">
    <span class="spacer"></span>
    {#if onDelete}<button data-testid="ed-delete" class="danger" onclick={onDelete}>Delete</button>{/if}
    <button data-testid="ed-cancel" onclick={onCancel}>Cancel</button>
    <button data-testid="ed-save" class="primary" disabled={!canSave || busy} onclick={() => void save()}>Save</button>
  </div>
  <!-- After Save, so typing a payee never puts tick boxes between the fields the keyboard moves through. -->
  {#if similarId}<div data-testid="ed-similar"><SimilarPayees payeeId={similarId} /></div>{/if}
  {#if unsaved}<p class="error" data-testid="ed-unsaved">Save or cancel your changes first.</p>{/if}
  {#if error}<p class="error" data-testid="ed-error">{error}</p>{/if}
</div>

<style>
  .editor { background: var(--bg1); border: 1px solid var(--blue-deep); border-radius: 8px; padding: 12px; display: grid; gap: 10px; text-align: left; font-size: 0.95rem; }
  .note { margin: 0; color: var(--amber); }
  .grid { display: grid; grid-template-columns: 150px 1fr 120px 120px; gap: 10px 14px; align-items: end; }
  label { display: grid; gap: 3px; color: var(--dim); min-width: 0; }
  .grid input { width: 100%; min-width: 0; }
  label.wide { grid-column: 1 / 3; }
  .account { grid-column: 1 / -1; display: flex; gap: 10px 20px; align-items: end; flex-wrap: wrap; }
  .account input.card { width: 80px; font-family: var(--font-mono); }
  .account input.money { width: 110px; }
  .hint { color: var(--dim); font-size: 0.85rem; }
  .warn { color: var(--amber); margin-left: 4px; cursor: help; }
  .hint-btn { margin-top: 4px; font-size: 0.8rem; }
  .split-row { display: flex; gap: 10px 14px; align-items: end; flex-wrap: wrap; }
  .split-row label { flex: none; }
  input.tax { width: 90px; }
  .nearby ul { list-style: none; margin: 4px 0 0; padding: 0; }
  .nearby li { display: grid; grid-template-columns: 100px 1fr 1fr 90px 170px 90px auto; gap: 10px; align-items: center; padding: 3px 0; border-bottom: 1px solid var(--line); }
  .nearby .date { color: var(--dim); font-family: var(--font-mono); }
  .fits { color: var(--teal); font-size: 0.85rem; }
  .row-actions { display: flex; gap: 6px; }
  .account select { font: inherit; color: var(--text); background: var(--bg2); border: 1px solid var(--line); border-radius: 4px; padding: 3px 6px; }
  label.check { display: flex; align-items: center; gap: 6px; }
  .money { text-align: right; font-family: var(--font-mono); }
  .target { display: flex; gap: 14px; }
  /* Labels keep their size and the explanation wraps below them, so a narrow window never squeezes an input over its neighbour. */
  .shared { display: flex; flex-wrap: wrap; gap: 10px 20px; align-items: end; }
  .shared label, .account label { flex: none; }
  .shared input.money { width: 90px; }
  .shared .dim, .account .hint { flex: 1 1 260px; min-width: 0; }
  .shared select { font: inherit; color: var(--text); background: var(--bg2); border: 1px solid var(--line); border-radius: 4px; padding: 3px 6px; }
  .shared .dim { color: var(--dim); font-size: 0.85rem; }
  .lines { border-collapse: collapse; }
  .lines td { padding: 3px 6px 3px 0; }
  .remainder { margin-left: 12px; color: var(--teal); font-family: var(--font-mono); }
  .remainder.neg { color: var(--red); }
  .actions { display: flex; gap: 8px; }
  .spacer { flex: 1; }
  .danger { color: var(--red); border-color: var(--red); }
  .primary { border-color: var(--blue); color: var(--blue); }
  .error { color: var(--red); margin: 0; }
</style>
