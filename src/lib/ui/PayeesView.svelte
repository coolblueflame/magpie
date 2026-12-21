<!-- Payees: usage, rename, merge (spec §4.5). Every view groups by payee, so tidy names here pay off everywhere. -->
<script lang="ts">
  import { app } from '../state/app.svelte';
  import { undoStack } from '../state/undo.svelte';
  import { toast, undoToast } from './toast.svelte';
  import { duplicateGroups, payeeUsage } from '../domain/payees';
  import { focusOnMount } from './focusOnMount';

  let search = $state('');
  let renaming = $state<string | null>(null);
  let draft = $state('');
  let picked = $state<string[]>([]);
  let mergeInto = $state('');

  const usage = $derived(payeeUsage(app.transactionsSnap));
  const rows = $derived([...app.state.payees]
    .filter((p) => !search || p.name.toLowerCase().includes(search.toLowerCase()) || p.aliases.some((a) => a.includes(search.toLowerCase())))
    .sort((a, b) => a.name.localeCompare(b.name)));

  async function commitRename(id: string, old: string) {
    if (renaming !== id) return;
    renaming = null;
    const name = draft.trim();
    if (!name || name === old) return;
    await app.renamePayee(id, name);
    undoToast(`Renamed ${old}`);
  }
  function toggle(id: string, on: boolean) {
    picked = on ? [...picked, id] : picked.filter((x) => x !== id);
    if (!picked.includes(mergeInto)) mergeInto = picked[0] ?? '';
  }
  // ── Find duplicates: likely duplicates in groups, for a cleanup sitting ──
  let findingDupes = $state(false);
  /** Groups set aside this visit, by their leading payee; not remembered. */
  let hidden = $state<string[]>([]);
  /** Members a person unticked, by payee id; every member starts ticked. */
  let unticked = $state<string[]>([]);
  /** The payee each group merges into, by its leading payee; the most used unless chosen. */
  let into = $state<Record<string, string>>({});
  const SHOW_STEP = 30;
  let showGroups = $state(SHOW_STEP);
  // Worked out only while the section is open: it compares every pair of payees.
  // Grouping the whole list is the slow part: Hide only filters what it found.
  const found = $derived(findingDupes ? duplicateGroups(app.state.payees, usage) : []);
  const groups = $derived(found.filter((g) => !hidden.includes(g[0]!.id)));
  const nameOf = (id: string) => app.state.payees.find((p) => p.id === id)?.name ?? '';
  /**
   * The payee a group merges into: the one chosen, while it is still in the group (a rename, a sync or
   * another merge can take it out), else the group's lead.
   */
  function targetOf(g: typeof groups[number]): string {
    const chosen = into[g[0]!.id];
    return chosen && g.some((p) => p.id === chosen) ? chosen : g[0]!.id;
  }
  /** The group's ticked members, the one it merges into always among them. */
  function tickedOf(g: typeof groups[number]): string[] {
    const target = targetOf(g);
    return g.filter((p) => p.id === target || !unticked.includes(p.id)).map((p) => p.id);
  }
  let dupeError = $state('');
  async function mergeGroup(g: typeof groups[number]) {
    const target = targetOf(g);
    const ids = tickedOf(g);
    if (ids.length < 2) return;
    dupeError = '';
    try {
      await app.mergePayees(ids, target);
      undoToast(`Merged ${ids.length - 1} ${ids.length === 2 ? 'payee' : 'payees'} into ${nameOf(target)}`);
    } catch (e) { dupeError = (e as Error).message; }
  }

  /** Remembers the whole group as different places: it is not grouped or suggested again. */
  async function keepApart(g: typeof groups[number]) {
    dupeError = '';
    try {
      await app.keepPayeesApart(g.map((p) => p.id));
      undoToast(`Kept ${g.length} payees apart`);
    } catch (e) { dupeError = (e as Error).message; }
  }

  /** Each living payee's kept-apart partners, by either side's list: one pass per change, not one per row. */
  const apartPairs = $derived.by(() => {
    const live = new Map(app.state.payees.filter((p) => !p.deleted).map((p) => [p.id, p]));
    const out = new Map<string, Map<string, { id: string; name: string }>>();
    const link = (a: string, b: string) => {
      const other = live.get(b);
      if (!live.has(a) || !other || a === b) return;
      if (!out.has(a)) out.set(a, new Map());
      out.get(a)!.set(b, other);
    };
    for (const p of live.values()) for (const o of p.apart ?? []) { link(p.id, o); link(o, p.id); }
    return out;
  });
  const apartFrom = (p: { id: string }) => [...(apartPairs.get(p.id)?.values() ?? [])];

  let partError = $state('');
  async function part(a: string, b: string) {
    const names = `${nameOf(a)} and ${nameOf(b)}`;
    partError = '';
    try {
      await app.partPayees(a, b);
      undoToast(`${names} are no longer kept apart`);
    } catch (e) { partError = (e as Error).message; }
  }

  async function merge() {
    const n = picked.length;
    await app.mergePayees(picked, mergeInto);
    picked = [];
    mergeInto = '';
    undoToast(`Merged ${n} payees`);
  }
</script>

