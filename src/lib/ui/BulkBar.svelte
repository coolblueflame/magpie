<!--
  Actions on ticked rows, each one undo step: one category (or confirm, in Review), one payee,
  cleared or uncleared, delete. Shared by the ledger, Review and Search.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import { app } from '../state/app.svelte';
  import { needsCategory } from '../domain/ledger';
  import type { LineTarget } from '../domain/transactions';
  import CategoryPicker from './CategoryPicker.svelte';
  import { undoToast } from './toast.svelte';

  let { txIds, count = txIds.length, retargetIds, accountId, transfers = false, confirm = false, twice = false, onDone, beforeDelete, notes }: {
    /** The ticked transactions, each once. */
    txIds: string[];
    /** Ticked rows, when a view shows a transaction on more than one row (the ledger). */
    count?: number;
    /** The ticked rows a category can be given to: single lines, never a transfer's far side. */
    retargetIds: string[];
    /** The account the rows are seen from (the ledger's): its side is the one marked cleared. Unset: each row's own. */
    accountId?: string;
    /** The picker offers transfers too, with a budget category when one needs it. */
    transfers?: boolean;
    /** Review: the category confirms the rows, and the button says so. */
    confirm?: boolean;
    /** The category button asks for a second click (rows across accounts change). */
    twice?: boolean;
    /** Clears the ticks; called after any action and by Clear selection. */
    onDone: () => void;
    beforeDelete?: () => void;
    notes?: Snippet;
  } = $props();

  let target = $state<LineTarget>({ type: 'none' });
  let xferCategory = $state<LineTarget>({ type: 'none' });
  let payee = $state('');
  let applyArmed = $state(false);
  let deleteArmed = $state(false);
  let armTimer: ReturnType<typeof setTimeout> | undefined;
  let error = $state('');
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  // A second click confirms the rows it was armed for: any change of ticks asks again. Blur alone
  // misses this where a click does not move focus (Safari).
  const tickKey = $derived(`${txIds.join(',')}|${retargetIds.join(',')}`);
  $effect(() => {
    void tickKey;
    applyArmed = false;
    deleteArmed = false;
  });

  const accountsById = $derived(new Map(app.state.accounts.map((a) => [a.id, a])));
  // A transfer cannot point at its own account; retargetAll skips those rows too.
  const eligible = $derived(retargetIds.filter((id) => !(target.type === 'transfer' && app.state.transactions.find((t) => t.id === id)?.accountId === target.accountId)));
  /** A transfer between a budget and an off-budget account also needs a budget category (spec §4.3). */
  const needsXferCategory = $derived(target.type === 'transfer' && eligible.some((id) => {
    const own = accountsById.get(app.state.transactions.find((t) => t.id === id)?.accountId ?? '');
    return !!own && needsCategory({ transferAccountId: target.type === 'transfer' ? target.accountId : '', amount: 0, memo: '' }, own, accountsById.get(target.type === 'transfer' ? target.accountId : ''));
  }));
  const canApply = $derived(eligible.length > 0 && target.type !== 'none' && (!needsXferCategory || xferCategory.type === 'category'));
  const leftAlone = $derived(count - eligible.length);
  // Each ticked row's old payee is merged into the typed one, as Review's payee edit does, so the
  // bar says how many other rows go with them before anything runs.
  const payeePreview = $derived(app.payeeAllPreview(txIds, payee));

  async function run(action: () => Promise<string>) {
    error = '';
    try {
      const message = await action();
      onDone();
      undoToast(message);
    } catch (e) { error = (e as Error).message; }
  }
  function apply() {
    if (twice && !applyArmed) { applyArmed = true; clearTimeout(armTimer); armTimer = setTimeout(() => (applyArmed = false), 5000); return; }
    clearTimeout(armTimer);
    applyArmed = false;
    const final: LineTarget = target.type === 'transfer' && xferCategory.type === 'category'
      ? { type: 'transfer', accountId: target.accountId, categoryId: xferCategory.categoryId } : target;
    void run(async () => {
      const { changed } = await app.retargetAll(eligible, final);
      return confirm ? `Confirmed ${plural(changed, 'row', 'rows')}` : `Changed ${plural(changed, 'row', 'rows')}`;
    });
  }
  const setPayee = () => run(async () => {
    const { changed, moved } = await app.setPayeeAll(txIds, payee);
    return `Set the payee of ${plural(changed, 'row', 'rows')}${moved ? `, and moved ${moved} ${moved === 1 ? 'other' : 'others'}` : ''}`;
  });
  const setCleared = (cleared: 'cleared' | 'uncleared') => run(async () => {
    await app.setClearedAll(txIds, accountId, cleared);
    return `Marked ${plural(txIds.length, 'row', 'rows')} ${cleared}`;
  });
  function remove() {
    if (!deleteArmed) { deleteArmed = true; return; }
    beforeDelete?.();
    void run(async () => {
      await app.deleteTransactions(txIds);
      return `Deleted ${plural(txIds.length, 'row', 'rows')}`;
    });
  }
  const applyLabel = $derived(confirm ? `Confirm ${plural(eligible.length, 'row', 'rows')}` : `Change category of ${plural(eligible.length, 'row', 'rows')}`);
