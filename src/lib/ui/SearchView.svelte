<!-- Search results across every account; the query lives in the URL so results survive reload and back. -->
<script lang="ts">
  import { untrack } from 'svelte';
  import { app } from '../state/app.svelte';
  import { kindLabel, kindOf } from '../domain/ledger';
  import { searchTransactions } from '../domain/search';
  import { formatMoney } from '../domain/money';
  import { RTA } from '../domain/types';
  import { navigate, router } from './router.svelte';
  import BulkBar from './BulkBar.svelte';

  const q = $derived(router.current.name === 'search' ? router.current.q ?? '' : '');
  const result = $derived(searchTransactions(q, app.transactionsSnap, { accounts: app.accountsSnap, categories: app.categoriesSnap, payees: app.payeesSnap }));
  const accountName = (aid: string) => app.state.accounts.find((a) => a.id === aid)?.name ?? '?';
  const categoryName = (cid: string) => (cid === RTA ? 'Ready to Assign' : app.state.categories.find((c) => c.id === cid)?.name ?? '?');
  const payeeName = (pid?: string) => (pid ? app.state.payees.find((p) => p.id === pid)?.name ?? '' : '');
  const tone = (c: number) => (c < 0 ? 'neg' : c > 0 ? 'pos' : '');

  // "Change all shown": the ticked results, all of them to start with, take the bulk bar's actions.
  let bulk = $state(false);
  /** Results the person unticked; everything else shown is in. */
  let unpicked = $state<Record<string, boolean>>({});
  const ticked = $derived(result.hits.filter((t) => !unpicked[t.id]));
  // Splits keep their own lines; retargetAll skips them.
  const retargetable = $derived(ticked.filter((t) => t.lines.length === 1).map((t) => t.id));
  function closeBulk() { bulk = false; unpicked = {}; }
  // A new search is a new set of rows: tick mode, and anything typed in the bar, start over.
  $effect(() => {
    void q;
    untrack(closeBulk);
  });
</script>

<section class="search">
  <header>
    <h2>Search</h2>
    {#if q}<span class="dim" data-testid="search-count">{result.hits.length < result.total ? `${result.hits.length} of ${result.total}` : result.total} matching “{q}”</span>{/if}
    <span class="spacer"></span>
    {#if result.total && !bulk}<button data-testid="bulk-open" onclick={() => (bulk = true)}>Change all shown…</button>{/if}
    {#if bulk}<button data-testid="bulk-cancel" onclick={closeBulk}>Cancel</button>{/if}
  </header>
  {#if bulk && result.total && ticked.length}
    <BulkBar txIds={ticked.map((t) => t.id)} retargetIds={retargetable} transfers twice onDone={closeBulk}>
      {#snippet notes()}
        {#if result.hits.length < result.total}<span class="dim">Only the {result.hits.length} rows shown change; narrow the search to reach the rest.</span>{/if}
      {/snippet}
    </BulkBar>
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
                  onchange={(e) => { unpicked[t.id] = !e.currentTarget.checked; }} />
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
  .pick { width: 24px; }
  .badge { background: var(--amber); color: var(--bg0); border-radius: 999px; padding: 0 6px; font-size: 0.75rem; font-weight: 600; }
</style>
