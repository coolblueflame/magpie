<!-- The header's alerts: conditions to act on (a loan year short of its minimum, an account under its minimum), apart from Review's work queue. -->
<script lang="ts">
  import { app } from '../state/app.svelte';
  import { formatMoney } from '../domain/money';
  import { dayLabel } from '../domain/month';
  import { navigate, router } from './router.svelte';
  import { undoToast } from './toast.svelte';

  const repay = $derived(app.repaymentAlerts());
  const low = $derived(app.lowBalances());
  const count = $derived(repay.length + low.length);
  const accountName = (id: string) => app.state.accounts.find((a) => a.id === id)?.name ?? '?';

  // The element's own `open` is the only state, as in RowMenu: a `bind:open` copy lags the toggle event.
  let root: HTMLDetailsElement;
  function onWindowPointerDown(e: PointerEvent) { if (root?.open && !root.contains(e.target as Node)) root.open = false; }
  function onWindowKeyDown(e: KeyboardEvent) { if (root?.open && e.key === 'Escape') root.open = false; }
  function go(route: Parameters<typeof navigate>[0]) { root.open = false; navigate(route); }
  // A screen change from anywhere (a link, the back button, a typed address) closes the list,
  // which would otherwise sit over the new screen.
  $effect(() => { void router.current; if (root) root.open = false; });

  let error = $state('');
  async function record(accountId: string, year: number) {
    error = '';
    try {
      await app.recordShortfall(accountId, year);
      undoToast(`Recorded ${year} as added to income`);
    } catch (e) { error = (e as Error).message; }
  }
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onWindowKeyDown} />
<details class="bell" bind:this={root} data-testid="nav-alerts">
  <summary title={count ? `${count} alert${count === 1 ? '' : 's'}` : 'Alerts'} aria-label="Alerts">
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
    {#if count}<span class="badge" data-testid="nav-alerts-count">{count}</span>{/if}
  </summary>
  <div class="panel">
    {#if !count}
      <p class="dim" data-testid="alerts-none">Nothing needs attention.</p>
    {:else}
      <ul>
        {#each low as l (l.accountId)}
          <li data-testid={`low-${l.accountId}`}>
            <button class="link" onclick={() => go({ name: 'account', id: l.accountId })}>{accountName(l.accountId)}</button>
            <span>{formatMoney(l.short)} under its {formatMoney(l.minimum)} minimum (working balance {formatMoney(l.balance)}).</span>
            <span class="dim">Move money in to clear this.</span>
          </li>
        {/each}
        {#each repay as r (`${r.kind}-${r.accountId}-${r.year}`)}
          {#if r.kind === 'due'}
            <li data-testid={`repay-due-${r.accountId}-${r.year}`}>
              <button class="link" onclick={() => go({ name: 'loans' })}>{accountName(r.accountId)}</button>
              <span>{formatMoney(r.remaining)} still needed for {r.year} by {dayLabel(r.deadline)}, or it is added to your {r.year} income.</span>
              <span class="dim">Pay it into the loan to clear this.</span>
            </li>
          {:else}
            <li data-testid={`repay-missed-${r.accountId}-${r.year}`}>
              <button class="link" onclick={() => go({ name: 'loans' })}>{accountName(r.accountId)}</button>
              <span>{formatMoney(r.remaining)} of the {r.year} minimum was not repaid by {dayLabel(r.deadline)}, so it is added to your {r.year} income.</span>
              <span class="row">
                <button data-testid={`repay-record-${r.accountId}-${r.year}`} class="primary" onclick={() => void record(r.accountId, r.year)}>Record it</button>
                <span class="dim">If you did repay it, add that payment to the loan instead.</span>
              </span>
            </li>
          {/if}
        {/each}
      </ul>
    {/if}
    {#if error}<p class="error" data-testid="alerts-error">{error}</p>{/if}
  </div>
</details>

<style>
  .bell { position: relative; }
  summary { list-style: none; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; padding: 4px 8px;
    border: 1px solid var(--line); border-radius: 6px; color: var(--dim); }
  summary::-webkit-details-marker { display: none; }
  .bell[open] summary, summary:hover { color: var(--text); }
  svg { display: block; }
  .badge { background: var(--amber); color: var(--bg0); border-radius: 999px; padding: 0 6px; font-size: 0.8rem; font-weight: 600; }
  .panel { position: absolute; right: 0; top: calc(100% + 6px); z-index: 20; width: 380px; max-height: 70vh; overflow: auto;
    background: var(--bg1); border: 1px solid var(--line); border-radius: 8px; padding: 8px 12px; box-shadow: 0 8px 24px rgb(0 0 0 / 0.4); }
  ul { list-style: none; margin: 0; padding: 0; }
  li { display: flex; flex-direction: column; gap: 3px; padding: 8px 0; border-bottom: 1px solid var(--line); font-size: 0.9rem; }
  li:last-child { border-bottom: none; }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .link { border: none; padding: 0; font: inherit; font-weight: 600; color: var(--blue); text-align: left; background: none; }
  .dim { color: var(--dim); }
  p { margin: 4px 0; }
  .primary { border-color: var(--blue); color: var(--blue); }
  .error { color: var(--red); }
  /* On a phone the nav wraps and the button may sit anywhere in it: the panel spans the screen,
     just below the button (a fixed box with no top keeps the place it would have had). */
  @media (max-width: 640px) {
    .panel { position: fixed; left: 8px; right: 8px; top: auto; width: auto; }
  }
</style>