</script>

<div class="bulk" data-testid="bulk-bar">
  <span data-testid="bulk-count">{count} selected</span>
  <CategoryPicker testid="bulk-target" mode={transfers ? undefined : 'categories'} accountId={accountId ?? ''} value={target} onChange={(t) => { target = t; applyArmed = false; }} />
  {#if needsXferCategory}
    <span>budget category</span>
    <CategoryPicker testid="bulk-xfer-category" mode="categories" accountId="" value={xferCategory} onChange={(t) => { xferCategory = t; applyArmed = false; }} />
  {/if}
  <button data-testid="bulk-apply" class:primary={confirm || twice} class:armed={applyArmed} disabled={!canApply} onclick={apply} onblur={() => (applyArmed = false)}>
    {applyArmed ? `${applyLabel}? Click again` : applyLabel}
  </button>
  <input data-testid="bulk-payee" list="payee-list-bulk" placeholder="Payee" aria-label="Payee" bind:value={payee} />
  <datalist id="payee-list-bulk">{#each app.state.payees as p (p.id)}<option value={p.name}></option>{/each}</datalist>
  <button data-testid="bulk-payee-apply" disabled={!payeePreview.changed} onclick={() => void setPayee()}>
    Set payee of {plural(payeePreview.changed || txIds.length, 'row', 'rows')}
  </button>
  {#if payeePreview.alsoMoves}
    <span class="dim" data-testid="bulk-payee-note">Also moves {plural(payeePreview.alsoMoves, 'other row', 'other rows')} from {payeePreview.oldPayees === 1 ? 'this payee' : 'these payees'}</span>
  {/if}
  <button data-testid="bulk-cleared" onclick={() => void setCleared('cleared')}>Mark cleared</button>
  <button data-testid="bulk-uncleared" onclick={() => void setCleared('uncleared')}>Mark uncleared</button>
  <button data-testid="bulk-delete" class="danger" class:armed={deleteArmed} onclick={remove} onblur={() => (deleteArmed = false)}>
    {deleteArmed ? `Delete ${plural(txIds.length, 'row', 'rows')}? Click again` : 'Delete'}
  </button>
  <button data-testid="bulk-clear" onclick={onDone}>Clear selection</button>
  {#if leftAlone > 0}
    <span class="dim" data-testid="bulk-left-alone">{confirm ? plural(leftAlone, 'selected row stays unconfirmed', 'selected rows stay unconfirmed') : plural(leftAlone, 'selected row keeps its category', 'selected rows keep their categories')}: {leftAlone === 1 ? 'a split, the other side of a transfer, or a row of the account it would transfer to' : 'splits, the other sides of transfers, or rows of the account they would transfer to'}.</span>
  {/if}
  {@render notes?.()}
  {#if error}<span class="error" data-testid="bulk-error">{error}</span>{/if}
</div>

<style>
  .bulk { position: sticky; top: 0; z-index: 2; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 8px 10px; margin-bottom: 8px;
    background: var(--bg1); border: 1px solid var(--blue-deep); border-radius: 8px; }
  .dim { color: var(--dim); }
  .error { color: var(--red); }
  .primary { border-color: var(--blue); color: var(--blue); }
  .primary.armed { background: var(--blue); color: var(--bg0); }
  .danger { color: var(--red); border-color: var(--red); }
  .danger.armed { background: var(--red); color: var(--bg0); }
</style>
