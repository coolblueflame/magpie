<!-- A line's target: Ready to Assign, a category, or a transfer to another account. Typing filters the list by category, group or account name. -->
<script lang="ts">
  import { tick } from 'svelte';
  import { app } from '../state/app.svelte';
  import { RTA } from '../domain/types';
  import type { LineTarget } from '../domain/transactions';
  import { filterSections, type PickerOption, type PickerSection } from './pickerOptions';

  let { value, accountId, testid, mode = 'full', onChange }: {
    value: LineTarget; accountId: string; testid: string; mode?: 'full' | 'categories'; onChange: (t: LineTarget) => void;
  } = $props();

  const encode = (t: LineTarget): string =>
    t.type === 'category' ? (t.categoryId === RTA ? 'rta' : `cat:${t.categoryId}`) : t.type === 'transfer' ? `xfer:${t.accountId}` : '';
  function decode(v: string): LineTarget {
    if (!v) return { type: 'none' };
    if (v === 'rta') return { type: 'category', categoryId: RTA };
    if (v.startsWith('cat:')) return { type: 'category', categoryId: v.slice(4) };
    const acct = v.slice(5);
    // Re-picking the same transfer account keeps the far side's state.
    return value.type === 'transfer' && value.accountId === acct ? value : { type: 'transfer', accountId: acct };
  }
  const groups = $derived([...app.state.groups].filter((g) => !g.hidden).sort((a, b) => a.sortOrder - b.sortOrder));
  const cats = (gid: string) => app.state.categories.filter((c) => c.groupId === gid && !c.hidden).sort((a, b) => a.sortOrder - b.sortOrder);
  const accounts = $derived(app.state.accounts.filter((a) => !a.closed && a.id !== accountId).sort((a, b) => a.sortOrder - b.sortOrder));
  /** The current value kept as an option when it is not in the visible lists, so the picker never shows blank for a real value. */
  const fallback = $derived.by((): PickerOption | null => {
    if (value.type === 'category' && value.categoryId !== RTA) {
      const c = app.state.categories.find((x) => x.id === value.categoryId);
      const g = c && app.state.groups.find((x) => x.id === c.groupId);
      if (!c || c.hidden || !g || g.hidden) return { value: encode(value), label: `${c?.name ?? 'Unknown category'} (hidden)` };
    }
    if (value.type === 'transfer' && mode === 'full') {
      const a = app.state.accounts.find((x) => x.id === value.accountId);
      if (!a || a.closed || a.id === accountId) return { value: encode(value), label: `Transfer to ${a?.name ?? '?'} (closed)` };
    }
    return null;
  });
  const sections = $derived.by((): PickerSection[] => [
    { heading: '', options: [...(fallback ? [fallback] : []), { value: '', label: 'None' }, { value: 'rta', label: 'Ready to Assign' }] },
    ...groups.map((g) => ({ heading: g.name, options: cats(g.id).map((c) => ({ value: `cat:${c.id}`, label: c.name })) })),
    ...(mode === 'full' ? [{ heading: 'Transfer to', options: accounts.map((a) => ({ value: `xfer:${a.id}`, label: a.name })) }] : []),
  ]);
  /** What the closed picker reads: a category with its group after it, since names such as Miscellaneous repeat across groups. */
  const display = $derived.by((): string => {
    if (fallback) return fallback.label;
    if (value.type === 'transfer') return `Transfer to ${app.state.accounts.find((a) => a.id === value.accountId)?.name ?? '?'}`;
    if (value.type !== 'category') return '';
    if (value.categoryId === RTA) return 'Ready to Assign';
    const c = app.state.categories.find((x) => x.id === value.categoryId);
    const g = c && app.state.groups.find((x) => x.id === c.groupId);
    return c ? `${c.name} · ${g?.name ?? ''}` : '';
  });

  const listId = $props.id();
  let open = $state(false);
  let query = $state('');
  let active = $state(0);
  /** Typed in or moved through since opening: only then is Enter a pick rather than the form's own Enter. */
  let touched = false;
  let list: HTMLUListElement | undefined = $state();
  const shown = $derived(filterSections(sections, query));
  const flat = $derived(shown.flatMap((s) => s.options));

  function show() {
    open = true;
    query = '';
    touched = false;
    active = Math.max(0, flat.findIndex((o) => o.value === encode(value)));
    void reveal();
  }
  function close() { open = false; query = ''; }
  function choose(o: PickerOption) {
    close();
    if (o.value !== encode(value)) onChange(decode(o.value));
  }
  async function reveal() {
    await tick();
    list?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }
  function move(by: number) {
    if (!open) { show(); return; }
    touched = true;
    active = Math.min(Math.max(active + by, 0), flat.length - 1);
    void reveal();
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1); return; }
    if (!open) return;
    // Focus alone opens the list, so an Enter with nothing typed or moved is still the form's (save, confirm).
    if (e.key === 'Enter' && !touched) { close(); return; }
    // Otherwise, while the list is open, Enter and Escape belong to it, not to the form around it.
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      const o = flat[active];
      if (o) choose(o);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab' && query) {
      const o = flat[active];
      if (o) choose(o);
    }
  }
</script>

<span class="picker">
  <input data-testid={testid} data-value={encode(value)} role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
    aria-activedescendant={open && flat[active] ? `${listId}-${active}` : undefined} autocomplete="off" spellcheck="false"
    placeholder={open ? display || 'Type to filter' : 'Choose…'} title={display} value={open ? query : display}
    onfocus={show} onclick={() => { if (!open) show(); }} onblur={close} onkeydown={onKey}
    oninput={(e) => { query = e.currentTarget.value; active = 0; open = true; touched = true; }} />
  {#if open}
    <ul class="list" id={listId} role="listbox" bind:this={list}>
      {#each shown as s, si (si)}
        {#if s.heading}<li class="heading" role="presentation">{s.heading}</li>{/if}
        {#each s.options as o (o.value)}
          {@const i = flat.indexOf(o)}
          <!-- The input keeps focus and owns the keys (arrows, Enter), as a combobox does; options only take the pointer.
               A click on an option is kept from a <label> around the picker, which would pass it to the input and reopen the list. -->
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <li id={`${listId}-${i}`} role="option" data-value={o.value} aria-selected={i === active} class:current={o.value === encode(value)}
            onpointerdown={(e) => e.preventDefault()} onpointerenter={() => (active = i)}
            onclick={(e) => { e.preventDefault(); choose(o); }}>{o.label}</li>
        {/each}
      {:else}
        <li class="empty" role="presentation">Nothing matches.</li>
      {/each}
    </ul>
  {/if}
</span>

<style>
  .picker { position: relative; display: inline-block; max-width: 240px; width: 100%; min-width: 10em; }
  input { font: inherit; color: var(--text); background: var(--bg2); border: 1px solid var(--line); border-radius: 4px; padding: 3px 6px; width: 100%; text-overflow: ellipsis; }
  .list { position: absolute; z-index: 30; top: calc(100% + 2px); left: 0; min-width: 100%; width: max-content; max-width: 320px; max-height: 320px; overflow-y: auto;
    margin: 0; padding: 4px 0; list-style: none; background: var(--bg1); border: 1px solid var(--blue-deep); border-radius: 6px; box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35); }
  .heading { padding: 6px 10px 2px; color: var(--dim); font-size: 0.8rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
  [role='option'] { padding: 3px 10px 3px 18px; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  [role='option'][aria-selected='true'] { background: var(--blue-deep); color: #fff; }
  [role='option'].current { font-weight: 600; }
  .empty { padding: 4px 10px; color: var(--dim); }
</style>
