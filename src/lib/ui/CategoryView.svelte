<!-- One category's transactions for a month or all time, opened from the category's name on the budget. -->
<script lang="ts">
  import { app } from '../state/app.svelte';
  import { categoryLines } from '../domain/categoryView';
  import { formatMoney } from '../domain/money';
  import { addMonths, monthLabel } from '../domain/month';
  import { draftFromTransaction, type TxDraft } from '../domain/transactions';
  import type { MonthKey, Transaction } from '../domain/types';
  import TransactionEditor from './TransactionEditor.svelte';
  import { navigate } from './router.svelte';
  import { undoToast } from './toast.svelte';

  /** `month` omitted shows all time. */
  let { id, month }: { id: string; month?: MonthKey } = $props();

  const category = $derived(app.state.categories.find((c) => c.id === id));
  const lines = $derived(categoryLines(id, app.transactionsSnap, app.accountsSnap, month));
  const txById = $derived(new Map(app.state.transactions.map((t) => [t.id, t])));
  const accountName = (aid: string) => app.state.accounts.find((a) => a.id === aid)?.name ?? '?';
  const payeeName = (pid?: string) => (pid ? app.state.payees.find((p) => p.id === pid)?.name ?? '' : '');
  const tone = (c: number) => (c < 0 ? 'neg' : c > 0 ? 'pos' : '');
  const period = $derived(month ? monthLabel(month) : 'All time');

  /** Ticked rows by line key; the expense report exports them. */
  let picked = $state<Record<string, boolean>>({});
  /** The line key whose transaction's editor is open under it. */
  let editing = $state<string | null>(null);

  function step(by: number) {
    navigate({ name: 'category', id, month: addMonths(month ?? app.currentMonth, month ? by : 0) });
  }
  /** A click on a row away from its checkbox opens (or closes) the editor under it. */
  function rowClick(e: MouseEvent, key: string) {
    if ((e.target as Element).closest('input, button, select, textarea, a, label')) return;
    editing = editing === key ? null : key;
  }
  function editorDraft(t: Transaction): TxDraft {
    return draftFromTransaction($state.snapshot(t));
  }
  async function saveEdit(txId: string, draft: TxDraft, payee: string, shared: { accountId: string; percent: number } | null | undefined) {
    await app.updateTransaction(txId, draft, payee, shared);
    editing = null;
    undoToast('Saved transaction');
  }
  async function deleteEdit(txId: string) {
    editing = null;
    await app.deleteTransaction(txId);
    undoToast('Deleted transaction');
  }
</script>

<section class="category">
  {#if !category}
    <p data-testid="cv-missing">No such category. <a href="#/">Back to the budget</a></p>
  {:else}
    <header>
      <h2 data-testid="cv-title">{category.name}</h2>
      <span class="dim" data-testid="cv-month">{period}</span>
      <span class="spacer"></span>
      <span class="stat">Activity <b class={`money ${tone(lines.total)}`} data-testid="cv-total">{formatMoney(lines.total)}</b></span>
      <span class="stat" title="Every transaction on the category, ever, with money back in netted against spending. Assigning money doesn't count.">Lifetime <b class={`money ${tone(lines.lifetime)}`} data-testid="cv-lifetime">{formatMoney(lines.lifetime)}</b></span>
    </header>
    <div class="toolbar">
      <button data-testid="cv-prev" title="The month before" onclick={() => step(-1)}>‹</button>
      <button data-testid="cv-next" title="The month after" onclick={() => step(1)}>›</button>
      <button data-testid="cv-all" class:on={!month} onclick={() => navigate({ name: 'category', id })}>All time</button>
    </div>
    {#if !lines.rows.length}
      <p class="dim" data-testid="cv-empty">Nothing on this category in {month ? period : 'any month'}.</p>
    {:else}
      <table>
        <thead><tr><th class="pick"></th><th>Date</th><th>Account</th><th>Payee</th><th>Memo</th><th class="money">Amount</th></tr></thead>
        <tbody>
          {#each lines.rows as r (r.key)}
            {@const t = txById.get(r.txId)}
            <tr data-testid={`cv-row-${r.key}`} class="item" onclick={(e) => rowClick(e, r.key)}>
              <td class="pick"><input type="checkbox" data-testid={`cv-pick-${r.key}`} aria-label="Select this row" bind:checked={picked[r.key]} /></td>
              <td class="date">{r.date}</td>
              <td>{accountName(r.accountId)}</td>
              <td>{payeeName(r.payeeId)}</td>
              <td class="memo">{r.memo}</td>
              <td class={`money ${tone(r.amount)}`}>{formatMoney(r.amount)}</td>
            </tr>
            {#if editing === r.key && t}
              <tr class="editrow"><td colspan="6">
                <TransactionEditor draft={editorDraft(t)} txId={t.id} payeeName={payeeName(t.payeeId)}
                  shared={t.shared ? { accountId: t.shared.accountId, percent: t.shared.percent } : null}
                  onSave={(d, p, sh) => saveEdit(t.id, d, p, sh)} onCancel={() => (editing = null)} onDelete={() => void deleteEdit(t.id)}
                  onOutside={(el) => { if (!el.closest(`[data-testid="cv-row-${r.key}"]`)) editing = null; }} />
              </td></tr>
            {/if}
          {/each}
        </tbody>
      </table>
    {/if}
  {/if}
</section>

<style>
  .category { max-width: 1600px; margin: 0 auto; padding: 16px 24px; }
  header { display: flex; align-items: baseline; gap: 12px; margin-bottom: 12px; }
  h2 { margin: 0; }
  .dim { color: var(--dim); }
  .spacer { flex: 1; }
  .stat { color: var(--dim); }
  .stat b { margin-left: 4px; }
  .toolbar { display: flex; gap: 6px; margin-bottom: 12px; }
  .toolbar button.on { border-color: var(--blue); color: var(--blue); }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; color: var(--dim); font-weight: 500; padding: 6px 8px; border-bottom: 1px solid var(--line); }
  th.money, td.money { text-align: right; }
  td { padding: 6px 8px; border-bottom: 1px solid var(--line); }
  td.pick, th.pick { width: 2em; }
  td.date { font-family: var(--font-mono); font-size: 0.9rem; white-space: nowrap; }
  td.memo { overflow-wrap: anywhere; }
  tr.item { cursor: pointer; }
  tr.item:hover td { background: var(--bg1); }
  tr.editrow td { padding: 8px; }
</style>
