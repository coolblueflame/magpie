<!-- The budget screen: one month, groups and categories, Ready to Assign, goals, fill, move, stats (spec §6). -->
<script lang="ts">
  import { app } from '../state/app.svelte';
  import { undoStack } from '../state/undo.svelte';
  import { toast, undoToast } from './toast.svelte';
  import { computeBudget } from '../domain/budget';
  import { fillPatches, suggestGoal, visibleCategories as visibleOf } from '../domain/goals';
  import { categoryStats } from '../domain/stats';
  import { formatMoney } from '../domain/money';
  import { addMonths, monthLabel } from '../domain/month';
  import { RTA, type Category, type CategoryGroup, type Cents, type MonthKey } from '../domain/types';
  import { navigate, router } from './router.svelte';
  import { focusOnMount } from './focusOnMount';
  import MoneyCell from './MoneyCell.svelte';
  import MovePopover from './MovePopover.svelte';
  import RowMenu from './RowMenu.svelte';

  const month = $derived<MonthKey>(
    router.current.name === 'budget' && router.current.month ? router.current.month : app.currentMonth,
  );
  // Snapshot first: computeBudget scans every row, and proxy reads at that scale are slow (PB §2.13).
  const budget = $derived(computeBudget({
    accounts: app.accountsSnap, categories: app.categoriesSnap, assignments: app.assignmentsSnap,
    transactions: app.transactionsSnap, history: app.historySnap,
    currentMonth: app.currentMonth, cutoverMonth: app.state.settings.cutoverMonth,
  }, month));

  let showHidden = $state(false);
  let showStats = $state(true);
  const groups = $derived([...app.state.groups].filter((g) => showHidden || !g.hidden).sort((a, b) => a.sortOrder - b.sortOrder));
  const monthTotals = $derived.by(() => {
    let assigned = 0, spent = 0;
    for (const r of budget.rows.values()) { assigned += r.assigned; if (r.activity < 0) spent -= r.activity; }
    return { assigned, spent };
  });
  const visibleCategories = $derived(visibleOf(app.state.categories, app.state.groups));
  /** Months before the cutover show YNAB's numbers (spec §4.1) and take no edits. */
  const cutover = $derived(app.state.settings.cutoverMonth);
  const readOnly = $derived(!!cutover && month < cutover!);
  const categoriesOf = (groupId: string) =>
    app.state.categories.filter((c) => c.groupId === groupId && (showHidden || !c.hidden)).sort((a, b) => a.sortOrder - b.sortOrder);
  const groupTotals = (groupId: string) => categoriesOf(groupId).reduce((t, c) => {
    const r = budget.rows.get(c.id);
    return { assigned: t.assigned + (r?.assigned ?? 0), activity: t.activity + (r?.activity ?? 0), available: t.available + (r?.available ?? 0) };
  }, { assigned: 0, activity: 0, available: 0 });

  // Goal suggestions come from assignment history; only categories with no goal get one.
  const assignedByCategory = $derived.by(() => {
    const m = new Map<string, Map<MonthKey, Cents>>();
    for (const a of app.state.assignments) {
      let byMonth = m.get(a.categoryId);
      if (!byMonth) { byMonth = new Map(); m.set(a.categoryId, byMonth); }
      byMonth.set(a.month, a.amount);
    }
    return m;
  });
  const suggestionFor = (c: Category): Cents | null => (c.goal === 0 ? suggestGoal(assignedByCategory.get(c.id), app.currentMonth) : null);
  const suggestions = $derived(visibleCategories
    .map((c) => ({ categoryId: c.id, goal: suggestionFor(c) }))
    .filter((s): s is { categoryId: string; goal: Cents } => s.goal !== null));

  const fill = $derived(fillPatches(app.state.categories, app.state.groups, app.assignedOf(month), month));
  let fillArmed = $state(false);
  let fillTimer: ReturnType<typeof setTimeout> | undefined;
  async function fillAll() {
    if (!fillArmed) {
      fillArmed = true;
      fillTimer = setTimeout(() => (fillArmed = false), 5000);
      return;
    }
    clearTimeout(fillTimer);
    fillArmed = false;
    const total = await app.fillAllGoals(month);
    undoToast(`Filled all goals, ${formatMoney(total)}`);
  }
  async function fillOne(c: Category) {
    await app.fillGoal(c.id, month);
    undoToast(`Filled ${c.name}`);
  }

  let move = $state<{ from: string; fromName: string; amount: Cents } | null>(null);
  async function doMove(to: string, amount: Cents) {
    const m = move!;
    move = null;
    await app.moveMoney(m.from, to, month, amount);
    undoToast(`Moved ${formatMoney(amount)}`);
  }

  let renaming = $state<string | null>(null);
  let renameDraft = $state('');
  function startRename(id: string, name: string) { renaming = id; renameDraft = name; }
  async function commitRename(kind: 'category' | 'group', id: string, old: string) {
    if (renaming !== id) return;
    renaming = null;
    const name = renameDraft.trim();
    if (!name || name === old) return;
    await (kind === 'category' ? app.renameCategory(id, name) : app.renameGroup(id, name));
    undoToast(`Renamed ${old}`);
  }

  /** A group id to add a category into, or 'group' to add a new group. */
  let addingIn = $state<string | null>(null);
  let addDraft = $state('');
  async function commitAdd() {
    const target = addingIn;
    const name = addDraft.trim();
    addingIn = null;
    addDraft = '';
    if (!target || !name) return;
    await (target === 'group' ? app.addGroup(name) : app.addCategory(target, name));
    undoToast(`Added ${name}`);
  }

  async function commitAssigned(c: Category, cents: Cents) {
    await app.setAssigned(c.id, month, cents);
    undoToast(`Assigned ${c.name}`);
  }
  async function commitGoal(c: Category, cents: Cents) {
    await app.setGoal(c.id, cents);
    undoToast(`Goal for ${c.name}`);
  }
  async function adoptAll() {
    await app.setGoals(suggestions);
    undoToast(`Adopted ${suggestions.length} suggested goals`);
  }

  const stats = (id: string) => categoryStats(budget.activityByCategory.get(id), app.currentMonth);
  const fmtAvg = (v: Cents | null) => (v === null ? '–' : formatMoney(v));
  const tone = (cents: number) => (cents < 0 ? 'neg' : cents > 0 ? 'pos' : '');
  const categoryItems = (c: Category) => [
    { label: 'Rename', testid: `menu-${c.id}-rename`, run: () => startRename(c.id, c.name) },
    { label: 'Move up', testid: `menu-${c.id}-up`, run: () => void app.moveCategory(c.id, -1) },
    { label: 'Move down', testid: `menu-${c.id}-down`, run: () => void app.moveCategory(c.id, 1) },
    { label: c.hidden ? 'Unhide' : 'Hide', testid: `menu-${c.id}-hide`, run: () => void app.setCategoryHidden(c.id, !c.hidden) },
    { label: c.keepPhotos ? 'Stop keeping receipt photos' : 'Keep receipt photos', testid: `menu-${c.id}-keep`, run: () => void app.setKeepPhotos(c.id, !c.keepPhotos) },
  ];
  const groupItems = (g: CategoryGroup) => [
    { label: 'Add category', testid: `menu-${g.id}-add`, run: () => { addingIn = g.id; addDraft = ''; } },
    { label: 'Rename', testid: `menu-${g.id}-rename`, run: () => startRename(g.id, g.name) },
    { label: 'Move up', testid: `menu-${g.id}-up`, run: () => void app.moveGroup(g.id, -1) },
    { label: 'Move down', testid: `menu-${g.id}-down`, run: () => void app.moveGroup(g.id, 1) },
    { label: g.hidden ? 'Unhide' : 'Hide', testid: `menu-${g.id}-hide`, run: () => void app.setGroupHidden(g.id, !g.hidden) },
  ];
