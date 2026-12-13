<!-- Quick add: enter receipts one after another into any account. The account, date and share carry from one entry to the next, since receipts come in batches. -->
<script lang="ts">
  import { onDestroy } from 'svelte';
  import { app } from '../state/app.svelte';
  import { undoToast } from './toast.svelte';
  import { formatCents, formatMoney } from '../domain/money';
  import { todayKey } from '../domain/month';
  import { cardAccount, dateFromRows, receiptLabel } from '../domain/receipts';
  import { photoKey, photoQueue } from '../domain/receiptQueue';
  import { shareSplit } from '../domain/shares';
  import { emptyDraft, type TxDraft } from '../domain/transactions';
  import { RTA, type Transaction } from '../domain/types';
  import type { PhotoRead } from '../receipts/readPhoto';
  import ReceiptPhoto from './ReceiptPhoto.svelte';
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
  async function skip(tx: Transaction, nextAccount: string, nextDate: string) {
    keep(nextAccount, nextDate);
    note(tx.id, false);
    entry++;
    await finishPhoto(true);
  }
  /** Throws to the editor, which shows why the merge was refused. */
  async function merge(tx: Transaction, draft: TxDraft, payee: string, receipt: { total: number; percent: number } | null) {
    await app.mergeReceipt(tx.id, draft, payee, receipt);
    keep(draft.accountId, draft.date);
    note(tx.id, true);
    entry++;
    undoToast(`Merged into ${payeeName(tx.payeeId) || 'the row'}`);
    await finishPhoto(true);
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
    await finishPhoto(true);
  }

  // ── a folder of receipt photos, worked through one at a time ──

  /** The photos left in this folder at the start, the one shown, and what it read. */
  let queue = $state<File[]>([]);
  let position = $state(0);
  let current = $state<{ file: File; result: PhotoRead } | null>(null);
  let reading = $state(false);
  /** What the shown photo prefilled: a warning per field and a date a bank row backs. */
  let warn = $state<{ card?: string; date?: string; amount?: string }>({});
  let dateHint = $state<{ date: string; label: string } | undefined>(undefined);
  let receiptTotal = $state('');
  let reader: { read(file: File): Promise<PhotoRead>; dispose(): Promise<void> } | null = null;
  /** The next photo, read while the owner checks this one. */
  let ahead: Promise<PhotoRead> | null = null;
  const queued = $derived(queue.length > 0);
  const myCards = () => app.state.accounts.filter((a) => !a.deleted && !a.closed).flatMap((a) => a.cards ?? []);

  async function onFolder(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (current) URL.revokeObjectURL(current.result.previewUrl);
    current = null;
    ahead = null;
    queue = photoQueue(files, await app.receiptPhotosDone());
    position = 0;
    if (!queue.length) return;
    // Loaded on first use: the reader pulls in OCR and the HEIC decoder.
    const { createPhotoReader } = await import('../receipts/readPhoto');
    reader ??= createPhotoReader(myCards, todayKey);
    await show();
  }

  /** Reads the photo at `position` (or takes the read already under way) and prefills the next entry from it. */
  async function show() {
    if (!reader || position >= queue.length) { current = null; return; }
    reading = true;
    const file = queue[position]!;
    const result = await (ahead ?? reader.read(file));
    ahead = position + 1 < queue.length ? reader.read(queue[position + 1]!) : null;
    reading = false;
    current = { file, result };
    prefill(result);
    entry++;
  }

  /** Fills card, account, date and amount from what the photo gave, with a warning on each unsure field. */
  function prefill({ read }: PhotoRead) {
    warn = {};
    dateHint = undefined;
    receiptTotal = '';
    if (!read) return;
    const kept = 'kept from the last receipt';
    if (read.card.value) card = read.card.value;
    if (!read.card.sure) warn.card = read.card.value ? read.card.why : `${read.card.why}; ${card ? kept : 'type it in'}`;
    const account = cardAccount(app.state.accounts, card);
    if (account) accountId = account.id;
    if (read.date.value) date = read.date.value;
    if (!read.date.sure) warn.date = read.date.value ? read.date.why : `${read.date.why}; ${kept}`;
    const amount = read.amount.value;
    if (!read.amount.sure) warn.amount = amount === null ? `${read.amount.why}; type it in` : read.amount.why;
    if (read.twoTotals && read.amount.sure) warn.amount = 'two subtotals';
    if (amount !== null) receiptTotal = formatCents(amount);
    const acct = app.state.accounts.find((a) => a.id === accountId);
    if (!read.date.sure && read.date.value && amount !== null && acct) {
      const backed = dateFromRows([read.date.value, ...read.date.alternatives], amount, acct, app.transactionsSnap);
      if (backed) dateHint = { date: backed.date, label: `A ${formatMoney(-amount)} row on ${backed.row.date} fits this date` };
    }
  }

  /** The prefilled draft for the shown photo: the amount is the outflow, or the user's share of it when a person paid. */
  function photoDraft(): TxDraft {
    const draft = emptyDraft(accountId, date);
    const amount = current?.result.read?.amount.value;
    if (amount == null) return draft;
    const person = app.state.accounts.find((a) => a.id === accountId)?.kind === 'person';
    const p = Number(percent);
    if (!person) return { ...draft, outflow: amount };
    return percent.trim() && Number.isFinite(p) ? { ...draft, outflow: shareSplit(amount, p).mine } : draft;
  }

  /** Moves past the shown photo; `done` remembers it so the next visit to the folder leaves it out. */
  async function finishPhoto(done: boolean) {
    if (!current) return;
    const { file, result } = current;
    if (done) await app.markReceiptPhotoDone(photoKey(file));
    URL.revokeObjectURL(result.previewUrl);
    current = null;
    position++;
    if (position < queue.length) await show();
    else { warn = {}; dateHint = undefined; receiptTotal = ''; entry++; }
  }

  onDestroy(() => {
    if (current) URL.revokeObjectURL(current.result.previewUrl);
    void ahead?.then((r) => URL.revokeObjectURL(r.previewUrl));
    void reader?.dispose();
  });
