<!-- Every imported row still to categorise, with the payee's last category pre-filled (spec §4.5, §4.6). -->
<script lang="ts">
  import { app } from '../state/app.svelte';
  import { undoStack } from '../state/undo.svelte';
  import { toast, undoToast } from './toast.svelte';
  import { payeeLastCategories, suggestPayee } from '../domain/payees';
  import { formatMoney } from '../domain/money';
  import type { LineTarget } from '../domain/transactions';
  import type { SheetFlag } from '../domain/sheetLink';
  import CategoryPicker from './CategoryPicker.svelte';
  import TransactionEditor from './TransactionEditor.svelte';
  import SimilarPayees from './SimilarPayees.svelte';
  import BulkBar from './BulkBar.svelte';
  import { draftFromTransaction, type TxDraft } from '../domain/transactions';
  import type { Transaction } from '../domain/types';
  import { needsCategory } from '../domain/ledger';
  import { transferTwin } from '../domain/transferPair';

  const accountsById = $derived(new Map(app.state.accounts.map((a) => [a.id, a])));
  const items = $derived(app.state.transactions
    .filter((t) => t.status === 'new' && accountsById.get(t.accountId)?.onBudget)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)));
  // One pass over the table per change, not one per row per render.
  const lastCategories = $derived(payeeLastCategories(app.transactionsSnap, accountsById));
  const prefill = (payeeId?: string): LineTarget => {
    const c = payeeId ? lastCategories.get(payeeId) : undefined;
    return c ? { type: 'category', categoryId: c } : { type: 'none' };
  };
  // Rows grouped by amount, so finding each row's twin looks only at rows of the opposite amount.
  const byAmount = $derived.by(() => {
    const m = new Map<number, Transaction[]>();
    for (const t of app.transactionsSnap) if (!t.deleted) m.set(t.amount, [...(m.get(t.amount) ?? []), t]);
    return m;
  });
  /** The other half of a move imported from both accounts (a card payment and its chequing row), if one is there. */
  const twinOf = (t: Transaction) => transferTwin(t, byAmount.get(-t.amount) ?? [], accountsById, app.state.settings.cutoverMonth);
  async function joinTwin(t: Transaction, twin: Transaction) {
    await app.joinTransfer(t.id, twin.id);
    undoToast(`Made a transfer with ${accountsById.get(twin.accountId)?.name ?? 'the other account'}`);
  }
  /** Explicit picks by transaction id; anything else shows its pre-fill. */
  let picks = $state<Record<string, LineTarget>>({});
  /** For a row whose payee has no history: the existing payee it probably is (spec §10 payee suggestions). */
  const sameAs = (payeeId?: string) => {
    if (!payeeId || lastCategories.has(payeeId)) return null;
    const p = app.state.payees.find((x) => x.id === payeeId);
    return p ? suggestPayee(p.name, app.payeesSnap, (id) => lastCategories.has(id), payeeId) : null;
  };
  /** Merges the row's payee into the one it looks like, then offers that payee's other look-alikes on the row. */
  async function acceptSameAs(rowId: string, payeeId: string, into: string) {
    await app.mergePayees([payeeId, into], into);
    undoToast('Merged payee');
    similarFor = rowId;
  }
  const targetFor = (id: string, payeeId?: string) => picks[id] ?? prefill(payeeId);
  /** A transfer between a budget account and a tracking one is spending or income, so it needs a budget category (spec §4.3). */
  const xferNeedsCategory = (accountId: string, t: LineTarget) => t.type === 'transfer' && !!accountsById.get(accountId)
    && needsCategory({ transferAccountId: t.accountId, amount: 0, memo: '' }, accountsById.get(accountId)!, accountsById.get(t.accountId));
  const prefilled = $derived(items.filter((t) => !picks[t.id] && prefill(t.payeeId).type !== 'none'));
  const payeeName = (pid?: string) => (pid ? app.state.payees.find((p) => p.id === pid)?.name ?? '' : '');
  const accountName = (aid: string) => accountsById.get(aid)?.name ?? '';

  // Open share claims (spec §5.4): rows the user paid on the shared sheet that no bank row has claimed yet.
  const openClaims = $derived(app.state.claims.filter((c) => c.status === 'open').sort((a, b) => (a.date < b.date ? -1 : 1)));
  const personAccountId = $derived(app.state.settings.sheet?.personAccountId ?? '');
  const dayDiff = (a: string, b: string) => Math.abs((Date.parse(a) - Date.parse(b)) / 86400000);
  const candidatesFor = (claim: { paid: number; date: string }) => app.state.transactions
    .filter((t) => {
      const a = accountsById.get(t.accountId);
      return a?.onBudget && a.kind !== 'person' && t.lines.length === 1 && !t.lines[0]!.transferAccountId && !t.shared && t.amount === -claim.paid && dayDiff(t.date, claim.date) <= 45;
    })
    .sort((a, b) => dayDiff(a.date, claim.date) - dayDiff(b.date, claim.date));
  let claimPicks = $state<Record<string, string>>({});
  async function applyClaim(id: string) {
    const cands = candidatesFor(openClaims.find((c) => c.id === id)!);
    // A pick made earlier may no longer be a candidate (the row got shared some other way).
    const picked = claimPicks[id];
    if (picked && !cands.some((t) => t.id === picked)) delete claimPicks[id];
    const txId = cands.find((t) => t.id === claimPicks[id])?.id ?? cands[0]?.id;
    if (!txId || !personAccountId) return;
    error = '';
    try {
      await app.applyClaim(id, txId, personAccountId);
      undoToast('Applied shared claim');
    } catch (e) { error = (e as Error).message; }
  }
  async function dismissClaim(id: string) {
    await app.dismissClaim(id);
    undoToast('Dismissed claim');
  }

  // Shared sheet decisions (design D§4.6): recomputed by every sheet cycle, settled here.
  const flags = $derived(app.sheetFlags);

  /** What is wrong with a sheet row Magpie cannot read, as the end of a sentence. */
  function unreadableText(f: Extract<SheetFlag, { kind: 'unreadable' }>): string {
    switch (f.problem) {
      case 'noDate': return 'has no date';
      case 'badDate': return `has a date Magpie can't read: "${f.cell}"`;
      case 'badAmount': return `has an amount Magpie can't read: "${f.cell}"`;
      case 'noAmount': return 'has no amount in either Paid column';
      case 'badPercent': return `has a percent Magpie can't read: "${f.cell}"`;
      case 'noPercent': return 'has no percent';
    }
  }
  /** Unreadable rows may have no ID yet, so they are keyed by tab and row. */
  const flagKey = (f: SheetFlag) => (f.kind === 'noTab' ? `noTab-${f.year}` : f.kind === 'unreadable' ? `unreadable-${f.year}-${f.row}` : `${f.kind}-${f.rowId}`);
  const txOf = (id: string) => app.state.transactions.find((t) => t.id === id);
  const sheetLine = (r: { date: string; mine: number; theirs: number; percent: number; where: string; what: string }) =>
    `${r.date} · ${formatMoney(r.mine + r.theirs)} · ${r.percent}% · ${r.where}${r.what ? ` · ${r.what}` : ''}`;
  const magpieLine = (txId: string) => {
    const t = txOf(txId);
    return t ? `${t.date} · ${formatMoney(t.shared?.total ?? t.receipt?.total ?? -t.amount)} · ${t.shared?.percent ?? t.receipt?.percent ?? 0}% · ${payeeName(t.payeeId) || t.memo}` : '';
  };
  /** A row Magpie wrote for a purchase the partner paid, rather than for the user's own shared bank row. */
  const paidByThem = (txId: string) => { const t = txOf(txId); return !!t && !t.shared; };
  const plainLine = (txId: string) => {
    const t = txOf(txId);
    return t ? `${t.date} · ${formatMoney(t.amount)} · ${payeeName(t.payeeId) || t.memo}` : '';
  };
  async function settle(run: () => Promise<void>, done: string) {
    error = '';
    try { await run(); undoToast(done); } catch (e) { error = (e as Error).message; }
  }
  let error = $state('');
  let armed = $state(false);
  let armTimer: ReturnType<typeof setTimeout> | undefined;

  // The full editor under a row, for what the quick fields cannot do (a share, a split, the date).
  let editing = $state<string | null>(null);
  /** The row as a draft, starting from the category Review shows for it (a pick or the payee's pre-fill). */
  function editorDraft(t: Transaction): TxDraft {
    const draft = draftFromTransaction($state.snapshot(t));
    if (!draft.split && draft.target.type === 'none') draft.target = $state.snapshot(targetFor(t.id, t.payeeId));
    return draft;
  }
  /** A click on a row away from its fields and buttons opens (or closes) the full editor, as Edit… does. */
  function rowClick(e: MouseEvent, id: string) {
    if ((e.target as Element).closest('input, button, select, textarea, a, label, [role="option"], [role="listbox"]')) return;
    editing = editing === id ? null : id;
  }
  async function saveEdit(id: string, draft: TxDraft, payee: string, shared: { accountId: string; percent: number } | null | undefined) {
    await app.updateTransaction(id, draft, payee, shared);
    editing = null;
    undoToast('Saved transaction');
  }
  async function deleteEdit(id: string) {
    editing = null;
    await app.deleteTransaction(id);
    undoToast('Deleted transaction');
  }

  async function confirm(id: string, payeeId?: string) {
    error = '';
    try {
      await app.confirmTransaction(id, targetFor(id, payeeId));
      undoToast('Confirmed');
    } catch (e) { error = (e as Error).message; }
  }
  // Ticked rows for the bulk bar, by transaction id.
  let ticks = $state<Record<string, boolean>>({});
  // A row that leaves Review (confirmed, deleted, synced away) drops its tick, so an undo brings it back unticked.
  $effect(() => {
    const here = new Set(items.map((t) => t.id));
    const gone = Object.keys(ticks).filter((id) => !here.has(id));
    if (gone.length) ticks = Object.fromEntries(Object.entries(ticks).filter(([id]) => here.has(id)));
  });
  const tickedRows = $derived(items.filter((t) => ticks[t.id]));
  const allTicked = $derived(items.length > 0 && items.every((t) => ticks[t.id]));
  /** The row whose payee was just set, offering payees like it to merge in. */
  let similarFor = $state<string | null>(null);
  /** Saved on Enter or when the field loses focus; a new payee also changes the category pre-filled from its history. */
  async function edit(id: string, change: { payeeName?: string; memo?: string }) {
    error = '';
    if (change.payeeName !== undefined) similarFor = null;
    try {
      const before = payeeName(app.state.transactions.find((t) => t.id === id)?.payeeId);
      const { moved } = await app.editPayeeAndMemo(id, change);
      const after = payeeName(app.state.transactions.find((t) => t.id === id)?.payeeId);
      undoToast(moved ? `Merged ${before} into ${after} (${moved} ${moved === 1 ? 'row' : 'rows'})`
        : change.memo === undefined ? 'Changed payee' : 'Changed memo');
      if (change.payeeName !== undefined) similarFor = id;
    } catch (e) { error = (e as Error).message; }
  }
  /** Escape puts the stored value back and leaves the field, so nothing is saved. */
  function fieldKey(e: KeyboardEvent & { currentTarget: HTMLInputElement }, stored: string, leaveOnEnter = false) {
    // Enter saves through the change event; leaving the field shows its full text wrapped again. The payee
    // stays put, since Enter there may be picking a suggestion from its list.
    if (e.key === 'Enter' && leaveOnEnter) { e.currentTarget.blur(); return; }
    if (e.key !== 'Escape') return;
    e.currentTarget.value = stored;
    e.currentTarget.blur();
  }
  async function confirmPrefilled() {
    if (!armed) { armed = true; armTimer = setTimeout(() => (armed = false), 5000); return; }
    clearTimeout(armTimer);
    armed = false;
    const batch = prefilled.map((t) => ({ id: t.id, target: prefill(t.payeeId) }));
    await app.confirmAll(batch);
    undoToast(`Confirmed ${batch.length} transactions`);
  }
