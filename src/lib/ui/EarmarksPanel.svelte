<!-- Earmarks on a tracking account (design 2026-12-13): what each goal holds, set up from a start date, moved by hand. -->
<script lang="ts">
  import { sums } from './sums';
  import { app } from '../state/app.svelte';
  import { ledgerRows } from '../domain/ledger';
  import { formatMoney, parseCents } from '../domain/money';
  import { todayKey } from '../domain/month';
  import { undoToast } from './toast.svelte';

  let { accountId }: { accountId: string } = $props();

  const account = $derived(app.state.accounts.find((a) => a.id === accountId));
  const result = $derived(app.earmarks(accountId));
  const groups = $derived([...app.state.groups].filter((g) => !g.hidden).sort((a, b) => a.sortOrder - b.sortOrder));
  const cats = (gid: string) => app.state.categories.filter((c) => c.groupId === gid && !c.hidden && !c.deleted).sort((a, b) => a.sortOrder - b.sortOrder);
  /** A goal keeps its name after its category is hidden or deleted. */
  const goalName = (id: string) => app.state.categories.find((c) => c.id === id)?.name ?? 'Unknown category';
  const tone = (c: number) => (c < 0 ? 'neg' : '');

  // Starting the split: the balance at the start of the chosen day is what gets divided.
  let starting = $state(false);
  let startDate = $state(todayKey());
  let lines = $state<{ goal: string; amount: string }[]>([{ goal: '', amount: '' }]);
  let error = $state('');
  const startBalance = $derived(ledgerRows(accountId, app.transactionsSnap).filter((r) => r.date < startDate).reduce((s, r) => s + r.amount, 0));
  const startLeft = $derived(startBalance - lines.reduce((s, l) => s + (parseCents(l.amount) ?? 0), 0));
  function openStart() { starting = true; startDate = todayKey(); lines = [{ goal: '', amount: '' }]; error = ''; }
  async function saveStart() {
    const split: { categoryId: string; amount: number }[] = [];
    for (const l of lines) {
      if (!l.goal && !l.amount.trim()) continue;
      const cents = parseCents(l.amount);
      if (!l.goal || cents === null || cents <= 0) { error = 'Each line needs a goal and an amount more than zero.'; return; }
      split.push({ categoryId: l.goal, amount: cents });
    }
    try {
      await app.startEarmarks(accountId, startDate, split);
      starting = false;
      undoToast(`Earmarking ${account?.name ?? 'the account'} from ${startDate}`);
    } catch (e) { error = (e as Error).message; }
  }

  // Moving money between buckets; '' is Unassigned on either side.
  let moving = $state(false);
  let moveFrom = $state('');
  let moveTo = $state('');
  let moveAmount = $state('');
  let moveDate = $state(todayKey());
  function openMove() { moving = true; moveFrom = ''; moveTo = ''; moveAmount = ''; moveDate = todayKey(); error = ''; }
  async function saveMove() {
    const cents = parseCents(moveAmount);
    if (cents === null || cents <= 0) { error = 'Enter an amount more than zero.'; return; }
    try {
      await app.moveEarmark(accountId, { date: moveDate, amount: cents, ...(moveFrom ? { from: moveFrom } : {}), ...(moveTo ? { to: moveTo } : {}) });
      moving = false;
      undoToast(`Moved ${formatMoney(cents)}`);
    } catch (e) { error = (e as Error).message; }
  }

  let armedStop = $state(false);
  async function stop() {
    if (!armedStop) { armedStop = true; return; }
    armedStop = false;
    await app.stopEarmarks(accountId);
    undoToast(`Stopped earmarking ${account?.name ?? 'the account'}`);
  }
</script>

