<!-- Quick add: enter receipts one after another into any account. The account, date and share carry from one entry to the next, since receipts come in batches. -->
<script lang="ts">
  import { onDestroy } from 'svelte';
  import { app, type InboxPrior } from '../state/app.svelte';
  import { undoToast } from './toast.svelte';
  import { formatCents, formatMoney } from '../domain/money';
  import { todayKey } from '../domain/month';
  import { cardAccount, dateFromRows, receiptLabel } from '../domain/receipts';
  import { kindOf } from '../domain/ledger';
  import { photoKey, photoQueue } from '../domain/receiptQueue';
  import { readPayee, receiptKeys, type PayeeHint } from '../domain/receiptPayee';
  import { payeeUsage } from '../domain/payees';
  import { undoStack } from '../state/undo.svelte';
  import { shareSplit } from '../domain/shares';
  import { draftFromTransaction, emptyDraft, type TxDraft } from '../domain/transactions';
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
  /** The entry something was last typed into. */
  let typedIn = $state(-1);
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
  function unnote(id: string) { matched = matched.filter((m) => m.id !== id); }
  /** Already entered never keeps a photo: an inbox photo it came from is let go. */
  async function skip(tx: Transaction, nextAccount: string, nextDate: string) {
    const before = undoStack.latest?.id;
    const keys = learnKeys();
    if (keys) await app.rememberReceipt(tx.id, keys);
    keep(nextAccount, nextDate);
    note(tx.id, false);
    entry++;
    await finishPhoto(true, before, `already entered: ${payeeName(tx.payeeId) || 'a row'}`, () => unnote(tx.id));
  }
  /** "Keep this photo with the transaction", as the shown entry's editor has it. */
  let keepPhoto = $state(false);
  /**
   * The shown photo converted for keeping, when that is ticked; Save and Merge keep it, Already entered never does.
   * An inbox photo is converted again only when the reader turned it, so it is kept upright;
   * otherwise `finishPhoto` attaches the stored one as it is.
   */
  async function keptPhotos() {
    const shown = current;
    if (!keepPhoto || !shown || (inboxIds.has(shown.file) && !shown.result.quarters)) return [];
    const { convertPhoto } = await import('../receipts/keepPhoto');
    return [await convertPhoto(shown.file, shown.result.quarters)];
  }

  /** Throws to the editor, which shows why the merge was refused. */
  async function merge(tx: Transaction, draft: TxDraft, payee: string, receipt: { total: number; percent: number } | null, shared: Share | null) {
    const before = undoStack.latest?.id;
    const keepInbox = keepStored();
    remember({ ...draft, ...(receipt ? { receipt } : {}) }, payee);
    await app.mergeReceipt(tx.id, draft, payee, receipt, { receiptLines: learnKeys(), shared, photos: await keptPhotos() });
    keep(draft.accountId, draft.date);
    share = shared;
    note(tx.id, true);
    entry++;
    await finishPhoto(true, before, '', () => unnote(tx.id), keepInbox ? tx.id : undefined);
    undoToast(`Merged into ${payeeName(tx.payeeId) || 'the row'}`);
  }

  const added = $derived(addedIds
    .map((id) => app.state.transactions.find((t) => t.id === id && !t.deleted))
    .filter((t) => t !== undefined));
  const accountName = (id: string) => app.state.accounts.find((a) => a.id === id)?.name ?? '?';
  const payeeName = (id?: string) => (id ? app.state.payees.find((p) => p.id === id)?.name ?? '' : '');
  /** The row from either list open for editing in place; editing here keeps the folder pass where it is. */
  let editingRow = $state<string | null>(null);
  const toggleRow = (id: string) => (editingRow = editingRow === id ? null : id);
  async function saveRow(t: Transaction, draft: TxDraft, payee: string, shared: Share | undefined) {
    await app.updateTransaction(t.id, draft, payee, shared);
    editingRow = null;
    undoToast('Saved transaction');
  }
  async function deleteRow(t: Transaction) {
    editingRow = null;
    await app.deleteTransaction(t.id);
    undoToast('Deleted transaction');
  }

  function categoryLabel(t: Transaction): string {
    const k = kindOf(t.lines, t.shared);
    if (k.type === 'split') return `Split (${k.lines})`;
    if (k.type === 'transfer') return `Transfer: ${accountName(k.accountId)}`;
    if (k.categoryId === RTA) return 'Ready to Assign';
    return app.state.categories.find((c) => c.id === k.categoryId)?.name ?? 'No category';
  }

  async function save(draft: TxDraft, payee: string, shared: Share | undefined) {
    // The editor reports an untouched share as undefined, meaning "as handed in": the kept one.
    const nextShare = shared === undefined ? share : shared;
    const before = undoStack.latest?.id;
    const keepInbox = keepStored();
    remember(draft, payee);
    const tx = await app.addTransaction(draft, payee, nextShare, learnKeys(), await keptPhotos());
    keep(draft.accountId, draft.date);
    share = nextShare;
    addedIds = [tx.id, ...addedIds];
    entry++;
    await finishPhoto(true, before, '', undefined, keepInbox ? tx.id : undefined);
    undoToast(`Added ${payee || 'transaction'}`);
  }

  // ── a folder of receipt photos, worked through one at a time ──

  /** The photos left in this folder at the start, the one shown, and what it read. */
  let queue = $state<File[]>([]);
  let position = $state(0);
  let current = $state<{ file: File; result: PhotoRead } | null>(null);
  let reading = $state(false);
  /** What the shown photo prefilled: a warning per field, the payee, and a date a bank row backs. */
  let warn = $state<{ card?: string; date?: string; amount?: string; payee?: string }>({});
  let dateHint = $state<{ date: string; label: string } | undefined>(undefined);
  let receiptTotal = $state('');
  let payeeText = $state('');
  let reader: { read(file: File): Promise<PhotoRead>; dispose(): Promise<void> } | null = null;
  /**
   * Reads started this visit: the photo shown, the next one (read while the owner checks this
   * one), and the last KEEP_FINISHED finished ones, so an undo can show a photo again at once.
   */
  const reads = new Map<File, Promise<PhotoRead>>();
  const KEEP_FINISHED = 10;
  let finished: File[] = [];
  let destroyed = false;
  function readOf(file: File): Promise<PhotoRead> {
    let r = reads.get(file);
    if (!r) { r = reader!.read(file); reads.set(file, r); }
    return r;
  }
  function forget(file: File) {
    const r = reads.get(file);
    reads.delete(file);
    void r?.then((x) => URL.revokeObjectURL(x.previewUrl));
  }
  /** The shown photo's header, for its payee to remember; nothing without a photo. */
  const learnKeys = () => (current ? receiptKeys(current.result.header.paper) : undefined);
  const queued = $derived(queue.length > 0);
  const myCards = () => app.state.accounts.filter((a) => !a.deleted && !a.closed).flatMap((a) => a.cards ?? []);

  async function onFolder(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    inboxIds = new Map();
    await startPass(photoQueue(files, await app.receiptPhotosDone()));
  }

  /** Inbox photos in this pass, by the file made from each one's stored picture. */
  let inboxIds = new Map<File, string>();
  /** Inbox photos left out of the pass: their picture is not in the data repo yet, or could not be fetched. */
  let inboxMissing = $state({ notSynced: 0, unavailable: 0 });
  const inboxCount = $derived(app.inboxPhotos.length);
  /** The last kept inbox photo had been removed on another device, so the row was saved without it. */
  let inboxGone = $state(false);
  /** True while the inbox's pictures are fetched; a second click then would start a second pass. */
  let gathering = $state(false);
  /** Keep is ticked on an inbox photo the reader did not turn: the stored picture is attached as it is. */
  const keepStored = () => keepPhoto && !!current && inboxIds.has(current.file) && !current.result.quarters;

  /** A pass over the inbox, oldest first, built from each photo's stored picture. */
  async function onInbox() {
    if (gathering) return;
    gathering = true;
    try {
      const files: File[] = [];
      const ids = new Map<File, string>();
      const missing = { notSynced: 0, unavailable: 0 };
      for (const p of app.inboxPhotos) {
        const r = await app.photoData(p.id);
        if (!r.ok) { missing[r.reason === 'not-synced' ? 'notSynced' : 'unavailable']++; continue; }
        const when = new Date(p.addedAt ?? 0).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        const file = new File([new Uint8Array(r.data)], `Inbox photo, ${when}`, { type: 'image/jpeg', lastModified: p.addedAt });
        ids.set(file, p.id);
        files.push(file);
      }
      // Swapped in whole once built, so an earlier pass's files never lose their ids half way.
      inboxIds = ids;
      await startPass(files, missing);
    } finally {
      gathering = false;
    }
  }

  /**
   * Starts working through `files`, letting go of the reads of any earlier pass.
   * @param missing Inbox photos left out because their picture could not be had.
   */
  async function startPass(files: File[], missing = { notSynced: 0, unavailable: 0 }) {
    for (const f of [...reads.keys()]) forget(f);
    finished = [];
    current = null;
    inboxMissing = missing;
    queue = files;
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
    const result = await readOf(file);
    if (position + 1 < queue.length) void readOf(queue[position + 1]!);
    // An undo can bring an earlier photo back while this one was being read; that show() wins.
    if (queue[position] !== file) return;
    reading = false;
    current = { file, result };
    prefill(result);
    restore(file);
    entry++;
  }

  /**
   * What was saved or merged from each photo, so undoing that brings the photo back as it was
   * typed rather than as the reader first filled it.
   */
  const typedFor = new Map<File, { draft: TxDraft; payee: string; card: string }>();
  /** The typed entry the shown photo came back with, if it came back by an undo. */
  let restored = $state<{ file: File; draft: TxDraft } | null>(null);
  function remember(draft: TxDraft, payee: string) {
    if (current) typedFor.set(current.file, { draft: $state.snapshot(draft) as TxDraft, payee, card });
  }
  /** Fills the form from what was typed for `file` before, in place of the reader's guesses. */
  function restore(file: File) {
    const typed = typedFor.get(file);
    restored = typed ? { file, draft: typed.draft } : null;
    if (!typed) return;
    warn = {};
    dateHint = undefined;
    payeeText = typed.payee;
    card = typed.card;
    accountId = typed.draft.accountId;
    date = typed.draft.date;
    if (typed.draft.receipt) receiptTotal = formatCents(typed.draft.receipt.total);
  }

  /** Fills card, account, date, amount and payee from what the photo gave, with a warning on each unsure field. */
  function prefill({ read, header }: PhotoRead) {
    warn = {};
    dateHint = undefined;
    receiptTotal = '';
    payeeText = '';
    const usage = payeeUsage(app.transactionsSnap);
    const hints: PayeeHint[] = app.state.payees.filter((p) => !p.deleted)
      .map((p) => ({ id: p.id, name: p.name, aliases: p.aliases, learned: p.receiptLines ?? [], uses: usage.get(p.id)?.count ?? 0 }));
    const payee = readPayee([...header.paper, ...header.photo], hints);
    if (payee.value) {
      payeeText = app.state.payees.find((p) => p.id === payee.value)?.name ?? '';
      if (!payee.sure) warn.payee = payee.why;
    }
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
    if (restored && restored.file === current?.file) return restored.draft;
    const draft = emptyDraft(accountId, date);
    const amount = current?.result.read?.amount.value;
    if (amount == null) return draft;
    const person = app.state.accounts.find((a) => a.id === accountId)?.kind === 'person';
    const p = Number(percent);
    if (!person) return { ...draft, outflow: amount };
    return percent.trim() && Number.isFinite(p) ? { ...draft, outflow: shareSplit(amount, p).mine } : draft;
  }

  /**
   * Moves past the shown photo. `done` remembers it so the next visit to the folder leaves it out,
   * and folds the undo entry pushed since `before` (the row the photo became, if any) into one
   * that also forgets the photo was done and shows it again: one Ctrl+Z puts both back.
   * An inbox photo leaves the inbox instead of being remembered: attached to `attachTo`, or let go
   * (also when Keep made a turned copy of it). One removed on another device is left alone.
   * @param label The entry's label when nothing was pushed since `before`.
   * @param alsoUndo Undoes what the caller changed in this screen's lists.
   * @param attachTo The row an inbox photo is kept with ("Keep this photo" on Save or Merge).
   */
  async function finishPhoto(done: boolean, before = undoStack.latest?.id, label = '', alsoUndo?: () => void, attachTo?: string) {
    if (!current) return;
    const { file } = current;
    if (done) {
      const inboxId = inboxIds.get(file);
      const key = inboxId ? '' : photoKey(file);
      /** What the inbox photo's row held before it left the inbox; null when it was already gone. */
      let prior: InboxPrior | null = null;
      const markDone = async () => {
        if (!inboxId) return app.markReceiptPhotoDone(key);
        prior = await app.inboxDone(inboxId, attachTo);
        inboxGone = !prior && !!attachTo;
      };
      await markDone();
      const own = undoStack.latest && undoStack.latest.id !== before ? undoStack.takeLatest() : null;
      undoStack.push(own?.label ?? (label || `finish ${file.name}`), async () => {
        await own?.run();
        if (!inboxId) await app.unmarkReceiptPhotoDone(key);
        else if (prior) await app.inboxBack(inboxId, prior);
        alsoUndo?.();
        bringBack(file);
      }, own && !own.redo ? undefined : async () => {
        await own?.redo?.();
        await markDone();
        if (current?.file === file) await advance();
      });
    }
    await advance();
  }

  /** Puts the shown photo at the end of this pass's queue, unfinished, and shows the next. */
  async function skipPhoto() {
    if (!current) return;
    const { file } = current;
    current = null;
    queue = [...queue.slice(0, position), ...queue.slice(position + 1), file];
    await show();
  }

  /** Leaves the shown photo for the next in the queue, letting go of the preview of one finished long ago. */
  async function advance() {
    const file = current?.file;
    current = null;
    if (file) {
      finished = [...finished.filter((f) => f !== file), file];
      while (finished.length > KEEP_FINISHED) forget(finished.shift()!);
    }
    position++;
    if (position < queue.length) await show();
    else { warn = {}; dateHint = undefined; receiptTotal = ''; payeeText = ''; entry++; }
  }

  /** Shows again a photo whose finishing was undone, ahead of the one on screen. */
  function bringBack(file: File) {
    if (destroyed) return;
    const at = queue.indexOf(file);
    if (at === -1 || at >= position) return;
    const rest = queue.filter((f) => f !== file);
    position--;
    queue = [...rest.slice(0, position), file, ...rest.slice(position)];
    finished = finished.filter((f) => f !== file);
    void show();
  }

  onDestroy(() => {
    destroyed = true;
    for (const f of [...reads.keys()]) forget(f);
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
      {#if inboxCount}<button type="button" data-testid="qa-inbox" disabled={gathering} onclick={onInbox}>{gathering ? 'Getting the inbox…' : `Read the inbox (${inboxCount})`}</button>{/if}
      {#if queued}
        <span data-testid="qa-queue" class="queue">
          {#if position < queue.length}
            Receipt {position + 1} of {queue.length} · {queue[position]!.name}
            {#if reading}<span class="dim">Reading the photo…</span>{/if}
            <button type="button" data-testid="qa-photo-skip" disabled={!current} onclick={skipPhoto} title="Come back to it at the end of this pass">Skip</button>
            <button type="button" data-testid="qa-photo-none" disabled={!current} title="Nothing to enter; don't show it again"
              onclick={async () => { await finishPhoto(true, undoStack.latest?.id, `not an expense: ${current?.file.name}`); undoToast('Not an expense'); }}>Not an expense</button>
          {:else}
            All {queue.length} receipts gone through.
          {/if}
        </span>
      {/if}
    </div>
    {#if inboxGone}
      <p class="note" data-testid="qa-inbox-gone">That photo was removed from the inbox on another device, so it was not kept with the row.</p>
    {/if}
    {#if inboxMissing.notSynced}
      <p class="note" data-testid="qa-inbox-missing">{inboxMissing.notSynced === 1 ? '1 photo is' : `${inboxMissing.notSynced} photos are`} not here yet; sync on the phone, then sync here.</p>
    {/if}
    {#if inboxMissing.unavailable}
      <p class="note" data-testid="qa-inbox-unavailable">{inboxMissing.unavailable === 1 ? '1 photo' : `${inboxMissing.unavailable} photos`} could not be fetched; check the connection and that sync is on (Settings → Sync).</p>
    {/if}
    {#if current?.result.error}
      <p class="note" data-testid="qa-photo-error">Could not read this photo ({current.result.error}). Type the fields in from it.</p>
    {/if}
    {#if current?.result.read?.twoTotals}
      <p class="note" data-testid="qa-two-totals">This receipt has two subtotals. If part of it was bought for someone else, enter only your part.</p>
    {/if}
    {#key entry}
      <!-- Until something is typed into this entry, Ctrl+Z undoes the last save rather than the empty field. -->
      <div data-app-undo={typedIn === entry ? undefined : ''} oninput={() => (typedIn = entry)}>
      <TransactionEditor draft={current ? photoDraft() : emptyDraft(accountId, date)} shared={share} chooseAccount focus="payee"
        payeeName={current ? payeeText : ''} warn={current ? warn : {}} dateHint={current ? dateHint : undefined} receiptTotal={current ? receiptTotal : ''}
        offerKeepPhoto={!!current} bind:keepPhoto bind:card bind:receiptPercent={percent} onSkip={skip} onMerge={merge} onSave={save} onCancel={() => entry++} />
      </div>
    {/key}
    {#if skipped.length}
      <h3>Already entered</h3>
      <ul data-testid="qa-skipped">
        {#each skipped as { t, merged } (t.id)}
          <li><button type="button" class="row" title="Edit this row" data-testid={`qa-row-${t.id}`} onclick={() => toggleRow(t.id)}>
            <span class="date">{t.date}</span>
            <span>{accountName(t.accountId)}</span>
            <span class="payee">{payeeName(t.payeeId)}</span>
            <span class="dim">{categoryLabel(t)}</span>
            <span class="money">{formatMoney(t.amount)}</span>
            <span class="dim">{receiptLabel(t)}</span>
            <span class="dim">{merged ? 'merged' : 'skipped'}</span>
          </button></li>
          {#if editingRow === t.id}{@render rowEditor(t)}{/if}
        {/each}
      </ul>
    {/if}
    {#if added.length}
      <h3>Added this visit</h3>
      <ul data-testid="qa-added">
        {#each added as t (t.id)}
          <li><button type="button" class="row" title="Edit this row" data-testid={`qa-row-${t.id}`} onclick={() => toggleRow(t.id)}>
            <span class="date">{t.date}</span>
            <span>{accountName(t.accountId)}</span>
            <span class="payee">{payeeName(t.payeeId)}</span>
            <span class="dim">{categoryLabel(t)}</span>
            <span class="money">{formatMoney(t.amount)}</span>
            <span class="dim">{receiptLabel(t)}</span>
            <span class="dim">{t.shared ? `shared ${t.shared.percent}%` : ''}</span>
          </button></li>
          {#if editingRow === t.id}{@render rowEditor(t)}{/if}
        {/each}
      </ul>
    {/if}
  {/if}
  </div>
  {#if current?.result.previewUrl}
    <aside class="side"><ReceiptPhoto src={current.result.previewUrl} /></aside>
  {/if}
</section>

{#snippet rowEditor(t: Transaction)}
  <li class="edit">
    <TransactionEditor draft={draftFromTransaction($state.snapshot(t))} txId={t.id} payeeName={payeeName(t.payeeId)}
      shared={t.shared ? { accountId: t.shared.accountId, percent: t.shared.percent } : null}
      onSave={(d, p, sh) => saveRow(t, d, p, sh)} onCancel={() => (editingRow = null)} onDelete={() => void deleteRow(t)}
      onOutside={(target) => { if (!target.closest(`[data-testid="qa-row-${t.id}"]`)) editingRow = null; }} />
  </li>
{/snippet}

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
  button.row:hover { background: rgba(57, 135, 229, 0.08); }
  li.edit { display: block; padding: 8px 0 12px; }
  li { border-bottom: 1px solid var(--line); }
  button.row { display: grid; grid-template-columns: 110px 150px 1fr 170px 100px 170px 90px; gap: 12px; padding: 6px 8px; width: 100%;
    background: none; border: 0; border-radius: 0; color: inherit; font: inherit; text-align: left; cursor: pointer; }
  .date { color: var(--dim); font-family: var(--font-mono); }
  .money { text-align: right; font-family: var(--font-mono); }
</style>