</script>

<section class="review">
  <header>
    <h2>Review</h2>
    <span class="dim" data-testid="rv-count">{items.length} to categorise</span>
    <span class="spacer"></span>
    {#if prefilled.length}
      <button data-testid="confirm-prefilled" class:armed onclick={() => void confirmPrefilled()} onblur={() => (armed = false)}>
        {armed ? `Confirm ${prefilled.length} pre-filled rows?` : `Confirm ${prefilled.length} pre-filled`}
      </button>
    {/if}
  </header>
  {#if error}<p class="error" data-testid="rv-error">{error}</p>{/if}
  {#if flags.length}
    <h3>Shared sheet <span class="dim" data-testid="flag-count">{flags.length} to settle</span></h3>
    <ul class="flags">
      {#each flags as f (flagKey(f))}
        {#if f.kind === 'changedInSheet'}
          <li data-testid={`flag-changedInSheet-${f.rowId}`}>
            <b>Changed in the sheet</b>
            <span class="versions"><span>Sheet: {sheetLine(f.sheet)}</span><span>Magpie: {magpieLine(f.transactionId)}</span></span>
            <button data-testid={`flag-keep-${f.rowId}`} class="primary" onclick={() => void settle(() => app.keepMagpieVersion(f.rowId), "Kept Magpie's version")}>Keep Magpie's</button>
            {#if paidByThem(f.transactionId)}
              <button data-testid={`flag-use-sheet-${f.rowId}`} onclick={() => void settle(() => app.useSheetReceipt(f.rowId), "Used the sheet's numbers")}>Use the sheet's numbers</button>
            {:else}
              <button data-testid={`flag-use-sheet-${f.rowId}`} onclick={() => void settle(() => app.useSheetPercent(f.rowId), "Used the sheet's percent")}>Use the sheet's percent</button>
            {/if}
          </li>
        {:else if f.kind === 'vanished'}
          <li data-testid={`flag-vanished-${f.rowId}`}>
            <b>Missing from the sheet</b> <span>{magpieLine(f.transactionId)}</span>
            <button data-testid={`flag-write-back-${f.rowId}`} class="primary" onclick={() => void settle(() => app.writeBackVanished(f.rowId), 'Writing it back')}>Write it back</button>
            {#if paidByThem(f.transactionId)}
              <button data-testid={`flag-delete-${f.rowId}`} onclick={() => void settle(() => app.deleteTransaction(f.transactionId), 'Deleted')}>Delete it in Magpie</button>
            {:else}
              <button data-testid={`flag-unshare-${f.rowId}`} onclick={() => void settle(() => app.unshareTransaction(f.transactionId), 'Un-shared')}>Un-share</button>
            {/if}
          </li>
        {:else if f.kind === 'stillInSheet'}
          <li data-testid={`flag-stillInSheet-${f.rowId}`}>
            <b>Still in the sheet</b> <span>{sheetLine(f.sheet)}</span> <span class="dim">Remove it from the sheet by hand.</span>
          </li>
        {:else if f.kind === 'possibleDuplicate'}
          <li data-testid={`flag-possibleDuplicate-${f.rowId}`}>
            <b>Possible duplicate in the sheet</b> <span>{magpieLine(f.transactionId)}</span>
            <span class="dim">Magpie already wrote this purchase. Delete the extra row in the sheet.</span>
            <button data-testid={`flag-dismiss-${f.rowId}`} onclick={() => void settle(() => app.dismissClaim(f.claimId), 'Dismissed')}>Dismiss</button>
          </li>
        {:else if f.kind === 'partnerRowDeleted'}
          <li data-testid={`flag-partnerRowDeleted-${f.rowId}`}>
            <b>Removed from the sheet</b> <span>{plainLine(f.transactionId)}</span>
            <button data-testid={`flag-delete-${f.rowId}`} class="primary" onclick={() => void settle(() => app.resolvePartnerDeleted(f.rowId, true), 'Deleted')}>Delete here</button>
            <button data-testid={`flag-keep-partner-${f.rowId}`} onclick={() => void settle(() => app.resolvePartnerDeleted(f.rowId, false), 'Kept')}>Keep</button>
          </li>
        {:else if f.kind === 'noTab'}
          <li data-testid={`flag-notab-${f.year}`}>No {f.year} tab in the sheet yet. Add it, and Magpie will write the waiting rows.</li>
        {:else if f.kind === 'unreadable'}
          <li data-testid={`flag-unreadable-${f.year}-${f.row}`}>
            <b>Needs fixing in the sheet</b>
            <span>Row {f.row} of the {f.year} tab{f.where ? ` (${f.where})` : ''} {unreadableText(f)}.</span>
            <span class="dim">Magpie skips the row until it's fixed in the sheet.</span>
          </li>
        {/if}
      {/each}
    </ul>
  {/if}
  {#if openClaims.length}
    <h3>Shared claims <span class="dim" data-testid="claim-count">{openClaims.length} waiting for a bank row</span></h3>
    <table class="claims">
      <thead><tr><th>Date</th><th>Description</th><th class="money">You paid</th><th class="money">Their share</th><th>Bank row</th><th></th></tr></thead>
      <tbody>
        {#each openClaims as c (c.id)}
          {@const cands = candidatesFor(c)}
          <tr data-testid={`claim-${c.id}`}>
            <td class="date">{c.date}</td>
            <td>{c.description}{#if c.categoryHint} <span class="dim">· {c.categoryHint}</span>{/if}</td>
            <td class="money">{formatMoney(c.paid)}</td>
            <td class="money">{c.percent}%</td>
            <td>
              {#if cands.length}
                <select data-testid={`claim-pick-${c.id}`} value={claimPicks[c.id] ?? cands[0]!.id} onchange={(e) => (claimPicks[c.id] = e.currentTarget.value)}>
                  {#each cands as t (t.id)}<option value={t.id}>{t.date} · {accountName(t.accountId)} · {payeeName(t.payeeId) || t.memo}</option>{/each}
                </select>
              {:else}<span class="dim">no matching row yet</span>{/if}
            </td>
            <td>
              {#if cands.length && personAccountId}<button data-testid={`claim-apply-${c.id}`} class="primary" onclick={() => void applyClaim(c.id)}>Apply</button>{/if}
              <button data-testid={`claim-dismiss-${c.id}`} onclick={() => void dismissClaim(c.id)}>Dismiss</button>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
  {#if !items.length}
    <p class="dim" data-testid="rv-empty">Nothing to review. Every imported row has a category.</p>
  {:else}
    {#if tickedRows.length}
      <BulkBar txIds={tickedRows.map((t) => t.id)} retargetIds={tickedRows.filter((t) => t.lines.length === 1).map((t) => t.id)} confirm onDone={() => (ticks = {})} beforeDelete={() => (editing = null)} />
    {/if}
    <table>
      <thead><tr><th class="pick"><input type="checkbox" data-testid="rv-pick-all" aria-label="Tick every row" checked={allTicked}
        onchange={(e) => (ticks = e.currentTarget.checked ? Object.fromEntries(items.map((t) => [t.id, true])) : {})} /></th><th>Account</th><th>Date</th><th>Payee</th><th>Memo</th><th class="money">Amount</th><th>Category</th><th></th></tr></thead>
      <tbody>
        {#each items as t (t.id)}
          {@const same = sameAs(t.payeeId)}
          {@const target = targetFor(t.id, t.payeeId)}
          {@const two = target.type === 'transfer' && xferNeedsCategory(t.accountId, target)}
          {@const twin = twinOf(t)}
          <tr data-testid={`rv-${t.id}`} class="item" class:prefilled={!picks[t.id] && prefill(t.payeeId).type !== 'none'} onclick={(e) => rowClick(e, t.id)}>
            <td class="pick" onclick={(e) => { e.stopPropagation(); if (e.target === e.currentTarget) ticks[t.id] = !ticks[t.id]; }}><input type="checkbox" data-testid={`rv-pick-${t.id}`} aria-label="Tick this row" checked={!!ticks[t.id]}
              onchange={(e) => (ticks[t.id] = e.currentTarget.checked)} /></td>
            <td>{accountName(t.accountId)}</td>
            <td class="date">{t.date}</td>
            <!-- An input can't wrap, so each field shows its stored text in a wrapping span and lays a transparent
                 input over it; the input turns opaque only while focused. The payee keeps its input for the datalist. -->
            <td class="text"><span class="wrap"><span class="shown" aria-hidden="true">{payeeName(t.payeeId)}</span><input class="cell" data-testid={`rv-payee-${t.id}`} list="rv-payee-list" aria-label="Payee" title={payeeName(t.payeeId)} value={payeeName(t.payeeId)} onkeydown={(e) => fieldKey(e, payeeName(t.payeeId))} onchange={(e) => void edit(t.id, { payeeName: e.currentTarget.value })} /></span>
              {#if same}<button class="same" data-testid={`rv-same-${t.id}`} title={`Treat as ${same.payee.name} from now on`} onclick={() => void acceptSameAs(t.id, t.payeeId!, same.payee.id)}>Same as {same.payee.name}?</button>{/if}
            </td>
            <td class="text"><span class="wrap"><span class="shown" aria-hidden="true">{t.memo}</span><input class="cell" data-testid={`rv-memo-${t.id}`} aria-label="Memo" title={t.memo} value={t.memo} onkeydown={(e) => fieldKey(e, t.memo, true)} onchange={(e) => void edit(t.id, { memo: e.currentTarget.value })} /></span></td>
            <td class={`money ${t.amount < 0 ? 'neg' : 'pos'}`}>{formatMoney(t.amount)}</td>
            <td onkeydown={(e) => { if (e.key === 'Enter') void confirm(t.id, t.payeeId); }}>
              <!-- Two pickers side by side read as one choice unless each says what it picks. One layout either
                   way, so the first picker is not rebuilt (and does not lose focus) when the second appears. -->
              <div class="xfer">
                <label>{#if two}<span>Transfer to:</span>{/if}
                  <CategoryPicker testid={`rv-target-${t.id}`} value={target} accountId={t.accountId} onChange={(v) => (picks[t.id] = v)} /></label>
                {#if two && target.type === 'transfer'}
                  <label><span>Category:</span>
                    <CategoryPicker testid={`rv-xfer-category-${t.id}`} mode="categories" accountId={t.accountId}
                      value={target.categoryId ? { type: 'category', categoryId: target.categoryId } : { type: 'none' }}
                      onChange={(c) => (picks[t.id] = { ...target, categoryId: c.type === 'category' ? c.categoryId : undefined })} /></label>
                {/if}
              </div>
            </td>
            <td class="actions">
              <button data-testid={`rv-confirm-${t.id}`} class="primary" onclick={() => void confirm(t.id, t.payeeId)}>Confirm</button>
              <button data-testid={`rv-edit-${t.id}`} title="Open the full editor: share, split, date" onclick={() => (editing = editing === t.id ? null : t.id)}>Edit…</button>
              {#if twin}
                <button class="twin" data-testid={`rv-twin-${t.id}`} title={`The same move is in ${accountsById.get(twin.accountId)?.name} on ${twin.date} (${formatMoney(twin.amount)}): make the two one transfer`}
                  onclick={() => void joinTwin(t, twin)}>Transfer with {accountsById.get(twin.accountId)?.name}</button>
              {/if}
            </td>
          </tr>
          {#if similarFor === t.id && t.payeeId && app.similarPayeesOf(t.payeeId).length}
            <tr class="similarrow" data-testid="rv-similar"><td colspan="8"><SimilarPayees payeeId={t.payeeId} onDismiss={() => (similarFor = null)} /></td></tr>
          {/if}
          {#if editing === t.id}
            <tr class="editrow"><td colspan="8">
              <TransactionEditor draft={editorDraft(t)} txId={t.id} payeeName={payeeName(t.payeeId)}
                shared={t.shared ? { accountId: t.shared.accountId, percent: t.shared.percent } : null}
                onSave={(d, p, sh) => saveEdit(t.id, d, p, sh)} onCancel={() => (editing = null)} onDelete={() => void deleteEdit(t.id)}
                onOutside={(el) => { if (!el.closest(`[data-testid="rv-${t.id}"]`)) editing = null; }} />
            </td></tr>
          {/if}
        {/each}
      </tbody>
    </table>
    <datalist id="rv-payee-list">{#each app.state.payees as p (p.id)}<option value={p.name}></option>{/each}</datalist>
  {/if}
</section>

<style>
  .pick { width: 24px; }
  .xfer { display: flex; gap: 8px; flex-wrap: wrap; }
  .xfer label { display: grid; gap: 2px; color: var(--dim); font-size: 0.8rem; }
  .review { max-width: 1600px; margin: 0 auto; padding: 16px 24px; }
  header { display: flex; align-items: baseline; gap: 12px; margin-bottom: 12px; }
  h2 { margin: 0; }
  .dim { color: var(--dim); }
  .spacer { flex: 1; }
  .error { color: var(--red); }
  button.armed { border-color: var(--red); color: var(--red); }
  .primary { border-color: var(--blue); color: var(--blue); }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; color: var(--dim); font-weight: 500; padding: 6px 8px; border-bottom: 1px solid var(--line); }
  th.money { text-align: right; }
  td { padding: 6px 8px; border-bottom: 1px solid var(--line); }
  td.actions { white-space: nowrap; }
  tr.item { cursor: pointer; }
  tr.item:hover td { background: var(--bg1); }
  td.actions button + button { margin-left: 6px; }
  /* Its own line under Confirm and Edit, so a long account name widens the column only to its own width. */
  td.actions button.twin { display: block; margin: 4px 0 0; }
  tr.editrow td { padding: 8px; }
  td.money { text-align: right; }
  td.date { font-family: var(--font-mono); font-size: 0.9rem; white-space: nowrap; }
  tr.prefilled td { background: rgba(79, 209, 197, 0.05); }
  .same { margin-left: 8px; border: 1px dashed var(--line); color: var(--dim); font-size: 0.85rem; padding: 0 8px; }
  .same:hover { color: var(--blue); border-color: var(--blue); }
  h3 { color: var(--blue); margin: 4px 0 8px; display: flex; gap: 10px; align-items: baseline; font-size: 1rem; }
  .claims { margin-bottom: 20px; }
  .flags { list-style: none; padding: 0; margin: 0 0 20px; display: grid; gap: 8px; }
  .flags li { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: baseline; padding: 8px; border: 1px solid var(--line); border-radius: 6px; }
  .flags .versions { display: grid; gap: 2px; font-family: var(--font-mono); font-size: 0.9rem; }
  td.text { min-width: 9em; }
  .wrap { position: relative; display: block; }
  /* Same box as the input (1px border, 2px 4px padding), so the text doesn't move when the input takes over. */
  .shown { display: block; min-height: 1.4em; padding: 3px 5px; white-space: pre-wrap; overflow-wrap: anywhere; }
  input.cell { position: absolute; inset: 0; width: 100%; height: 100%; font: inherit; color: transparent; caret-color: var(--text);
    background: transparent; border: 1px solid transparent; border-radius: 4px; padding: 2px 4px; }
  input.cell:hover { border-color: var(--line); }
  input.cell:focus { color: var(--text); background: var(--bg2); border-color: var(--line); }
  .wrap:focus-within .shown { visibility: hidden; }
  select { font: inherit; color: var(--text); background: var(--bg2); border: 1px solid var(--line); border-radius: 4px; max-width: 320px; }
</style>
