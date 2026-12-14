<!-- Search results across every account; the query lives in the URL so results survive reload and back. -->
<script lang="ts">
  import { app } from '../state/app.svelte';
  import { kindLabel, kindOf } from '../domain/ledger';
  import { searchTransactions } from '../domain/search';
  import { formatMoney } from '../domain/money';
  import { RTA } from '../domain/types';
  import { navigate, router } from './router.svelte';
  import { needsCategory } from '../domain/ledger';
  import type { LineTarget } from '../domain/transactions';
  import CategoryPicker from './CategoryPicker.svelte';
  import { undoToast } from './toast.svelte';

  const q = $derived(router.current.name === 'search' ? router.current.q ?? '' : '');
  const result = $derived(searchTransactions(q, app.transactionsSnap, { accounts: app.accountsSnap, categories: app.categoriesSnap, payees: app.payeesSnap }));
  const accountName = (aid: string) => app.state.accounts.find((a) => a.id === aid)?.name ?? '?';
  const categoryName = (cid: string) => (cid === RTA ? 'Ready to Assign' : app.state.categories.find((c) => c.id === cid)?.name ?? '?');
  const payeeName = (pid?: string) => (pid ? app.state.payees.find((p) => p.id === pid)?.name ?? '' : '');
  const tone = (c: number) => (c < 0 ? 'neg' : c > 0 ? 'pos' : '');

  // "Change all shown": every ticked result takes one target, in one undo entry.
  let bulk = $state(false);
  /** Results the person unticked; everything else shown is in. */
  let unpicked = $state<Record<string, boolean>>({});
  let target = $state<LineTarget>({ type: 'none' });
  let xferCategory = $state<LineTarget>({ type: 'none' });
  let armed = $state(false);
  let armTimer: ReturnType<typeof setTimeout> | undefined;
  let error = $state('');
  const accountsById = $derived(new Map(app.state.accounts.map((a) => [a.id, a])));
  // Splits keep their own lines and a transfer cannot point at its own account; retargetAll skips both.
  const eligible = $derived(result.hits.filter((t) => !unpicked[t.id] && t.lines.length === 1
    && !(target.type === 'transfer' && target.accountId === t.accountId)));
  /** A transfer between a budget and an off-budget account also needs a budget category (spec §4.3). */
  const needsXferCategory = $derived(target.type === 'transfer' && eligible.some((t) => {
    const own = accountsById.get(t.accountId);
    return !!own && needsCategory({ transferAccountId: target.type === 'transfer' ? target.accountId : '', amount: 0, memo: '' }, own, accountsById.get(target.type === 'transfer' ? target.accountId : ''));
  }));
  const canApply = $derived(eligible.length > 0 && target.type !== 'none' && (!needsXferCategory || xferCategory.type === 'category'));
  const leftAlone = $derived(result.hits.filter((t) => !unpicked[t.id]).length - eligible.length);

  function closeBulk() {
    bulk = false; unpicked = {}; target = { type: 'none' }; xferCategory = { type: 'none' }; armed = false; error = '';
  }
  async function apply() {
    if (!armed) { armed = true; armTimer = setTimeout(() => (armed = false), 5000); return; }
    clearTimeout(armTimer);
    armed = false;
    const finalTarget: LineTarget = target.type === 'transfer' && xferCategory.type === 'category'
      ? { type: 'transfer', accountId: target.accountId, categoryId: xferCategory.categoryId } : target;
    try {
      const { changed } = await app.retargetAll(eligible.map((t) => t.id), finalTarget);
      closeBulk();
      undoToast(`Changed ${changed} rows`);
    } catch (e) { error = (e as Error).message; }
  }
</script>