<section class="payees">
  <header>
    <h2>Payees</h2>
    <input data-testid="pay-search" placeholder="Search" bind:value={search} />
    <span class="dim">{rows.length} of {app.state.payees.length}</span>
    <span class="spacer"></span>
    {#if picked.length >= 2}
      <label class="dim">Merge into
        <select data-testid="merge-into" bind:value={mergeInto}>
          {#each picked as id (id)}<option value={id}>{app.state.payees.find((p) => p.id === id)?.name}</option>{/each}
        </select>
      </label>
      <button data-testid="merge" class="primary" onclick={() => void merge()}>Merge {picked.length}</button>
    {/if}
    <button data-testid="pay-dupes" onclick={() => (findingDupes = !findingDupes)}>{findingDupes ? 'Close duplicates' : 'Find duplicates'}</button>
  </header>
  {#if findingDupes}
    <section class="dupes" data-testid="dupes">
      {#if dupeError}<p class="error" data-testid="dupes-error">{dupeError}</p>{/if}
      <p class="dim">Payees whose names look like one place: store numbers, order codes, the same words. Every one starts ticked; untick any that are not the same, pick the name to keep, and merge. Rows move to it and the other names become its aliases, in one undo step.</p>
      {#each groups.slice(0, showGroups) as g (g[0]!.id)}
        {@const lead = g[0]!.id}
        {@const target = targetOf(g)}
        {@const ticked = tickedOf(g)}
        <div class="group" data-testid={`dupe-group-${lead}`}>
          {#each g as p (p.id)}
            <label><input type="checkbox" data-testid={`dupe-pick-${p.id}`} checked={ticked.includes(p.id)} disabled={p.id === target}
              onchange={(e) => (unticked = e.currentTarget.checked ? unticked.filter((x) => x !== p.id) : [...unticked, p.id])} />
              {p.name} <span class="dim">({usage.get(p.id)?.count ?? 0})</span></label>
          {/each}
          <span class="actions">
            <label class="dim">Keep
              <select data-testid={`dupe-into-${lead}`} value={target} onchange={(e) => (into = { ...into, [lead]: e.currentTarget.value })}>
                {#each g as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
              </select>
            </label>
            <button class="primary" data-testid={`dupe-merge-${lead}`} disabled={ticked.length < 2} onclick={() => void mergeGroup(g)}>Merge {ticked.length - 1} into {nameOf(target)}</button>
            <button data-testid={`dupe-apart-${lead}`} title="Every payee in this group is a different place: never group or suggest any two of them together again" onclick={() => void keepApart(g)}>Keep apart</button>
            <button data-testid={`dupe-hide-${lead}`} title="Leave them be for this visit" onclick={() => (hidden = [...hidden, lead])}>Hide</button>
          </span>
        </div>
      {:else}
        <p class="dim" data-testid="dupes-none">No likely duplicates left.</p>
      {/each}
      {#if groups.length > showGroups}<button data-testid="dupes-more" onclick={() => (showGroups += SHOW_STEP)}>Show more ({groups.length - showGroups} left)</button>{/if}
    </section>
  {/if}
  {#if partError}<p class="error" data-testid="pay-error">{partError}</p>{/if}
  <table>
    <thead><tr><th></th><th>Payee</th><th class="money">Transactions</th><th>Last used</th><th>Also known as</th></tr></thead>
    <tbody>
      {#each rows as p (p.id)}
        {@const u = usage.get(p.id)}
        {@const others = apartFrom(p)}
        <tr data-testid={`pay-${p.id}`}>
          <td><input type="checkbox" data-testid={`pay-pick-${p.id}`} checked={picked.includes(p.id)} onchange={(e) => toggle(p.id, e.currentTarget.checked)} /></td>
          <td>
            {#if renaming === p.id}
              <input data-testid={`pay-rename-${p.id}`} bind:value={draft} use:focusOnMount
                onkeydown={(e) => { if (e.key === 'Enter') void commitRename(p.id, p.name); if (e.key === 'Escape') renaming = null; }}
                onblur={() => void commitRename(p.id, p.name)} />
            {:else}
              <button class="name" data-testid={`pay-name-${p.id}`} title="Rename" onclick={() => { renaming = p.id; draft = p.name; }}>{p.name}</button>
            {/if}
            {#if others.length}
              <div class="apart dim" data-testid={`pay-apart-${p.id}`}>Kept apart from
                {#each others as o (o.id)}<span class="pair">{o.name}<button class="part" data-testid={`pay-part-${p.id}-${o.id}`} title="Stop keeping them apart" aria-label={`Stop keeping ${p.name} and ${o.name} apart`} onclick={() => void part(p.id, o.id)}>×</button></span>{/each}
              </div>
            {/if}
          </td>
          <td class="money">{u?.count ?? 0}</td>
          <td class="dim date">{u?.last ?? ''}</td>
          <td class="dim">{p.aliases.join(', ')}</td>
        </tr>
      {/each}
    </tbody>
  </table>
</section>

<style>
  .payees { max-width: 1000px; margin: 0 auto; padding: 16px 24px; }
  header { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
  h2 { margin: 0; }
  .dim { color: var(--dim); }
  .spacer { flex: 1; }
  .primary { border-color: var(--blue); color: var(--blue); }
  select { font: inherit; color: var(--text); background: var(--bg2); border: 1px solid var(--line); border-radius: 4px; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; color: var(--dim); font-weight: 500; padding: 6px 8px; border-bottom: 1px solid var(--line); }
  th.money { text-align: right; }
  td { padding: 5px 8px; border-bottom: 1px solid var(--line); }
  td.money { text-align: right; font-family: var(--font-mono); }
  td.date { font-family: var(--font-mono); font-size: 0.9rem; }
  .name { border: none; padding: 0; text-align: left; }
  .name:hover { color: var(--blue); }
  .dupes { margin-bottom: 20px; }
  .error { color: var(--red); }
  .group { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; padding: 8px 0; border-bottom: 1px solid var(--line); }
  .group label { display: inline-flex; align-items: center; gap: 4px; }
  .actions { display: inline-flex; align-items: center; gap: 8px; margin-left: auto; }
  .apart { font-size: 0.85rem; display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; }
  .pair { display: inline-flex; align-items: center; gap: 2px; }
  .part { border: none; padding: 0 3px; color: var(--dim); line-height: 1; }
  .part:hover { color: var(--red); }
</style>