</script>

<section class="budget">
  <header>
    <button data-testid="month-prev" onclick={() => navigate({ name: 'budget', month: addMonths(month, -1) })}>‹</button>
    <h2 data-testid="month-label">{monthLabel(month)}</h2>
    <button data-testid="month-next" onclick={() => navigate({ name: 'budget', month: addMonths(month, 1) })}>›</button>
    <div class="rta">
      {#if budget.rta === 0 && !readOnly}<span class="moon" data-testid="moon" title="Every dollar has a job">to the moon</span>{/if}
      <span class="label">Ready to Assign</span>
      {#if readOnly}
        <span class={`rtaval money ${tone(budget.rta)}`} data-testid="rta">{formatMoney(budget.rta)}</span>
      {:else}
        <button class={`rtaval money ${tone(budget.rta)}`} data-testid="rta" title="Assign from Ready to Assign"
          onclick={() => (move = { from: RTA, fromName: 'Ready to Assign', amount: 0 })}>{formatMoney(budget.rta)}</button>
      {/if}
      {#if budget.uncategorised !== 0}
        <span class="chip" data-testid="uncategorised">Uncategorised {formatMoney(budget.uncategorised)}</span>
      {/if}
      {#if move?.from === RTA}
        <MovePopover from={RTA} fromName="Ready to Assign" amount={0} {groups} categories={visibleCategories} onMove={doMove} onClose={() => (move = null)} />
      {/if}
    </div>
  </header>
  <p class="summary" data-testid="month-summary">
    Income <b class="money">{formatMoney(budget.income)}</b> · Assigned <b class="money">{formatMoney(monthTotals.assigned)}</b> · Spent <b class="money">{formatMoney(monthTotals.spent)}</b>
  </p>
  <div class="toolbar">
    <label class="toggle"><input type="checkbox" data-testid="show-hidden" bind:checked={showHidden} /> Show hidden</label>
    <label class="toggle stats-toggle"><input type="checkbox" data-testid="show-stats" bind:checked={showStats} /> Show stats</label>
    {#if addingIn === 'group'}
      <input data-testid="new-group" placeholder="Group name" bind:value={addDraft} use:focusOnMount
        onkeydown={(e) => { if (e.key === 'Enter') void commitAdd(); if (e.key === 'Escape') addingIn = null; }} onblur={() => void commitAdd()} />
    {:else}
      <button data-testid="add-group" onclick={() => { addingIn = 'group'; addDraft = ''; }}>Add group</button>
    {/if}
    <span class="spacer"></span>
    {#if readOnly}
      <span class="note" data-testid="history-note">Before {monthLabel(cutover!)}: YNAB's numbers, read-only.</span>
    {:else}
      {#if suggestions.length}
        <button data-testid="adopt-suggestions" onclick={() => void adoptAll()}>Use {suggestions.length} suggested goals</button>
      {/if}
      <button data-testid="fill-all" class:armed={fillArmed} disabled={fill.total === 0} onclick={() => void fillAll()} onblur={() => (fillArmed = false)}>
        {fillArmed ? `Take ${formatMoney(fill.total)} from Ready to Assign?` : `Fill all goals · ${formatMoney(fill.total)}`}
      </button>
    {/if}
  </div>
  <table>
    <thead>
      <tr>
        <th>Category</th><th class="money goal">Goal</th><th class="money">Assigned</th><th class="money act">Activity</th><th class="money">Available</th>
        {#if showStats}<th class="money stat">Avg (all)</th><th class="money stat">Avg (12 mo)</th><th class="money stat">Last month</th><th class="money stat" title="Every transaction on the category, ever, with money back in netted against spending. Assigning money doesn't count.">Lifetime</th>{/if}
      </tr>
    </thead>
    <tbody>
      {#each groups as g (g.id)}
        {@const t = groupTotals(g.id)}
        <tr class="group" class:hidden={g.hidden} data-testid={`group-${g.id}`}>
          <td>
            {#if renaming === g.id}
              <input data-testid={`rename-input-${g.id}`} bind:value={renameDraft} use:focusOnMount
                onkeydown={(e) => { if (e.key === 'Enter') void commitRename('group', g.id, g.name); if (e.key === 'Escape') renaming = null; }}
                onblur={() => void commitRename('group', g.id, g.name)} />
            {:else}
              {g.name}<RowMenu testid={`menu-${g.id}`} items={groupItems(g)} />
            {/if}
          </td>
          <td class="goal"></td>
          <td class="money" data-testid={`group-assigned-${g.id}`}>{formatMoney(t.assigned)}</td>
          <td class={`money act ${tone(t.activity)}`} data-testid={`group-activity-${g.id}`}>{formatMoney(t.activity)}</td>
          <td class={`money ${tone(t.available)}`} data-testid={`group-available-${g.id}`}>{formatMoney(t.available)}</td>
          {#if showStats}<td class="stat"></td><td class="stat"></td><td class="stat"></td><td class="stat"></td>{/if}
        </tr>
        {#if addingIn === g.id}
          <tr><td colspan={showStats ? 9 : 5}>
            <input data-testid={`new-category-${g.id}`} placeholder="Category name" bind:value={addDraft} use:focusOnMount
              onkeydown={(e) => { if (e.key === 'Enter') void commitAdd(); if (e.key === 'Escape') addingIn = null; }} onblur={() => void commitAdd()} />
          </td></tr>
        {/if}
        {#each categoriesOf(g.id) as c (c.id)}
          {@const row = budget.rows.get(c.id)}
          {@const assigned = row?.assigned ?? 0}
          {@const available = row?.available ?? 0}
          {@const sugg = suggestionFor(c)}
          {@const s = showStats ? stats(c.id) : null}
          <tr class:hidden={c.hidden} data-testid={`cat-row-${c.id}`}>
            <td>
              {#if renaming === c.id}
                <input data-testid={`rename-input-${c.id}`} bind:value={renameDraft} use:focusOnMount
                  onkeydown={(e) => { if (e.key === 'Enter') void commitRename('category', c.id, c.name); if (e.key === 'Escape') renaming = null; }}
                  onblur={() => void commitRename('category', c.id, c.name)} />
              {:else}
                <button class="catname" data-testid={`cat-open-${c.id}`} title="Show its transactions" onclick={() => navigate({ name: 'category', id: c.id, month })}>{c.name}</button><RowMenu testid={`menu-${c.id}`} items={categoryItems(c)} />
              {/if}
            </td>
            <td class="money goal"><div class="wrap">
              {#if sugg !== null && !readOnly}
                <button class="suggest" data-testid={`suggest-${c.id}`} title={`Use ${formatMoney(sugg)} as the goal`} onclick={() => void commitGoal(c, sugg)}>{formatMoney(sugg)}?</button>
              {/if}
              <MoneyCell value={c.goal} testid={`goal-${c.id}`} inputTestid={`goal-input-${c.id}`} onCommit={(v) => commitGoal(c, v)} />
            </div></td>
            <td class="money"><div class="wrap">
              {#if readOnly}
                <span class="money" data-testid={`assigned-${c.id}`}>{formatMoney(assigned)}</span>
              {:else}
                {#if c.goal > assigned}
                  <button class="fill" data-testid={`fill-${c.id}`} title="Fill to goal" onclick={() => void fillOne(c)}>↑</button>
                {/if}
                <MoneyCell value={assigned} testid={`assigned-${c.id}`} inputTestid={`assigned-input-${c.id}`} onCommit={(v) => commitAssigned(c, v)} />
              {/if}
            </div></td>
            <td class={`money act ${tone(row?.activity ?? 0)}`} data-testid={`activity-${c.id}`}>{formatMoney(row?.activity ?? 0)}</td>
            <td class="money availcell">
              {#if readOnly}
                <span class={`money ${tone(available)}`} data-testid={`available-${c.id}`}>{formatMoney(available)}</span>
              {:else}
                <button class={`cell money ${tone(available)}`} data-testid={`available-${c.id}`} title="Move money"
                  onclick={() => (move = { from: c.id, fromName: c.name, amount: available })}>{formatMoney(available)}</button>
                {#if move?.from === c.id}
                  <MovePopover from={c.id} fromName={c.name} amount={available} {groups} categories={visibleCategories} onMove={doMove} onClose={() => (move = null)} />
                {/if}
              {/if}
            </td>
            {#if s}
              <td class={`money stat ${tone(s.allTimeAvg ?? 0)}`} data-testid={`avg-all-${c.id}`}>{fmtAvg(s.allTimeAvg)}</td>
              <td class={`money stat ${tone(s.trailing12Avg ?? 0)}`} data-testid={`avg-12-${c.id}`}>{fmtAvg(s.trailing12Avg)}</td>
              <td class={`money stat ${tone(s.lastMonth)}`} data-testid={`last-${c.id}`}>{formatMoney(s.lastMonth)}</td>
              <td class={`money stat ${tone(s.lifetime)}`} data-testid={`lifetime-${c.id}`}>{formatMoney(s.lifetime)}</td>
            {/if}
          </tr>
        {/each}
      {/each}
    </tbody>
  </table>
</section>

<style>
  .budget { max-width: 1200px; margin: 0 auto; padding: 16px 24px; }
  /* Reads as the plain name; a hover says it opens the category's transactions. */
  .catname { font: inherit; color: inherit; background: none; border: none; padding: 0; cursor: pointer; text-align: left; }
  .catname:hover { text-decoration: underline; color: var(--blue); }
  header { display: flex; align-items: center; gap: 12px; margin-bottom: 8px; }
  h2 { margin: 0; min-width: 120px; text-align: center; }
  .rta { margin-left: auto; display: flex; align-items: baseline; gap: 10px; position: relative; }
  .rta .label { color: var(--dim); }
  .rtaval { border: none; padding: 0; font-size: 1.4rem; }
  .rtaval:hover { color: var(--blue); }
  .chip { background: var(--bg2); border: 1px solid var(--amber); color: var(--amber); border-radius: 999px; padding: 2px 10px; font-size: 0.85rem; }
  .summary { margin: -4px 0 8px; color: var(--dim); font-size: 0.9rem; }
  .summary b { color: var(--text); font-weight: 500; }
  .moon { color: var(--teal); font-size: 0.85rem; letter-spacing: 0.06em; text-transform: uppercase; animation: rise 600ms ease-out; }
  @keyframes rise { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
  @media (prefers-reduced-motion: reduce) { .moon { animation: none; } }
  .toolbar { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; font-size: 0.9rem; }
  .toolbar .spacer { flex: 1; }
  .toggle { color: var(--dim); display: flex; align-items: center; gap: 4px; }
  .note { color: var(--amber); }
  button.armed { border-color: var(--red); color: var(--red); }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; color: var(--dim); font-weight: 500; padding: 6px 8px; border-bottom: 1px solid var(--line); white-space: nowrap; }
  th.money { text-align: right; }
  td { padding: 6px 8px; border-bottom: 1px solid var(--line); }
  td.money { text-align: right; }
  td.stat, th.stat { color: var(--dim); font-size: 0.9rem; }
  tr.group td { background: var(--bg1); color: var(--blue); font-weight: 600; padding-top: 12px; }
  tr.hidden td { color: var(--dim); font-style: italic; }
  .wrap { display: flex; justify-content: flex-end; align-items: center; gap: 6px; }
  .cell { border: none; padding: 0; font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
  .cell:hover { color: var(--blue); }
  .availcell { position: relative; }
  .suggest { border: 1px dashed var(--line); color: var(--dim); font-family: var(--font-mono); font-size: 0.85rem; padding: 0 6px; }
  .suggest:hover { color: var(--blue); border-color: var(--blue); }
  .fill { border: none; color: var(--dim); padding: 0 4px; }
  .fill:hover { color: var(--teal); }
  input { font-family: var(--font-sans); }
  /* A phone keeps what is acted on there: the name, what is assigned and what is available. Goals,
     activity and the stats stay on the wider screen. */
  @media (max-width: 640px) {
    .budget { padding: 10px 8px; }
    header { flex-wrap: wrap; }
    h2 { min-width: 0; }
    .rta { margin-left: 0; flex-basis: 100%; flex-wrap: wrap; }
    .rta .label { white-space: nowrap; }
    .toolbar { flex-wrap: wrap; }
    .goal, .act, .stat, .stats-toggle { display: none; }
    td, th { padding: 6px 4px; }
  }
</style>
