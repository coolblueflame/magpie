<!-- A transaction's kept photos inside its editor: thumbnails, attach, remove, and a full-size viewer. -->
<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { app } from '../state/app.svelte';
  import { undoToast } from './toast.svelte';

  let { transactionId }: { transactionId: string } = $props();

  const photos = $derived(app.photosOf(transactionId));
  /** Per photo: an object URL of its JPEG, or why there is none yet. */
  let shown = $state<Record<string, { url: string } | { missing: 'not-synced' | 'unavailable' } | 'loading'>>({});
  let error = $state('');
  let busy = $state(false);
  let viewing = $state<string | null>(null);
  let dialog = $state<HTMLDialogElement>();
  let input = $state<HTMLInputElement>();

  let gone = false;
  const urlOf = (s: (typeof shown)[string] | undefined) => (s && typeof s === 'object' && 'url' in s ? s.url : undefined);
  async function load(id: string) {
    shown[id] = 'loading';
    const r = await app.photoData(id);
    if (gone) return;
    // Copied into a fresh ArrayBuffer: a Blob part must not be a view onto a shared buffer.
    shown[id] = r.ok ? { url: URL.createObjectURL(new Blob([new Uint8Array(r.data)], { type: 'image/jpeg' })) } : { missing: r.reason };
  }
  $effect(() => { for (const p of photos) if (!(p.id in shown)) void load(p.id); });
  // A photo that was missing may have arrived with the latest sync: try those again.
  // Only the sync time is a dependency: `shown` is read untracked, since load writes it.
  $effect(() => {
    if (!app.lastSyncAt) return;
    untrack(() => { for (const [id, s] of Object.entries(shown)) if (typeof s === 'object' && 'missing' in s) void load(id); });
  });
  onDestroy(() => { gone = true; for (const s of Object.values(shown)) { const u = urlOf(s); if (u) URL.revokeObjectURL(u); } });

  /** Converts each chosen file and keeps those that convert; the ones that do not are named. */
  async function attach(files: FileList | null) {
    if (!files?.length) return;
    busy = true;
    error = '';
    try {
      const { convertPhoto } = await import('../receipts/keepPhoto');
      const kept = [];
      const failed: string[] = [];
      for (const f of files) {
        try { kept.push(await convertPhoto(f)); } catch { failed.push(f.name); }
      }
      if (kept.length) {
        await app.attachPhotos(transactionId, kept);
        undoToast(kept.length === 1 ? 'Attached a photo' : `Attached ${kept.length} photos`);
      }
      if (failed.length) error = `Could not read ${failed.join(', ')} as a picture.`;
    } finally {
      busy = false;
      if (input) input.value = '';
    }
  }

  async function remove(id: string) {
    if (viewing === id) dialog?.close();
    await app.removePhoto(id);
    // Undo brings the row back without an entry here, so it loads afresh.
    const u = urlOf(shown[id]);
    if (u) URL.revokeObjectURL(u);
    delete shown[id];
    undoToast('Removed a photo');
  }

  function view(id: string) {
    viewing = id;
    dialog?.showModal();
  }
  const viewed = $derived(viewing ? shown[viewing] : undefined);
</script>

<div class="photos" data-testid="photos">
  <span class="label">Photos</span>
  {#each photos as p (p.id)}
    {@const s = shown[p.id]}
    <span class="photo">
      {#if s && typeof s === 'object' && 'url' in s}
        <button type="button" class="thumb" data-testid={`photo-thumb-${p.id}`} title="View" onclick={() => view(p.id)}><img src={s.url} alt="Receipt" /></button>
      {:else if s && typeof s === 'object'}
        <button type="button" class="missing" data-testid={`photo-missing-${p.id}`} title="Try again" onclick={() => void load(p.id)}>{s.missing === 'not-synced' ? 'Not synced yet' : "Can't load this photo"}</button>
      {:else}
        <span class="missing">Loading…</span>
      {/if}
      <button type="button" class="remove" data-testid={`photo-remove-${p.id}`} title="Remove this photo" onclick={() => void remove(p.id)}>×</button>
    </span>
  {/each}
  <label class="attach">
    <input bind:this={input} type="file" data-testid="photo-attach" accept="image/*,.heic,.heif" multiple disabled={busy}
      onchange={(e) => void attach(e.currentTarget.files)} />
    <span>{busy ? 'Attaching…' : 'Attach photo'}</span>
  </label>
  {#if error}<p class="error" data-testid="photo-error">{error}</p>{/if}
  <dialog bind:this={dialog} data-testid="photo-viewer" onclose={() => (viewing = null)}>
    {#if viewed && typeof viewed === 'object' && 'url' in viewed}<img src={viewed.url} alt="Receipt" />{/if}
    <button type="button" data-testid="photo-viewer-close" onclick={() => dialog?.close()}>Close</button>
  </dialog>
</div>

<style>
  .photos { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; }
  .label { color: var(--dim); }
  .photo { position: relative; display: inline-flex; }
  .thumb { padding: 0; border: 1px solid var(--line); border-radius: 4px; background: none; cursor: zoom-in; }
  .thumb img { display: block; height: 72px; width: auto; border-radius: 3px; }
  .missing { display: inline-flex; align-items: center; height: 72px; padding: 0 10px; border: 1px dashed var(--line); border-radius: 4px; background: none; color: var(--dim); font-size: 0.85rem; }
  button.missing { cursor: pointer; }
  .remove { position: absolute; top: -6px; right: -6px; width: 20px; height: 20px; padding: 0; border-radius: 50%; line-height: 1; }
  .attach { display: inline-flex; align-items: center; cursor: pointer; }
  .attach input { position: absolute; width: 1px; height: 1px; opacity: 0; }
  .attach span { padding: 4px 10px; border: 1px solid var(--line); border-radius: 4px; }
  .attach:focus-within span { outline: 2px solid var(--blue); }
  .error { flex-basis: 100%; margin: 0; color: var(--red); }
  dialog { max-width: 92vw; max-height: 92vh; padding: 8px; border: 1px solid var(--line); background: var(--bg1); color: inherit; }
  dialog::backdrop { background: rgb(0 0 0 / 0.6); }
  dialog img { display: block; max-width: calc(92vw - 20px); max-height: calc(92vh - 60px); margin-bottom: 8px; }
</style>
