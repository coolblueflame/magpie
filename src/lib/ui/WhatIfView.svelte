<!-- What If mode: a scenario's changes laid over the budget, against the baseline, for twelve months (docs/what-if.md). Nothing here writes to the budget. -->
<script lang="ts">
  import { nanoid } from 'nanoid';
  import { app } from '../state/app.svelte';
  import { formatCents, formatMoney, parseCents } from '../domain/money';
  import { monthLabel } from '../domain/month';
  import { visibleCategories } from '../domain/goals';
  import { RTA, type Cents } from '../domain/types';
  import {
    assumptions, balanceOf, changeProblem, firstNegative, negativeFrom, newNegatives, project, projectionInput, TOTAL,
    type Basis, type Change, type ProjectedMonth,
  } from '../domain/whatIf';
  import { navigate } from './router.svelte';
  import { sums } from './sums';
  import { toast } from './toast.svelte';
  import LineChart from './charts/LineChart.svelte';
  import WhatIfChange from './WhatIfChange.svelte';

  $effect(() => {
    const title = document.title;
    document.title = `What If · ${title}`;
    return () => { document.title = title; };
  });

  let basis = $state<Basis>('planned');
  let selectedId = $state<string | null>(null);
  let chartOf = $state(TOTAL);
  let onlyDifferent = $state(false);

  const scenarios = $derived(app.whatIf.scenarios);
  const scenario = $derived(scenarios.find((s) => s.id === selectedId) ?? scenarios[scenarios.length - 1]);
  const changes = $derived(scenario ? $state.snapshot(scenario.changes) : []);

  // The plain per-table snapshots, as the budget screen reads them.
  const real = $derived({
    accounts: app.accountsSnap, categories: app.categoriesSnap, assignments: app.assignmentsSnap,
    transactions: app.transactionsSnap, history: app.historySnap,
    currentMonth: app.currentMonth, cutoverMonth: app.state.settings.cutoverMonth,
  });
  const assumed = $derived(assumptions(real, app.groupsSnap));
  const months = $derived(assumed.months);
  const lastMonth = $derived(months[months.length - 1]!);
  const baseline = $derived(project(projectionInput(real, app.groupsSnap, basis, [], app.whatIf.income), months));
  const projected = $derived(changes.length ? project(projectionInput(real, app.groupsSnap, basis, changes, app.whatIf.income), months) : baseline);

  const groups = $derived(app.groupsSnap.filter((g) => !g.hidden).sort((a, b) => a.sortOrder - b.sortOrder));
  const visible = $derived(visibleCategories(app.categoriesSnap, app.groupsSnap));
  const categoriesOf = (groupId: string) => visible.filter((c) => c.groupId === groupId).sort((a, b) => a.sortOrder - b.sortOrder);
  const inOrder = $derived(groups.flatMap((g) => categoriesOf(g.id)));
  const ids = $derived(inOrder.map((c) => c.id));
  const nameOf = (id: string) => (id === TOTAL ? 'Total' : id === RTA ? 'Ready to Assign' : app.categoriesSnap.find((c) => c.id === id)?.name ?? 'Deleted category');

  const caused = $derived(newNegatives(baseline, projected, ids));
  const differs = (id: string) => projected.some((m, i) => balanceOf(m, id) !== balanceOf(baseline[i]!, id));
  const listedOf = (groupId: string) => categoriesOf(groupId).filter((c) => !onlyDifferent || differs(c.id));
  const firstNegativeText = (p: ProjectedMonth[]) => {
    const f = firstNegative(p, ids);
    if (!f) return null;
    const names = f.ids.map(nameOf);
    return { month: monthLabel(f.month), names: names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', '), all: names.join(', ') };
  };
  const baseNegative = $derived(firstNegativeText(baseline));
  const scenarioNegative = $derived(firstNegativeText(projected));

  const tone = (v: Cents) => (v < 0 ? 'neg' : v > 0 ? 'pos' : '');
  const signed = (v: Cents) => (v > 0 ? `+${formatMoney(v)}` : formatMoney(v));
  const pointsOf = (p: ProjectedMonth[], id: string) => p.map((m) => ({ month: m.month, value: balanceOf(m, id) }));
  const chartId = $derived(chartOf === TOTAL || chartOf === RTA || ids.includes(chartOf) ? chartOf : TOTAL);

  // ── editing ───────────────────────────────────────────────────────────────
  function freshName(): string {
    let n = scenarios.length + 1;
    while (scenarios.some((s) => s.name === `Scenario ${n}`)) n++;
    return `Scenario ${n}`;
  }
  async function newScenario(): Promise<string> {
    selectedId = await app.whatIf.create(freshName());
    return selectedId;
  }
  async function removeScenario() {
    const gone = scenario!;
    await app.whatIf.remove(gone.id);
    const entry = app.whatIf.undo.latest;
    toast.show(`Deleted ${gone.name}`, () => { if (entry) void app.whatIf.undo.undoEntry(entry.id); });
  }
  async function rename(input: HTMLInputElement) {
    const name = input.value.trim();
    if (name) await app.whatIf.update(scenario!.id, { name });
    else input.value = scenario!.name;
  }
  /** Adding a change with no scenario yet starts one. */
  async function addChange(kind: Change['kind']) {
    const id = scenario?.id ?? await newScenario();
    const now = app.whatIf.scenarios.find((s) => s.id === id)!.changes;
    const next = months[1]!;
    const categoryId = ids[0] ?? RTA;
    let change: Change;
    if (kind === 'budget') {
      const free = ids.find((c) => !now.some((x) => x.kind === 'budget' && x.categoryId === c)) ?? categoryId;
      change = { id: nanoid(), kind, categoryId: free };
    } else if (kind === 'once') change = { id: nanoid(), kind, direction: 'out', amount: 0, month: next, categoryId };
    else change = { id: nanoid(), kind, direction: 'out', amount: 0, start: next, categoryId };
    await app.whatIf.update(id, { changes: [...$state.snapshot(now), change] });
  }
  const income = $derived(app.whatIf.income ?? assumed.income);
  let badIncome = $state(false);
  // An undo replaces the text that was wrong.
  $effect(() => { void app.whatIf.income; badIncome = false; });
  /** An emptied box goes back to the average. */
  async function incomeTyped(input: HTMLInputElement) {
    const empty = !input.value.trim();
    const cents = empty ? null : parseCents(input.value);
    badIncome = !empty && (cents === null || cents < 0);
    if (badIncome) return;
    await app.whatIf.setIncome(cents);
    // The figure may be the one already held, and then nothing else redraws the box.
    input.value = formatCents(income);
  }
  const withChange = (c: Change) => changes.map((x) => (x.id === c.id ? c : x));
