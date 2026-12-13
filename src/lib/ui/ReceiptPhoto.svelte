<!-- A receipt photo to check fields against: fitted to the pane, with zoom (buttons or wheel, toward the pointer), drag to pan, and a quarter turn. -->
<script lang="ts">
  let { src }: { src: string } = $props();

  let pane: HTMLDivElement | undefined = $state();
  let natural = $state({ width: 0, height: 0 });
  /** Scale relative to fitting the pane, offset of the photo's centre from the pane's, and turn in degrees. */
  let zoom = $state(1);
  let offset = $state({ x: 0, y: 0 });
  let turn = $state(0);

  /** The scale at which the whole photo, as turned, fits the pane. */
  const fit = $derived.by(() => {
    if (!pane || !natural.width) return 1;
    const sideways = turn % 180 !== 0;
    const w = sideways ? natural.height : natural.width, h = sideways ? natural.width : natural.height;
    return Math.min(pane.clientWidth / w, pane.clientHeight / h);
  });

  function reset() { zoom = 1; offset = { x: 0, y: 0 }; }
  $effect(() => { void src; reset(); turn = 0; });

  /** Zoom by `factor`, keeping the point under (px, py) from the pane's centre where it is. */
  function zoomBy(factor: number, px = 0, py = 0) {
    const next = Math.min(12, Math.max(1, zoom * factor));
    const k = next / zoom;
    offset = { x: px - (px - offset.x) * k, y: py - (py - offset.y) * k };
    zoom = next;
    if (zoom === 1) offset = { x: 0, y: 0 };
  }
  function onWheel(e: WheelEvent) {
    e.preventDefault();
    const r = pane!.getBoundingClientRect();
    zoomBy(e.deltaY < 0 ? 1.25 : 0.8, e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2);
  }

  // Added by hand so it is not passive: preventDefault keeps the page from scrolling while zooming.
  $effect(() => { const p = pane; if (!p) return; p.addEventListener('wheel', onWheel, { passive: false }); return () => p.removeEventListener('wheel', onWheel); });

  let drag: { x: number; y: number; ox: number; oy: number } | null = null;
  function onDown(e: PointerEvent) {
    drag = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function onMove(e: PointerEvent) {
    if (drag) offset = { x: drag.ox + e.clientX - drag.x, y: drag.oy + e.clientY - drag.y };
  }
</script>

<div class="photo" data-testid="qa-photo">
  <div class="tools">
    <button type="button" title="Zoom in" onclick={() => zoomBy(1.5)}>+</button>
    <button type="button" title="Zoom out" onclick={() => zoomBy(1 / 1.5)}>−</button>
    <button type="button" title="Fit the photo" onclick={reset}>Fit</button>
    <button type="button" title="Turn a quarter" onclick={() => { turn = (turn + 90) % 360; reset(); }}>Turn</button>
  </div>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="pane" bind:this={pane} onpointerdown={onDown} onpointermove={onMove} onpointerup={() => (drag = null)}>
    <img {src} alt="Receipt" draggable="false"
      onload={(e) => { const img = e.currentTarget as HTMLImageElement; natural = { width: img.naturalWidth, height: img.naturalHeight }; }}
      style:width={`${natural.width}px`}
      style:transform={`translate(-50%, -50%) translate(${offset.x}px, ${offset.y}px) rotate(${turn}deg) scale(${fit * zoom})`} />
  </div>
</div>

<style>
  .photo { display: flex; flex-direction: column; gap: 6px; height: 100%; }
  .tools { display: flex; gap: 6px; }
  .pane { position: relative; flex: 1; min-height: 300px; overflow: hidden; background: var(--bg0); border: 1px solid var(--line); border-radius: 6px; cursor: grab; touch-action: none; }
  .pane:active { cursor: grabbing; }
  img { position: absolute; left: 50%; top: 50%; max-width: none; user-select: none; }
</style>