</script>

<section class="quick" class:with-photo={!!current}>
  <div class="main">
  <h2>Add transactions</h2>
  {#if !accountId}
    <p class="dim">Add an account first, on the Accounts screen.</p>
  {:else}
    <p class="dim small">Enter saves and starts the next one. Account, date, card and share stay as you left them. A card's last four digits pick its account.</p>
    <div class="folder">
      <label class="pick">Read receipts from a folder
        <input type="file" webkitdirectory multiple data-testid="qa-folder" onchange={onFolder} />
      </label>
      {#if queued}
        <span data-testid="qa-queue" class="queue">
          {#if position < queue.length}
            Receipt {position + 1} of {queue.length} · {queue[position]!.name}
            {#if reading}<span class="dim">Reading the photo…</span>{/if}
            <button type="button" data-testid="qa-photo-skip" disabled={!current} onclick={() => finishPhoto(false)} title="Leave it for a later visit">Skip</button>
            <button type="button" data-testid="qa-photo-none" disabled={!current} onclick={() => finishPhoto(true)} title="Nothing to enter; don't show it again">Not an expense</button>
          {:else}
            All {queue.length} receipts gone through.
          {/if}
        </span>
      {/if}
    </div>
    {#if current?.result.error}
      <p class="note" data-testid="qa-photo-error">Could not read this photo ({current.result.error}). Type the fields in from it.</p>
    {/if}
    {#if current?.result.read?.twoTotals}
      <p class="note" data-testid="qa-two-totals">This receipt has two subtotals. If part of it was bought for someone else, enter only your part.</p>
    {/if}
    {#key entry}
      <TransactionEditor draft={current ? photoDraft() : emptyDraft(accountId, date)} shared={share} chooseAccount focus="payee"
        warn={current ? warn : {}} dateHint={current ? dateHint : undefined} receiptTotal={current ? receiptTotal : ''}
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
  </div>
  {#if current?.result.previewUrl}
    <aside class="side"><ReceiptPhoto src={current.result.previewUrl} /></aside>
  {/if}
</section>

<style>
  .quick { max-width: 960px; margin: 0 auto; padding: 16px 24px; }
  .quick.with-photo { max-width: 1600px; display: grid; grid-template-columns: minmax(0, 960px) minmax(320px, 1fr); gap: 20px; align-items: start; }
  .side { position: sticky; top: 12px; height: calc(100vh - 100px); }
  .folder { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin: 0 0 10px; }
  .pick input { margin-left: 8px; }
  .queue { display: flex; align-items: center; gap: 10px; }
  .note { color: var(--amber); margin: 0 0 10px; }
  h2 { margin: 0 0 4px; }
  h3 { color: var(--blue); margin: 20px 0 6px; }
  .dim { color: var(--dim); }
  .small { font-size: 0.85rem; margin: 0 0 10px; }
  ul { list-style: none; margin: 0; padding: 0; }
  li { display: grid; grid-template-columns: 110px 150px 1fr 170px 100px 170px 90px; gap: 12px; padding: 6px 8px; border-bottom: 1px solid var(--line); }
  .date { color: var(--dim); font-family: var(--font-mono); }
  .money { text-align: right; font-family: var(--font-mono); }
</style>