</script>

<div class="frame" aria-hidden="true"></div>
<section class="whatif" data-testid="whatif">
  <div class="banner" data-testid="whatif-banner" role="status">
    <strong>What If mode</strong>
    <span>These numbers are hypothetical. Nothing here changes your real budget.</span>
    <button data-testid="whatif-exit" onclick={() => navigate({ name: 'budget' })}>Exit to the real budget</button>
  </div>

  <div class="setup">
    <div class="panel">
      <div class="bar">
        <h2>Scenario</h2>
        {#if scenarios.length > 1}
          <select data-app-undo data-testid="scenario-pick" aria-label="Scenario" value={scenario?.id} onchange={(e) => (selectedId = e.currentTarget.value)}>
            {#each scenarios as s (s.id)}<option value={s.id}>{s.name}</option>{/each}
          </select>
        {/if}
        {#if scenario}
          <input data-testid="scenario-name" aria-label="Scenario name" value={scenario.name} onchange={(e) => void rename(e.currentTarget)}
            onkeydown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
          <button data-testid="scenario-delete" onclick={() => void removeScenario()}>Delete</button>
        {/if}
        <button data-testid="scenario-new" onclick={() => void newScenario()}>New scenario</button>
      </div>
      {#if changes.length}
        <ul class="changes">
          {#each changes as c (c.id)}
            <WhatIfChange change={c} problem={changeProblem(c, changes, real, app.groupsSnap)} {basis} {months} {groups} {categoriesOf} {nameOf}
              budgetOf={assumed.budgetOf} rangeOf={assumed.rangeOf} averageOf={assumed.averageOf}
              onPreview={(next) => app.whatIf.preview(scenario!.id, withChange(next))}
              onSave={(next) => void app.whatIf.update(scenario!.id, { changes: withChange(next) })}
              onRemove={() => void app.whatIf.update(scenario!.id, { changes: changes.filter((x) => x.id !== c.id) })} />
          {/each}
        </ul>
      {:else}
        <p class="dim" data-testid="whatif-empty">No changes yet, so the scenario is the same as the baseline. Add one to see its effect.</p>
      {/if}
      <div class="add">
        <button data-testid="add-once" onclick={() => void addChange('once')}>+ One-off purchase or income</button>
        <button data-testid="add-recurring" onclick={() => void addChange('recurring')}>+ Recurring change</button>
        <button data-testid="add-budget" disabled={!ids.length} onclick={() => void addChange('budget')}>+ Adjust a budget</button>
      </div>
    </div>

    <div class="panel" data-testid="whatif-assumptions">
      <h2>What the baseline assumes</h2>
      <div class="basis" role="radiogroup" aria-label="Future spending">
        <button role="radio" aria-checked={basis === 'planned'} class:on={basis === 'planned'} data-testid="basis-planned" onclick={() => (basis = 'planned')}>Planned budgets</button>
        <button role="radio" aria-checked={basis === 'average'} class:on={basis === 'average'} data-testid="basis-average" onclick={() => (basis = 'average')}>Average past spending</button>
      </div>
      <ul class="assumed">
        <li>Each category is budgeted its goal, or what you have already assigned to that month if that is more.</li>
        {#if basis === 'planned'}
          <li>Each category <b>spends exactly its budget</b>, so budgeting less means spending less.</li>
        {:else}
          <li>Each category <b>spends its average</b> of up to 12 past months, whatever its budget.</li>
        {/if}
        <li>
          Income is <input class="income" class:invalid={badIncome} data-testid="assumed-income" aria-label="Monthly income" inputmode="decimal" use:sums value={formatCents(income)}
            onchange={(e) => void incomeTyped(e.currentTarget)} onkeydown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} /> a month,
          {#if app.whatIf.income === null}
            your average over up to 12 past months. Type your own figure to change it.
          {:else}
            your own figure. Your average is {formatMoney(assumed.income)}.
            <button class="small" data-testid="income-average" onclick={() => void app.whatIf.setIncome(null)}>Use the average</button>
          {/if}
        </li>
        <li>{monthLabel(months[0]!)} counts what has already happened, plus the rest of these amounts.</li>
        {#if assumed.unplanned.length}
          <li class="warn" data-testid="unplanned" title={assumed.unplanned.map(nameOf).join(', ')}>
            {assumed.unplanned.length === 1 ? '1 category has' : `${assumed.unplanned.length} categories have`} no goal and nothing assigned ahead, so {assumed.unplanned.length === 1 ? 'its budget is' : 'their budgets are'} $0.
          </li>
        {/if}
        {#if assumed.uncategorised}
          <li class="warn" data-testid="assumed-uncategorised">
            {formatMoney(assumed.uncategorised)} is not categorised yet. It is in the total but counts toward no budget, so that spending may be counted twice until you review it.
          </li>
        {/if}
        <li>Only budget accounts are counted, not tracking accounts or loans.</li>
      </ul>
    </div>
  </div>

  <table class="summary" data-testid="whatif-summary">
    <thead><tr><th></th><th>Baseline</th><th>Scenario</th><th>Difference</th></tr></thead>
    <tbody>
      <tr>
        <th>First month anything goes negative</th>
        {#each [{ n: baseNegative, id: 'negative-baseline' }, { n: scenarioNegative, id: 'negative-scenario' }] as x (x.id)}
          <td data-testid={x.id}>{#if x.n}<b class="bad">{x.n.month}</b> <span class="dim" title={x.n.all}>{x.n.names}</span>{:else}Not in these 12 months{/if}</td>
        {/each}
        <td data-testid="negative-caused">
          {#each caused as c (c.id)}<div><b class="bad">{nameOf(c.id)}</b> from {monthLabel(c.month)}</div>{:else}<span class="dim">Nothing new goes negative</span>{/each}
        </td>
      </tr>
      {#each [TOTAL, RTA] as id (id)}
        {@const b = balanceOf(baseline[baseline.length - 1]!, id)}
        {@const s = balanceOf(projected[projected.length - 1]!, id)}
        <tr>
          <th>{nameOf(id)}, end of {monthLabel(lastMonth)}</th>
          <td><span class={`money ${tone(b)}`} data-testid={`end-baseline-${id}`}>{formatMoney(b)}</span></td>
          <td><span class={`money ${tone(s)}`} data-testid={`end-scenario-${id}`}>{formatMoney(s)}</span></td>
          <td><span class={`money ${tone(s - b)}`} data-testid={`end-difference-${id}`}>{signed(s - b)}</span></td>
        </tr>
      {/each}
    </tbody>
  </table>

  <div class="charthead">
    <label>Chart <select data-app-undo data-testid="whatif-chart-pick" value={chartId} onchange={(e) => (chartOf = e.currentTarget.value)}>
      <option value={TOTAL}>Total</option><option value={RTA}>Ready to Assign</option>
      {#each groups as g (g.id)}<optgroup label={g.name}>{#each categoriesOf(g.id) as c (c.id)}<option value={c.id}>{c.name}</option>{/each}</optgroup>{/each}
    </select></label>
  </div>
  <LineChart testid="whatif-chart" title={`${nameOf(chartId)} at month end`} series={[
    { name: 'Baseline', points: pointsOf(baseline, chartId), slot: 1 },
    ...(changes.length ? [{ name: 'Scenario', points: pointsOf(projected, chartId), slot: 2 as const, dashed: true }] : []),
  ]} />

  <div class="tablehead">
    <h2>Month by month</h2>
    <label class="toggle"><input type="checkbox" data-app-undo data-testid="only-different" bind:checked={onlyDifferent} /> Only categories the scenario changes</label>
    <span class="dim">Balances at each month's end. Where the scenario differs, the baseline is underneath.</span>
  </div>
  {#snippet row(id: string, title?: string)}
    {@const from = negativeFrom(projected, id)}
    <tr data-testid={`whatif-row-${id}`}>
      <th scope="row" {title}>{nameOf(id)}</th>
      {#each projected as m, i (m.month)}
        {@const s = balanceOf(m, id)}
        {@const b = balanceOf(baseline[i]!, id)}
        <td class:below={s < 0} class:first={m.month === from} class:changed={s !== b}>
          <span class={`money ${tone(s)}`} data-testid={`cell-${id}-${m.month}`}>{formatMoney(s)}</span>
          {#if s !== b}<span class="money was" data-testid={`was-${id}-${m.month}`} title="Baseline">{formatMoney(b)}</span>{/if}
        </td>
      {/each}
    </tr>
  {/snippet}
  <div class="scroll">
    <table class="months" data-testid="whatif-months">
      <thead><tr><th>Balance</th>{#each months as m (m)}<th class="money">{monthLabel(m)}</th>{/each}</tr></thead>
      <tbody>
        {@render row(TOTAL, 'Every budget account together')}
        {@render row(RTA, "As of each month's end: money already assigned to later months is not taken off yet")}
        {#each groups as g (g.id)}
          {@const cats = listedOf(g.id)}
          {#if cats.length}
            <tr class="group"><th colspan={months.length + 1}>{g.name}</th></tr>
            {#each cats as c (c.id)}{@render row(c.id)}{/each}
          {/if}
        {/each}
      </tbody>
    </table>
  </div>
</section>

<style>
  /* The mode is unmistakable: an amber frame round the window and a banner that stays while scrolling. */
  .frame { position: fixed; inset: 0; border: 3px solid var(--amber); pointer-events: none; z-index: 60; }
  .whatif { max-width: 1500px; margin: 0 auto; padding: 0 24px 24px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
  .banner { position: sticky; top: 0; z-index: 20; display: flex; align-items: center; flex-wrap: wrap; gap: 4px 14px; background: var(--amber); color: var(--bg0); padding: 8px 14px; border-radius: 0 0 8px 8px; }
  .banner strong { text-transform: uppercase; letter-spacing: 0.06em; }
  .banner button { margin-left: auto; color: var(--bg0); border-color: var(--bg0); font-weight: 600; }
  .setup { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 16px; align-items: start; }
  .panel { display: grid; gap: 10px; }
  h2 { margin: 0; font-size: 1.1rem; }
  .bar, .add, .basis, .charthead, .tablehead { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .bar input { flex: 1; min-width: 140px; max-width: 320px; }
  .changes { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
  .basis button.on { border-color: var(--blue); color: var(--blue); }
  .assumed { margin: 0; padding-left: 18px; color: var(--dim); font-size: 0.9rem; display: grid; gap: 3px; }
  .assumed b { color: var(--text); font-weight: 600; }
  .assumed .warn { color: var(--amber); }
  .income { width: 110px; text-align: right; font-family: var(--font-mono); padding: 2px 6px; }
  .income.invalid { outline: 1px solid var(--red); border-color: var(--red); }
  .small { font-size: 0.85rem; padding: 1px 8px; }
  .dim { color: var(--dim); }
  p { margin: 0; }
  .bad { color: var(--red); }
  select { font: inherit; color: var(--text); background: var(--bg2); border: 1px solid var(--line); border-radius: 4px; padding: 3px 6px; max-width: 260px; }
  .charthead label { color: var(--dim); display: flex; align-items: center; gap: 8px; }
  .charthead { margin-bottom: -8px; }
  .toggle { color: var(--dim); display: flex; align-items: center; gap: 4px; }
  table { border-collapse: collapse; width: 100%; }
  th, td { padding: 6px 8px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; }
  thead th { color: var(--dim); font-weight: 500; white-space: nowrap; }
  tbody th { font-weight: 500; }
  .months .money { text-align: right; }
  .months td { text-align: right; white-space: nowrap; font-size: 0.9rem; }
  .months td > .money { display: block; }
  .was { color: var(--dim); font-size: 0.8rem; }
  .below { background: color-mix(in srgb, var(--red) 10%, transparent); }
  .first { box-shadow: inset 2px 0 0 var(--red); }
  .group th { background: var(--bg1); color: var(--blue); font-weight: 600; }
  .scroll { overflow-x: auto; }
  /* The names stay put while the months scroll under them. */
  .months tr > th:first-child { position: sticky; left: 0; background: var(--bg0); z-index: 1; }
  .months .group > th:first-child { background: var(--bg1); }
  @media (max-width: 900px) { .setup { grid-template-columns: minmax(0, 1fr); } }
  @media (max-width: 640px) {
    .whatif { padding: 0 8px 16px; }
    .banner button { margin-left: 0; }
    .summary { font-size: 0.8rem; }
    .summary th, .summary td { padding: 6px 4px; }
  }
</style>
