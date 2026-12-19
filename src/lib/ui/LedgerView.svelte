<!-- One account's ledger: transfers on both sides, running balance, inline editing, a render budget (spec §6). -->
<script lang="ts">
  import { sums } from './sums';
  import { app } from '../state/app.svelte';
  import { undoStack } from '../state/undo.svelte';
  import { toast, undoToast } from './toast.svelte';
  import { tick, untrack } from 'svelte';
  import { accountBalances, kindLabel, ledgerRows, limitToShow, type LedgerKind, type LedgerRow } from '../domain/ledger';
  import { formatMoney } from '../domain/money';
  import { todayKey } from '../domain/month';
  import { draftFromTransaction, emptyDraft, type TxDraft } from '../domain/transactions';
  import { RTA } from '../domain/types';
  import { navigate } from './router.svelte';
  import TransactionEditor from './TransactionEditor.svelte';
  import CategoryPicker from './CategoryPicker.svelte';
  import EarmarksPanel from './EarmarksPanel.svelte';
  import { formatCents, parseCents } from '../domain/money';
  import type { LineTarget } from '../domain/transactions';
  import { coinLabel, formatUnits, KNOWN_COINS, parseUnits } from '../domain/crypto';

  // Balance adjustments for tracking accounts without statements (spec §4.8).
  let settingBalance = $state(false);
  let sbAmount = $state('');
  let sbPayee = $state('');
  let sbTarget = $state<LineTarget>({ type: 'none' });
  let sbError = $state('');
  function startSetBalance() {
    const adj = app.adjustmentMemory(id);
    sbAmount = formatCents(balance?.working ?? 0);
    sbPayee = adj.payeeName;
    sbTarget = adj.categoryId ? { type: 'category', categoryId: adj.categoryId } : { type: 'none' };
    sbError = '';
    settingBalance = true;
  }
  async function saveBalance() {
    const cents = parseCents(sbAmount);
    if (cents === null) { sbError = 'Enter the balance the account should show.'; return; }
    const categoryId = sbTarget.type === 'category' ? sbTarget.categoryId : undefined;
    const tx = await app.setBalance(id, cents, sbPayee.trim() || 'Balance adjustment', categoryId);
    settingBalance = false;
    if (tx) undoToast(`Balance set to ${formatMoney(cents)}`);
  }

  // The coin a tracking account holds; price updates bring its balance to units × price.
  let editingCrypto = $state(false);
  let cCoin = $state('');
  let cUnits = $state('');
  let cPayee = $state('');
  let cTarget = $state<LineTarget>({ type: 'none' });
  let cError = $state('');
  function startCrypto() {
    cCoin = account?.crypto?.coinId ?? '';
    cUnits = account?.crypto ? formatUnits(account.crypto.units) : '';
    // Booking for price rows: this holding's, else another holding's, else Set balance's last choice.
    const like = account?.crypto ?? app.state.accounts.find((a) => a.crypto)?.crypto ?? app.state.settings.adjustment;
    cPayee = like?.payeeName ?? 'Balance adjustment';
    cTarget = like?.categoryId ? { type: 'category', categoryId: like.categoryId } : { type: 'none' };
    cError = '';
    editingCrypto = true;
  }
  async function saveCrypto() {
    const coinId = cCoin.trim().toLowerCase();
    if (!/^[a-z0-9-]+$/.test(coinId)) { cError = 'Enter a CoinGecko coin id, such as bitcoin.'; return; }
    const units = parseUnits(cUnits);
    if (units === null) { cError = 'Enter the amount held, such as 0.05.'; return; }
    const categoryId = cTarget.type === 'category' ? cTarget.categoryId : undefined;
    await app.setCrypto(id, { coinId, units, payeeName: cPayee.trim() || 'Balance adjustment', ...(categoryId ? { categoryId } : {}) });
    editingCrypto = false;
    undoToast(`Holding set to ${formatUnits(units)} ${coinLabel(coinId)}`);
  }
  async function removeCrypto() {
    await app.setCrypto(id, undefined);
    editingCrypto = false;
    undoToast('Stopped pricing this account');
  }

  /** `focus` is a row to land on (a transaction id, or a far row's `${txId}:${line}` id), typically from search. */
  let { id, focus }: { id: string; focus?: string } = $props();
  const PAGE = 100;

  const account = $derived(app.state.accounts.find((a) => a.id === id));
  const rows = $derived(ledgerRows(id, app.transactionsSnap));
  const balance = $derived(accountBalances(app.accountsSnap, app.transactionsSnap).get(id));
  let limit = $state(PAGE);
  /** A ledger row id being edited, or 'new' for the add form. */
  let editing = $state<string | null>(null);
  /** The row `focus` resolved to; highlighted while the URL names it. */
  let highlighted = $state<string | null>(null);

  // Landing on a row: widen the page window to include it and scroll it to centre once per
  // focus. Rows are read untracked so later edits do not scroll the page again.
  $effect(() => {
    const target = focus;
    untrack(() => {
      const idx = target ? rows.findIndex((r) => r.id === target || r.txId === target) : -1;
      highlighted = idx < 0 ? null : rows[idx]!.id;
      if (idx < 0) return;
      limit = limitToShow(idx, limit, PAGE);
      void tick().then(() => document.querySelector(`[data-testid="row-${CSS.escape(rows[idx]!.id)}"]`)?.scrollIntoView({ block: 'center' }));
    });
  });

  const accountName = (aid: string) => app.state.accounts.find((a) => a.id === aid)?.name ?? '?';
  const categoryName = (cid: string) => (cid === RTA ? 'Ready to Assign' : app.state.categories.find((c) => c.id === cid)?.name ?? '?');
  const payeeName = (pid?: string) => (pid ? app.state.payees.find((p) => p.id === pid)?.name ?? '' : '');
  const label = (k: LedgerKind) => kindLabel(k, accountName, categoryName);
  const tone = (c: number) => (c < 0 ? 'neg' : c > 0 ? 'pos' : '');

  function draftFor(row: LedgerRow): { draft: TxDraft; payee: string; note: string; shared: { accountId: string; percent: number } | null } {
    const tx = app.state.transactions.find((t) => t.id === row.txId)!;
    return {
      draft: draftFromTransaction($state.snapshot(tx)), payee: payeeName(tx.payeeId), shared: tx.shared ? { ...tx.shared } : null,
      note: row.far ? `Entered in ${accountName(tx.accountId)}; amounts below are from that side.` : '',
    };
  }
  const sharedOf = (txId: string) => app.state.transactions.find((t) => t.id === txId)?.shared;
  async function save(row: LedgerRow | null, draft: TxDraft, payee: string, shared: { accountId: string; percent: number } | null | undefined) {
    if (row) await app.updateTransaction(row.txId, draft, payee, shared);
    else await app.addTransaction(draft, payee, shared);
    editing = null;
    undoToast(row ? 'Saved transaction' : 'Added transaction');
  }
  async function remove(row: LedgerRow) {
    editing = null;
    await app.deleteTransaction(row.txId);
    undoToast('Deleted transaction');
  }
  // Ticked rows, by ledger row id, for the actions that change several rows in one undo entry.
  let selected = $state<Record<string, boolean>>({});
  let bulkTarget = $state<LineTarget>({ type: 'none' });
  let deleteArmed = $state(false);
  let bulkError = $state('');
  let bulkPayee = $state('');
  const shown = $derived(rows.slice(0, limit));
  const picked = $derived(rows.filter((r) => selected[r.id]));
  /** Each transaction once: a ledger row and the transaction it belongs to are not always one to one. */
  const pickedTx = $derived([...new Set(picked.map((r) => r.txId))]);
  // A split keeps its own lines, and the far side of a transfer is the other account's row to categorise.
  const retargetable = $derived(picked.filter((r) => !r.far && app.state.transactions.find((t) => t.id === r.txId)?.lines.length === 1));
  const allShown = $derived(shown.length > 0 && shown.every((r) => selected[r.id]));
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  function clearSelection() { selected = {}; bulkTarget = { type: 'none' }; bulkPayee = ''; deleteArmed = false; bulkError = ''; }
  // Each ticked row's old payee is merged into the typed one, as Review's payee edit does, so the
  // bar says how many other rows go with them before anything runs.
  const payeePreview = $derived(app.payeeAllPreview(pickedTx, bulkPayee));
  const bulkSetPayee = () => bulk(async () => {
    const { changed, moved } = await app.setPayeeAll(pickedTx, bulkPayee);
    return `Set the payee of ${plural(changed, 'row', 'rows')}${moved ? `, and moved ${moved} ${moved === 1 ? 'other' : 'others'}` : ''}`;
  });
  function selectAll(on: boolean) { selected = on ? Object.fromEntries(shown.map((r) => [r.id, true])) : {}; deleteArmed = false; }
  async function bulk(run: () => Promise<string>) {
    bulkError = '';
    try {
      const message = await run();
      clearSelection();
      undoToast(message);
    } catch (e) { bulkError = (e as Error).message; }
  }
  const bulkRetarget = () => bulk(async () => {
    const { changed } = await app.retargetAll(retargetable.map((r) => r.txId), bulkTarget);
    return `Changed ${plural(changed, 'row', 'rows')}`;
  });
  const bulkCleared = (cleared: 'cleared' | 'uncleared') => bulk(async () => {
    await app.setClearedAll(pickedTx, id, cleared);
    return `Marked ${plural(pickedTx.length, 'row', 'rows')} ${cleared}`;
  });
  function bulkDelete() {
    if (!deleteArmed) { deleteArmed = true; return; }
    editing = null;
    void bulk(async () => {
      await app.deleteTransactions(pickedTx);
      return `Deleted ${plural(pickedTx.length, 'row', 'rows')}`;
    });
  }

  async function toggleCleared(row: LedgerRow) {
    await app.setCleared(row.txId, id, row.cleared === 'cleared' ? 'uncleared' : 'cleared');
  }