<section class="search">
  <header>
    <h2>Search</h2>
    {#if q}<span class="dim" data-testid="search-count">{result.hits.length < result.total ? `${result.hits.length} of ${result.total}` : result.total} matching “{q}”</span>{/if}
    <span class="spacer"></span>
    {#if result.total && !bulk}<button data-testid="bulk-open" onclick={() => (bulk = true)}>Change all shown…</button>{/if}
  </header>
  {#if bulk && result.total}
    <div class="bulk" data-testid="bulk">
      <span>Change the ticked rows to</span>
      <CategoryPicker testid="bulk-target" value={target} accountId="" onChange={(t) => { target = t; armed = false; }} />
      {#if needsXferCategory}
        <span>budget category</span>
        <CategoryPicker testid="bulk-xfer-category" mode="categories" accountId="" value={xferCategory} onChange={(t) => { xferCategory = t; armed = false; }} />
      {/if}
      <button data-testid="bulk-apply" class="primary" class:armed disabled={!canApply} onclick={() => void apply()} onblur={() => (armed = false)}>
        {armed ? `Change ${eligible.length} rows? Click again` : `Change ${eligible.length} rows`}
      </button>
      <button data-testid="bulk-cancel" onclick={closeBulk}>Cancel</button>
      {#if leftAlone}<span class="dim" data-testid="bulk-left-alone">{leftAlone} ticked {leftAlone === 1 ? 'row is a split or belongs to that account' : 'rows are splits or belong to that account'}, left as they are.</span>{/if}
      {#if result.hits.length < result.total}<span class="dim">Only the {result.hits.length} rows shown change; narrow the search to reach the rest.</span>{/if}
      {#if error}<span class="error" data-testid="bulk-error">{error}</span>{/if}
    </div>
  {/if}
  {#if !q}
    <p class="dim">Type in the search box above. Every word must match somewhere in the payee, memo, category, account, amount or date.</p>
  {:else if !result.total}
    <p class="dim" data-testid="search-empty">Nothing matches.</p>
  {:else}
    <table>
      <thead><tr>{#if bulk}<th></th>{/if}<th>Date</th><th>Account</th><th>Payee</th><th>Category</th><th>Memo</th><th class="money">Amount</th></tr></thead>
      <tbody>
        {#each result.hits as t (t.id)}
          <tr data-testid={`hit-${t.id}`} class="hit" onclick={() => navigate({ name: 'account', id: t.accountId, focus: t.id })}>
            {#if bulk}
              <td class="pick" onclick={(e) => e.stopPropagation()}>
                <input type="checkbox" data-testid={`pick-${t.id}`} checked={!unpicked[t.id]}
                  onchange={(e) => { unpicked[t.id] = !e.currentTarget.checked; armed = false; }} />
              </td>
            {/if}
            <td class="dim">{t.date}</td>
            <td>{accountName(t.accountId)}</td>
            <td>{payeeName(t.payeeId)}</td>
            <td>{kindLabel(kindOf(t.lines, t.shared), accountName, categoryName)}{#if t.status === 'new'} <span class="badge">new</span>{/if}</td>
            <td class="dim memo">{t.memo || t.lines.map((l) => l.memo).filter(Boolean).join('; ')}</td>
            <td class={`money ${tone(t.amount)}`}>{formatMoney(t.amount)}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
</section>

<style>
  .search { max-width: 1100px; margin: 0 auto; padding: 16px 24px; }
  header { display: flex; align-items: baseline; gap: 12px; margin-bottom: 12px; }
  h2 { margin: 0; }
  .dim { color: var(--dim); }
  table { width: 100%; border-collapse: collapse; font-size: 0.92rem; }
  th { text-align: left; color: var(--dim); font-weight: 500; padding: 6px 8px; border-bottom: 1px solid var(--line); }
  td { padding: 6px 8px; border-bottom: 1px solid var(--line); }
  .money { text-align: right; font-variant-numeric: tabular-nums; }
  .neg { color: var(--red); }
  .pos { color: var(--teal); }
  .hit { cursor: pointer; }
  .hit:hover td { background: var(--bg1); }
  .memo { max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .spacer { flex: 1; }
  .bulk { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 10px; margin-bottom: 10px;
    background: var(--bg1); border: 1px solid var(--line); border-radius: 6px; }
  .primary { border-color: var(--blue); color: var(--blue); }
  .primary.armed { background: var(--blue); color: var(--bg0); }
  .error { color: var(--red); }
  .pick { width: 24px; }
  .badge { background: var(--amber); color: var(--bg0); border-radius: 999px; padding: 0 6px; font-size: 0.75rem; font-weight: 600; }
</style>
