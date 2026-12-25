<!-- Shell: boot line until the store hydrates, then nav and the active screen. -->
<script lang="ts">
  import { app } from './lib/state/app.svelte';
  import { undoStack } from './lib/state/undo.svelte';
  import { toast } from './lib/ui/toast.svelte';
  import { navigate, router } from './lib/ui/router.svelte';
  import BudgetView from './lib/ui/BudgetView.svelte';
  import SettingsView from './lib/ui/SettingsView.svelte';
  import ImportView from './lib/ui/ImportView.svelte';
  import AccountsView from './lib/ui/AccountsView.svelte';
  import LedgerView from './lib/ui/LedgerView.svelte';
  import ReviewView from './lib/ui/ReviewView.svelte';
  import PayeesView from './lib/ui/PayeesView.svelte';
  import LoansView from './lib/ui/LoansView.svelte';
  import ChartsView from './lib/ui/ChartsView.svelte';
  import UndoHistory from './lib/ui/UndoHistory.svelte';
  import SearchView from './lib/ui/SearchView.svelte';
  import CategoryView from './lib/ui/CategoryView.svelte';
  import QuickAddView from './lib/ui/QuickAddView.svelte';
  import InboxView from './lib/ui/InboxView.svelte';
  import WhatIfView from './lib/ui/WhatIfView.svelte';
  import AlertsBell from './lib/ui/AlertsBell.svelte';
  const hasLoans = $derived(app.state.accounts.some((a) => a.kind === 'loan' && !a.closed));
  const syncLabel = $derived.by(() => {
    switch (app.syncStatus) {
      case 'syncing': return 'Syncing…';
      case 'error': return 'Sync error';
      case 'offline': return 'Offline';
      case 'disabled': return 'Sync off';
      default: return app.lastSyncAt ? `Synced ${new Date(app.lastSyncAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Synced';
    }
  });

  const onBudgetIds = $derived(new Set(app.state.accounts.filter((a) => a.onBudget).map((a) => a.id)));
  // Sheet rows waiting on a decision count too: Review is where they are settled. Alerts have their own bell.
  const reviewCount = $derived(app.state.transactions.filter((t) => t.status === 'new' && onBudgetIds.has(t.accountId)).length + app.sheetFlags.length);
  const sheetLabel = $derived.by(() => {
    switch (app.sheetStatus) {
      case 'working': return 'Sheet…';
      case 'error': return 'Sheet error';
      case 'offline': return 'Sheet offline';
      default: return app.lastSheetSyncAt ? `Sheet ${new Date(app.lastSheetSyncAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Sheet';
    }
  });
  import UndoToast from './lib/ui/UndoToast.svelte';

  /** The nav search box. Typing on the results screen narrows live; Enter searches from anywhere. */
  let searchEl = $state<HTMLInputElement | null>(null);
  let query = $state('');
  $effect(() => { if (router.current.name === 'search') query = router.current.q ?? ''; });
  function search(live: boolean) {
    if (live && router.current.name !== 'search') return;
    navigate({ name: 'search', q: query.trim() });
  }

  /** What If keeps its own history: neither the keys nor the History panel may reach the real budget from there. */
  const history = $derived(router.current.name === 'what-if' ? app.whatIf.undo : undoStack);

  // Global keys: / focuses search; N opens quick add; Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z and Ctrl+Y (Windows) undo and redo.
  // A focused text field owns its own keys.
  function onKey(e: KeyboardEvent) {
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    const el = document.activeElement;
    const inField = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
    // A form marked data-app-undo has nothing typed into it yet, so its fields have nothing of their
    // own to undo: quick add leaves the cursor in a fresh entry after every save.
    const handsUndo = (mod && (key === 'z' || key === 'y')) && !!el?.closest('[data-app-undo]');
    if (inField && !handsUndo) return;
    if (key === '/' && !mod) { e.preventDefault(); searchEl?.focus(); return; }
    if (key === 'n' && !mod && !e.altKey) { e.preventDefault(); navigate({ name: 'add' }); return; }
    if (!mod || (key !== 'z' && key !== 'y')) return;
    e.preventDefault();
    const redo = key === 'y' || e.shiftKey;
    void (redo ? history.redo() : history.undo()).then((label) => {
      if (label) toast.show(`${redo ? 'Redid' : 'Undid'} ${label}`, () => {});
    });
  }

  // Returning to the tab pulls other devices' changes (PB §2.6: a tab that is merely open never pulls).
  function onVisibility() {
    if (document.visibilityState !== 'visible') return;
    void app.syncThenSweep();
    void app.whatIf.refresh();
  }
</script>

<svelte:window onkeydown={onKey} />
<svelte:document onvisibilitychange={onVisibility} />

{#if !app.ready}
  <p data-testid="boot" class="boot">Opening the nest…</p>
{:else}
  <nav>
    <span class="brand"><img class="mark" src={`${import.meta.env.BASE_URL}icons/icon.svg`} alt="" width="22" height="22" /> Magpie</span>
    <button data-testid="nav-add" class="add" title="Add transactions (N)" onclick={() => navigate({ name: 'add' })}>+ Add</button>
    <button data-testid="nav-budget" onclick={() => navigate({ name: 'budget' })}>Budget</button>
    <button data-testid="nav-accounts" onclick={() => navigate({ name: 'accounts' })}>Accounts</button>
    <button data-testid="nav-review" onclick={() => navigate({ name: 'review' })}>Review{#if reviewCount} <span class="badge" data-testid="nav-review-count">{reviewCount}</span>{/if}</button>
    <button data-testid="nav-payees" onclick={() => navigate({ name: 'payees' })}>Payees</button>
    {#if hasLoans}<button data-testid="nav-loans" onclick={() => navigate({ name: 'loans' })}>Loans</button>{/if}
    <button data-testid="nav-charts" onclick={() => navigate({ name: 'charts' })}>Charts</button>
    <button data-testid="nav-what-if" class:whatif={router.current.name === 'what-if'} title="Try changes without touching the budget" onclick={() => navigate({ name: 'what-if' })}>What If</button>
    <button data-testid="nav-inbox" onclick={() => navigate({ name: 'inbox' })}>Inbox{#if app.inboxPhotos.length} <span class="badge" data-testid="nav-inbox-count">{app.inboxPhotos.length}</span>{/if}</button>
    <button data-testid="nav-import" onclick={() => navigate({ name: 'import' })}>Import</button>
    <button data-testid="nav-settings" onclick={() => navigate({ name: 'settings' })}>Settings</button>
    <span class="spacer"></span>
    <input class="search" data-testid="nav-search" type="search" placeholder="Search  /" aria-label="Search transactions" bind:this={searchEl} bind:value={query}
      oninput={() => search(true)} onkeydown={(e) => { if (e.key === 'Enter') search(false); if (e.key === 'Escape') searchEl?.blur(); }} />
    {#if app.syncTarget}
      <button class={`sync ${app.syncStatus}`} data-testid="nav-sync" title={app.syncDetail || app.syncStatus} onclick={() => navigate({ name: 'settings' })}>
        <span class="dot"></span>{syncLabel}
      </button>
    {/if}
    {#if app.sheetConnected}
      <button class={`sync ${app.sheetStatus === 'working' ? 'syncing' : app.sheetStatus}`} data-testid="nav-sheet" title={app.sheetDetail || app.sheetStatus} onclick={() => navigate({ name: 'settings' })}>
        <span class="dot"></span>{sheetLabel}
      </button>
    {/if}
    <AlertsBell />
    <UndoHistory stack={history} />
  </nav>
  {#if router.current.name === 'settings'}
    <SettingsView />
  {:else if router.current.name === 'import'}
    <ImportView />
  {:else if router.current.name === 'accounts'}
    <AccountsView />
  {:else if router.current.name === 'account'}
    {#key router.current.id}<LedgerView id={router.current.id} focus={router.current.focus} />{/key}
  {:else if router.current.name === 'review'}
    <ReviewView />
  {:else if router.current.name === 'payees'}
    <PayeesView />
  {:else if router.current.name === 'loans'}
    <LoansView />
  {:else if router.current.name === 'charts'}
    <ChartsView />
  {:else if router.current.name === 'search'}
    <SearchView />
  {:else if router.current.name === 'add'}
    <QuickAddView />
  {:else if router.current.name === 'inbox'}
    <InboxView />
  {:else if router.current.name === 'what-if'}
    <WhatIfView />
  {:else if router.current.name === 'category'}
    <!-- Keyed on the month too: ticked rows and an open editor belong to the period they were shown in. -->
    {#key `${router.current.id}/${router.current.month ?? ''}`}<CategoryView id={router.current.id} month={router.current.month} />{/key}
  {:else}
    <BudgetView />
  {/if}
  <UndoToast />
{/if}

<style>
  nav { display: flex; align-items: center; gap: 8px; padding: 10px 24px; border-bottom: 1px solid var(--line); background: var(--bg1); }
  .spacer { flex: 1; }
  /* The buttons keep their width on one line; the search box gives up the room when the window is narrow. */
  nav > button { flex-shrink: 0; white-space: nowrap; }
  .search { width: 200px; min-width: 60px; flex-shrink: 1; font-size: 0.9rem; }
  .sync { display: inline-flex; align-items: center; gap: 6px; color: var(--dim); font-size: 0.85rem; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--teal); }
  .sync.syncing .dot { background: var(--blue); }
  .sync.error .dot, .sync.offline .dot { background: var(--red); }
  .sync.error, .sync.offline { color: var(--red); border-color: var(--red); }
  .brand { color: var(--blue); font-weight: 700; margin-right: 12px; display: inline-flex; align-items: center; gap: 6px; }
  .mark { border-radius: 5px; display: block; }
  .badge { background: var(--amber); color: var(--bg0); border-radius: 999px; padding: 0 6px; margin-left: 6px; font-size: 0.8rem; font-weight: 600; }
  .boot { color: var(--dim); padding: 24px; }
  .add { border-color: var(--blue); color: var(--blue); }
  .whatif { border-color: var(--amber); color: var(--amber); }
  /* On a phone (the receipt inbox) the nav wraps instead of widening the page. */
  @media (max-width: 640px) { nav { flex-wrap: wrap; padding: 8px 12px; } .spacer { display: none; } }
</style>
