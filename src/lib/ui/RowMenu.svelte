<!-- A small "…" menu on a native <details>: a press anywhere outside it, or Escape, closes it. -->
<script lang="ts">
  let { testid, items }: { testid: string; items: { label: string; testid: string; run: () => void }[] } = $props();
  // The element's own `open` is the only state. A `bind:open` copy follows the `toggle` event,
  // which the browser fires a task later, so a key pressed right after opening would see it closed.
  let root: HTMLDetailsElement;

  /** Closes the menu when a press lands outside it; the press still reaches what it hit. */
  function onWindowPointerDown(e: PointerEvent) {
    if (root.open && !root.contains(e.target as Node)) root.open = false;
  }

  /** Escape closes an open menu. */
  function onWindowKeyDown(e: KeyboardEvent) {
    if (root.open && e.key === 'Escape') root.open = false;
  }
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onWindowKeyDown} />

<details class="menu" bind:this={root} data-testid={testid}>
  <summary aria-label="More">…</summary>
  <div class="items">
    {#each items as it (it.testid)}
      <button data-testid={it.testid} onclick={() => { root.open = false; it.run(); }}>{it.label}</button>
    {/each}
  </div>
</details>

<style>
  .menu { display: inline-block; position: relative; margin-left: 6px; }
  summary { list-style: none; cursor: pointer; color: var(--dim); padding: 0 6px; border-radius: 4px; opacity: 0.35; }
  :global(tr:hover) summary, .menu[open] summary { opacity: 1; }
  summary::-webkit-details-marker { display: none; }
  summary:hover { color: var(--blue); background: var(--bg2); }
  .items { position: absolute; left: 0; top: 100%; z-index: 10; display: grid; min-width: 150px;
    background: var(--bg2); border: 1px solid var(--line); border-radius: 6px; padding: 4px; }
  .items button { border: none; text-align: left; padding: 6px 10px; border-radius: 4px; }
  .items button:hover { background: var(--bg1); color: var(--blue); }
</style>
