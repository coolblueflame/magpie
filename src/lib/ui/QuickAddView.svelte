<!-- Quick add: enter receipts one after another into any account. The account, date and share carry from one entry to the next, since receipts come in batches. -->
<script lang="ts">
  import { app } from '../state/app.svelte';
  import { undoToast } from './toast.svelte';
  import { formatMoney } from '../domain/money';
  import { todayKey } from '../domain/month';
  import { receiptLabel } from '../domain/receipts';
  import { emptyDraft, type TxDraft } from '../domain/transactions';
  import { RTA, type Transaction } from '../domain/types';
  import TransactionEditor from './TransactionEditor.svelte';

  type Share = { accountId: string; percent: number } | null;
  /** Remembers the account across visits on this device; it is a convenience, not budget data. */
  const ACCOUNT_KEY = 'magpie:quickadd-account';
  /** The share last typed for a receipt someone else paid, kept the same way. */
  const PERCENT_KEY = 'magpie:quickadd-percent';

  const open = $derived(app.state.accounts.filter((a) => !a.closed));
  function startAccount(): string {
    const saved = localStorage.getItem(ACCOUNT_KEY);
    if (saved && open.some((a) => a.id === saved)) return saved;
    const firstOnBudget = [...open].filter((a) => a.onBudget && a.kind !== 'person').sort((a, b) => a.sortOrder - b.sortOrder)[0];
    return firstOnBudget?.id ?? open[0]?.id ?? '';
  }

  let accountId = $state(startAccount());
  let date = $state(todayKey());
  let share = $state<Share>(null);
  /** Bumped to mount a fresh editor for the next entry. */
  let entry = $state(0);
  /** This visit's entries, newest first; undone ones drop out because their rows go. */
  let addedIds = $state<string[]>([]);
  let percent = $state(localStorage.getItem(PERCENT_KEY) ?? '');
  /** The card ending stays for this visit only: receipts come in piles by card, and a new visit starts a new pile. */
  let card = $state('');
  /** Receipts this visit found already entered, newest first: the rows they matched, and whether what was typed went onto them. */
  let matched = $state<{ id: string; merged: boolean }[]>([]);
  const skipped = $derived(matched
    .map((m) => ({ t: app.state.transactions.find((t) => t.id === m.id && !t.deleted), merged: m.merged }))
    .filter((m): m is { t: Transaction; merged: boolean } => m.t !== undefined));

  /** Carry the batch's account, date and percent to the next receipt. */
  function keep(nextAccount: string, nextDate: string) {
    accountId = nextAccount;
    date = nextDate;
    localStorage.setItem(ACCOUNT_KEY, accountId);
    if (percent.trim()) localStorage.setItem(PERCENT_KEY, percent.trim());
  }
  function note(id: string, merged: boolean) { matched = [{ id, merged }, ...matched.filter((m) => m.id !== id)]; }
  function skip(tx: Transaction, nextAccount: string, nextDate: string) {
    keep(nextAccount, nextDate);
    note(tx.id, false);
    entry++;
  }
  /** Throws to the editor, which shows why the merge was refused. */
  async function merge(tx: Transaction, draft: TxDraft, payee: string, receipt: { total: number; percent: number } | null) {
    await app.mergeReceipt(tx.id, draft, payee, receipt);
    keep(draft.accountId, draft.date);
    note(tx.id, true);
    entry++;
    undoToast(`Merged into ${payeeName(tx.payeeId) || 'the row'}`);
  }

  const added = $derived(addedIds
    .map((id) => app.state.transactions.find((t) => t.id === id && !t.deleted))
    .filter((t) => t !== undefined));
  const accountName = (id: string) => app.state.accounts.find((a) => a.id === id)?.name ?? '?';
  const payeeName = (id?: string) => (id ? app.state.payees.find((p) => p.id === id)?.name ?? '' : '');
  function categoryLabel(t: Transaction): string {
    if (t.lines.length > 1) return `Split (${t.lines.length})`;
    const line = t.lines[0];
    if (line?.transferAccountId) return `Transfer: ${accountName(line.transferAccountId)}`;
    if (line?.categoryId === RTA) return 'Ready to Assign';
    return app.state.categories.find((c) => c.id === line?.categoryId)?.name ?? 'No category';
  }

  async function save(draft: TxDraft, payee: string, shared: Share | undefined) {
    // The editor reports an untouched share as undefined, meaning "as handed in": the kept one.
    const nextShare = shared === undefined ? share : shared;
    const tx = await app.addTransaction(draft, payee, nextShare);
    keep(draft.accountId, draft.date);
    share = nextShare;
    addedIds = [tx.id, ...addedIds];
    entry++;
    undoToast(`Added ${payee || 'transaction'}`);
  }
</script>

<section class="quick">
  <h2>Add transactions</h2>
  {#if !accountId}
    <p class="dim">Add an account first, on the Accounts screen.</p>
  {:else}
    <p class="dim small">Enter saves and starts the next one. Account, date, card and share stay as you left them. A card's last four digits pick its account.</p>
    {#key entry}
      <TransactionEditor draft={emptyDraft(accountId, date)} shared={share} chooseAccount focus="payee"
        bind:card bind:receiptPercent={percent} onSkip={skip} onMerge={merge} onSave={save} onCancel={() => entry++} />
    {/key}
    {#if skipped.length}
      <h3>Already entered</h3>
      <ul data-testid="qa-skipped">
        {#each skipped as { t, merged } (t.id)}
          <li>
            <span class="date">{t.date}</span>
            <span>{accountName(t.accountId)}</span>
            <span class="payee">{payeeName(t.payeeId)}</span>
            <span class="dim">{categoryLabel(t)}</span>
            <span class="money">{formatMoney(t.amount)}</span>
            <span class="dim">{receiptLabel(t)}</span>
            <span class="dim">{merged ? 'merged' : 'skipped'}</span>
          </li>
        {/each}
      </ul>
    {/if}
    {#if added.length}
      <h3>Added this visit</h3>
      <ul data-testid="qa-added">
        {#each added as t (t.id)}
          <li>
            <span class="date">{t.date}</span>
            <span>{accountName(t.accountId)}</span>
            <span class="payee">{payeeName(t.payeeId)}</span>
            <span class="dim">{categoryLabel(t)}</span>
            <span class="money">{formatMoney(t.amount)}</span>
            <span class="dim">{receiptLabel(t)}</span>
            <span class="dim">{t.shared ? `shared ${t.shared.percent}%` : ''}</span>
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</section>

<style>
  .quick { max-width: 960px; margin: 0 auto; padding: 16px 24px; }
  h2 { margin: 0 0 4px; }
  h3 { color: var(--blue); margin: 20px 0 6px; }
  .dim { color: var(--dim); }
  .small { font-size: 0.85rem; margin: 0 0 10px; }
  ul { list-style: none; margin: 0; padding: 0; }
  li { display: grid; grid-template-columns: 110px 150px 1fr 170px 100px 170px 90px; gap: 12px; padding: 6px 8px; border-bottom: 1px solid var(--line); }
  .date { color: var(--dim); font-family: var(--font-mono); }
  .money { text-align: right; font-family: var(--font-mono); }
</style>