</script>

{#if !account}
  <section class="ledger"><p>No such account. <button onclick={() => navigate({ name: 'accounts' })}>Accounts</button></p></section>
{:else}
  <section class="ledger">
    <header>
      <button onclick={() => navigate({ name: 'accounts' })}>‹</button>
      <h2>{account.name}</h2>
      <span class="dim">{account.kind}{account.onBudget ? '' : ' · tracking'}</span>
      <span class="spacer"></span>
      <span class="dim">Working</span> <span class={`money big ${tone(balance?.working ?? 0)}`} data-testid="ledger-working">{formatMoney(balance?.working ?? 0)}</span>
      <span class="dim">Cleared</span> <span class={`money ${tone(balance?.cleared ?? 0)}`} data-testid="ledger-cleared">{formatMoney(balance?.cleared ?? 0)}</span>
      {#if !account.onBudget}
        <button data-testid="set-balance" onclick={startSetBalance}>Set balance</button>
      {/if}
      <!-- A holding stays reachable after the account moves on-budget or becomes a loan, so it can be cleared. -->
      {#if account.crypto || (!account.onBudget && account.kind !== 'loan')}
        <button data-testid="crypto-edit" onclick={startCrypto}>
          {#if account.crypto}<span data-testid="crypto-summary">{formatUnits(account.crypto.units)} {coinLabel(account.crypto.coinId)}</span>{:else}Hold a coin{/if}
        </button>
      {/if}
      <button data-testid="import-here" onclick={() => navigate({ name: 'import', accountId: id })}>Import</button>
      <button data-testid="add-tx" class="primary" onclick={() => (editing = 'new')}>Add transaction</button>
    </header>
    {#if !account.onBudget && account.kind !== 'loan'}
      <EarmarksPanel accountId={id} />
    {/if}
    {#if settingBalance}
      <div class="setbal" data-testid="set-balance-form">
        <label>Balance today <input data-testid="sb-amount" use:sums class="money" bind:value={sbAmount} onkeydown={(e) => { if (e.key === 'Enter') void saveBalance(); if (e.key === 'Escape') settingBalance = false; }} /></label>
        <label>Payee <input data-testid="sb-payee" list="payee-list-sb" bind:value={sbPayee} /></label>
        <datalist id="payee-list-sb">{#each app.state.payees as p (p.id)}<option value={p.name}></option>{/each}</datalist>
        <label>Category (reporting only) <CategoryPicker testid="sb-category" mode="categories" value={sbTarget} accountId={id} onChange={(t) => (sbTarget = t)} /></label>
        <button data-testid="sb-save" class="primary" onclick={() => void saveBalance()}>Write adjustment</button>
        <button data-testid="sb-cancel" onclick={() => (settingBalance = false)}>Cancel</button>
        {#if sbError}<span class="error">{sbError}</span>{/if}
      </div>
    {/if}
    {#if editingCrypto}
      <div class="setbal" data-testid="crypto-form">
        <label>Coin (CoinGecko id) <input data-testid="crypto-coin" list="coin-list" bind:value={cCoin} /></label>
        <datalist id="coin-list">{#each KNOWN_COINS as c (c.id)}<option value={c.id}>{c.name} ({c.symbol})</option>{/each}</datalist>
        <!-- A coin page's address can differ from its id (bitcoin-sv vs bitcoin-cash-sv), so the hint names the field to copy. -->
        <span class="dim small"><a data-testid="crypto-find-id" href="https://www.coingecko.com/" target="_blank" rel="noopener noreferrer">Find a coin's id</a>: search the coin on CoinGecko and copy its API ID, not the page address.</span>
        <label>Amount held <input data-testid="crypto-units" use:sums={'number'} class="money" bind:value={cUnits} onkeydown={(e) => { if (e.key === 'Enter') void saveCrypto(); if (e.key === 'Escape') editingCrypto = false; }} /></label>
        <label>Price rows: payee <input data-testid="crypto-payee" list="payee-list-crypto" bind:value={cPayee} /></label>
        <datalist id="payee-list-crypto">{#each app.state.payees as p (p.id)}<option value={p.name}></option>{/each}</datalist>
        <label>Category (reporting only) <CategoryPicker testid="crypto-category" mode="categories" value={cTarget} accountId={id} onChange={(t) => (cTarget = t)} /></label>
        <button data-testid="crypto-save" class="primary" onclick={() => void saveCrypto()}>Save</button>
        {#if account.crypto}<button data-testid="crypto-remove" onclick={() => void removeCrypto()}>Stop pricing</button>{/if}
        <button data-testid="crypto-cancel" onclick={() => (editingCrypto = false)}>Cancel</button>
        {#if account.onBudget || account.kind === 'loan'}
          <span class="error" data-testid="crypto-unpriced">Price updates skip on-budget and loan accounts. Make this a tracking account, or stop pricing it.</span>
        {:else}
          <span class="dim">Past rows keep their amounts. The next price update (Accounts) uses this.</span>
        {/if}
        {#if cError}<span class="error" data-testid="crypto-error">{cError}</span>{/if}
      </div>
    {/if}
    {#if editing === 'new'}
      <TransactionEditor draft={emptyDraft(id, todayKey())} onSave={(d, p, s) => save(null, d, p, s)} onCancel={() => (editing = null)} onOutside={() => (editing = null)} />
    {/if}
    {#if picked.length}
      <div class="bulk" data-testid="bulk-bar">
        <span data-testid="bulk-count">{picked.length} selected</span>
        <CategoryPicker testid="bulk-target" mode="categories" accountId={id} value={bulkTarget} onChange={(t) => (bulkTarget = t)} />
        <button data-testid="bulk-apply" disabled={bulkTarget.type === 'none' || !retargetable.length} onclick={() => void bulkRetarget()}>
          Change category of {plural(retargetable.length, 'row', 'rows')}
        </button>
        <input data-testid="bulk-payee" list="payee-list-bulk" placeholder="Payee" aria-label="Payee" bind:value={bulkPayee} />
        <datalist id="payee-list-bulk">{#each app.state.payees as p (p.id)}<option value={p.name}></option>{/each}</datalist>
        <button data-testid="bulk-payee-apply" disabled={!payeePreview.changed} onclick={() => void bulkSetPayee()}>
          Set payee of {plural(payeePreview.changed || pickedTx.length, 'row', 'rows')}
        </button>
        {#if payeePreview.alsoMoves}
          <span class="dim" data-testid="bulk-payee-note">Also moves {plural(payeePreview.alsoMoves, 'other row', 'other rows')} from {payeePreview.oldPayees === 1 ? 'this payee' : 'these payees'}</span>
        {/if}
        <button data-testid="bulk-cleared" onclick={() => void bulkCleared('cleared')}>Mark cleared</button>
        <button data-testid="bulk-uncleared" onclick={() => void bulkCleared('uncleared')}>Mark uncleared</button>
        <button data-testid="bulk-delete" class="danger" class:armed={deleteArmed} onclick={bulkDelete} onblur={() => (deleteArmed = false)}>
          {deleteArmed ? `Delete ${plural(pickedTx.length, 'row', 'rows')}? Click again` : 'Delete'}
        </button>
        <button data-testid="bulk-clear" onclick={clearSelection}>Clear selection</button>
        {#if picked.length > retargetable.length}
          {@const n = picked.length - retargetable.length}
          <span class="dim" data-testid="bulk-left-alone">{plural(n, 'selected row is a split or the other side of a transfer and keeps its category.', 'selected rows are splits or the other side of transfers and keep their categories.')}</span>
        {/if}
        {#if picked.some((r) => r.far)}<span class="dim">Deleting the other side of a transfer deletes the whole transfer.</span>{/if}
        {#if bulkError}<span class="error" data-testid="bulk-error">{bulkError}</span>{/if}
      </div>
    {/if}
    <table>
      <thead><tr><th class="pick"><input type="checkbox" data-testid="sel-all" aria-label="Select every row shown" checked={allShown} onchange={(e) => selectAll(e.currentTarget.checked)} /></th><th>Date</th><th>Payee</th><th>Category</th><th>Memo</th><th class="money">Outflow</th><th class="money">Inflow</th><th class="money">Balance</th><th>C</th></tr></thead>
      <tbody>
        {#each rows.slice(0, limit) as row (row.id)}
          <tr data-testid={`row-${row.id}`} class:far={row.far} class:isnew={row.status === 'new'} class:focus={row.id === highlighted} onclick={() => (editing = editing === row.id ? null : row.id)}>
            <td class="pick" onclick={(e) => e.stopPropagation()}><input type="checkbox" data-testid={`sel-${row.id}`} aria-label="Select this row"
              checked={!!selected[row.id]} onchange={(e) => { selected[row.id] = e.currentTarget.checked; deleteArmed = false; }} /></td>
            <td class="date">{row.date}</td>
            <td>{payeeName(row.payeeId)}</td>
            <td>{label(row.kind)}{#if !row.far && sharedOf(row.txId)} <span class="shared" data-testid={`shared-${row.id}`}>· shared {sharedOf(row.txId)!.percent}%</span>{/if}{#if row.status === 'new'} <span class="badge" data-testid={`new-${row.id}`}>new</span>{/if}</td>
            <td class="dim memo">{row.memo}</td>
            <td class="money neg">{row.amount < 0 ? formatMoney(-row.amount) : ''}</td>
            <td class="money pos">{row.amount > 0 ? formatMoney(row.amount) : ''}</td>
            <td class={`money ${tone(row.running)}`} data-testid={`running-${row.id}`}>{formatMoney(row.running)}</td>
            <td><button class="clr" class:on={row.cleared === 'cleared'} data-testid={`clr-${row.id}`} title="Cleared"
              onclick={(e) => { e.stopPropagation(); void toggleCleared(row); }}>{row.cleared === 'cleared' ? '●' : '○'}</button></td>
          </tr>
          {#if editing === row.id}
            {@const e = draftFor(row)}
            <tr class="editrow"><td colspan="9">
              <TransactionEditor draft={e.draft} txId={row.txId} payeeName={e.payee} note={e.note} shared={e.shared}
                onSave={(d, p, s) => save(row, d, p, s)} onCancel={() => (editing = null)} onDelete={() => void remove(row)}
                onOutside={(target) => { if (!target.closest(`[data-testid="row-${row.id}"]`)) editing = null; }} />
            </td></tr>
          {/if}
        {/each}
      </tbody>
    </table>
    {#if rows.length > limit}
      <p><button data-testid="show-more" onclick={() => (limit += PAGE)}>Show {Math.min(PAGE, rows.length - limit)} more of {rows.length - limit}</button></p>
    {/if}
  </section>
{/if}

<style>
  .ledger { max-width: 1200px; margin: 0 auto; padding: 16px 24px; }
  header { display: flex; align-items: baseline; gap: 12px; margin-bottom: 12px; flex-wrap: wrap; }
  h2 { margin: 0; }
  .dim { color: var(--dim); }
  .spacer { flex: 1; }
  .big { font-size: 1.3rem; }
  .primary { border-color: var(--blue); color: var(--blue); }
  .setbal { display: flex; gap: 12px; align-items: end; flex-wrap: wrap; background: var(--bg1); border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; margin-bottom: 12px; }
  .setbal label { display: grid; gap: 3px; color: var(--dim); font-size: 0.9rem; }
  .setbal input.money { text-align: right; font-family: var(--font-mono); width: 130px; }
  .error { color: var(--red); }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; color: var(--dim); font-weight: 500; padding: 6px 8px; border-bottom: 1px solid var(--line); white-space: nowrap; }
  th.money { text-align: right; }
  td { padding: 5px 8px; border-bottom: 1px solid var(--line); }
  td.money { text-align: right; }
  td.date { font-family: var(--font-mono); font-size: 0.9rem; white-space: nowrap; }
  td.memo { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  tbody tr:not(.editrow) { cursor: pointer; }
  tbody tr:not(.editrow):hover td { background: var(--bg1); }
  tr.far td:first-child { border-left: 2px solid var(--blue-deep); }
  tr.isnew td { background: rgba(240, 180, 90, 0.06); }
  tr.focus td { background: rgba(57, 135, 229, 0.16); animation: land 1.6s ease-out; }
  @keyframes land { from { background: rgba(57, 135, 229, 0.55); } to { background: rgba(57, 135, 229, 0.16); } }
  @media (prefers-reduced-motion: reduce) { tr.focus td { animation: none; } }
  .badge { background: var(--amber); color: var(--bg0); border-radius: 999px; padding: 0 6px; font-size: 0.75rem; font-weight: 600; }
  .shared { color: var(--teal); font-size: 0.85rem; }
  .clr { border: none; padding: 0 4px; color: var(--dim); }
  .clr.on { color: var(--teal); }
  tr.editrow td { padding: 8px; }
  th.pick, td.pick { width: 1%; padding-right: 0; }
  .bulk { position: sticky; top: 0; z-index: 2; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 8px 10px; margin-bottom: 8px;
    background: var(--bg1); border: 1px solid var(--blue-deep); border-radius: 8px; }
  .bulk .danger { color: var(--red); border-color: var(--red); }
  .bulk .armed { background: var(--red); color: var(--bg0); }
</style>
