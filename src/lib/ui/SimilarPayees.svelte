<!-- Payees likely the same place as one just set, each with a tick box, merged into it in one undo step. -->
<script lang="ts">
  import { app } from '../state/app.svelte';
  import { undoToast } from './toast.svelte';

  let { payeeId, onDismiss }: { payeeId: string; onDismiss?: () => void } = $props();

  const payee = $derived(app.state.payees.find((p) => p.id === payeeId && !p.deleted));
  const list = $derived(app.similarPayeesOf(payeeId));
  let picked = $state<string[]>([]);
  // A tick means "merge into this payee": another payee starts with none.
  $effect(() => { void payeeId; picked = []; });
  // A payee merged away (or brought back by undo) leaves or rejoins the list; a tick only counts while its payee shows.
  const ticked = $derived(picked.filter((id) => list.some((p) => p.id === id)));

  async function merge() {
    if (!payee || !ticked.length) return;
    const n = ticked.length;
    await app.mergePayees([...ticked, payee.id], payee.id);
    picked = [];
    undoToast(`Merged ${n} ${n === 1 ? 'payee' : 'payees'} into ${payee.name}`);
  }
</script>

{#if payee && list.length}
  <div class="similar" data-testid="similar">
    <span class="dim">Similar payees:</span>
    {#each list as p (p.id)}
      <label><input type="checkbox" data-testid={`similar-pick-${p.id}`} checked={ticked.includes(p.id)}
        onchange={(e) => (picked = e.currentTarget.checked ? [...ticked, p.id] : ticked.filter((x) => x !== p.id))} />
        {p.name} <span class="dim">({app.payeeUse.get(p.id)?.count ?? 0})</span></label>
    {/each}
    <button type="button" data-testid="similar-merge" disabled={!ticked.length} onclick={() => void merge()}>{ticked.length ? `Merge ${ticked.length} into ${payee.name}` : `Merge into ${payee.name}`}</button>
    {#if onDismiss}<button type="button" data-testid="similar-dismiss" onclick={onDismiss}>Not now</button>{/if}
  </div>
{/if}

<style>
  .similar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; padding: 6px 0; font-size: 0.9rem; }
  label { display: inline-flex; align-items: center; gap: 4px; }
  .dim { color: var(--dim); }
</style>