{#snippet categoryOptions()}
  {#each groups as g (g.id)}
    <optgroup label={g.name}>{#each cats(g.id) as c (c.id)}<option value={c.id}>{c.name}</option>{/each}</optgroup>
  {/each}
{/snippet}

<div class="earmarks" data-testid="earmarks">
  {#if result && account?.earmarks}
    <div class="buckets">
      <span class="dim">Earmarked since {account.earmarks.start}</span>
      {#each result.goals as g (g.categoryId)}
        <span class="bucket" data-testid={`ear-goal-${g.categoryId}`}>{goalName(g.categoryId)} <b class={`money ${tone(g.amount)}`}>{formatMoney(g.amount)}</b></span>
      {/each}
      <span class="bucket dim" data-testid="ear-unassigned">Unassigned <b class={`money ${tone(result.unassigned)}`}>{formatMoney(result.unassigned)}</b></span>
      <span class="spacer"></span>
      {#if !moving}<button data-testid="ear-move-open" onclick={openMove}>Move…</button>{/if}
      <button data-testid="ear-stop" class:armed={armedStop} onclick={() => void stop()} onblur={() => (armedStop = false)}>{armedStop ? 'Stop earmarking? Click again' : 'Stop earmarking'}</button>
    </div>
    {#if moving}
      <div class="form">
        <label>From <select data-testid="ear-move-from" bind:value={moveFrom}>
          <option value="">Unassigned</option>
          {#each result.goals as g (g.categoryId)}<option value={g.categoryId}>{goalName(g.categoryId)}</option>{/each}
        </select></label>
        <label>To <select data-testid="ear-move-to" bind:value={moveTo}><option value="">Unassigned</option>{@render categoryOptions()}</select></label>
        <label>Amount <input data-testid="ear-move-amount" use:sums class="money" bind:value={moveAmount}
          onkeydown={(e) => { if (e.key === 'Enter') void saveMove(); if (e.key === 'Escape') moving = false; }} /></label>
        <label>Date <input type="date" data-testid="ear-move-date" bind:value={moveDate} /></label>
        <button data-testid="ear-move-save" class="primary" onclick={() => void saveMove()}>Move</button>
        <button onclick={() => (moving = false)}>Cancel</button>
      </div>
    {/if}
  {:else if starting}
    <div class="form">
      <label>Start on <input type="date" data-testid="ear-start-date" bind:value={startDate} /></label>
      <span class="dim">Balance at the start of that day <b class="money" data-testid="ear-start-balance">{formatMoney(startBalance)}</b></span>
      {#each lines as l, i (i)}
        <span class="line">
          <select data-testid={`ear-line-goal-${i}`} bind:value={l.goal}><option value="">Choose a goal…</option>{@render categoryOptions()}</select>
          <input data-testid={`ear-line-amount-${i}`} use:sums class="money" placeholder="0.00" bind:value={l.amount} />
        </span>
      {/each}
      <button data-testid="ear-add-line" onclick={() => lines.push({ goal: '', amount: '' })}>Add goal</button>
      <span class="dim">Unassigned <b class={`money ${tone(startLeft)}`} data-testid="ear-start-left">{formatMoney(startLeft)}</b></span>
      <button data-testid="ear-start-save" class="primary" onclick={() => void saveStart()}>Start earmarking</button>
      <button onclick={() => (starting = false)}>Cancel</button>
      <span class="dim small">Gains, losses and interest from that day on spread across the goals by size. Money moved in from a budget account goes to the goal named by its budget category.</span>
    </div>
  {:else}
    <button data-testid="ear-open" onclick={openStart}>Earmark for goals…</button>
  {/if}
  {#if error}<span class="error" data-testid="ear-error">{error}</span>{/if}
</div>

<style>
  .earmarks { display: flex; flex-direction: column; gap: 8px; align-items: flex-start; padding: 8px 12px; margin: 8px 0 12px;
    background: var(--bg1); border: 1px solid var(--line); border-radius: 6px; }
  .buckets, .form { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; width: 100%; }
  .bucket b { margin-left: 4px; }
  .line { display: flex; gap: 6px; }
  .spacer { flex: 1; }
  .dim { color: var(--dim); }
  .small { font-size: 0.85rem; max-width: 640px; }
  .neg { color: var(--red); }
  .money { font-family: var(--font-mono); }
  input.money { width: 110px; text-align: right; }
  select { font: inherit; color: var(--text); background: var(--bg2); border: 1px solid var(--line); border-radius: 4px; padding: 3px 6px; max-width: 240px; }
  label { display: flex; align-items: center; gap: 6px; color: var(--dim); }
  .primary { border-color: var(--blue); color: var(--blue); }
  .armed { border-color: var(--red); color: var(--red); }
  .error { color: var(--red); }
</style>
