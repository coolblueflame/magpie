<!-- The receipt inbox, made for a phone: take or choose photos; they sync to the data repo and wait for quick add on the computer. -->
<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { app } from '../state/app.svelte';
  import { undoToast } from './toast.svelte';

  /** Newest first, as a phone's photo roll is. */
  const photos = $derived([...app.inboxPhotos].reverse());
  /** Per photo: an object URL of its JPEG, or why there is none yet. */
  let shown = $state<Record<string, { url: string } | { missing: 'not-synced' | 'unavailable' } | 'loading'>>({});
  let busy = $state(false);
  let error = $state('');
  let take = $state<HTMLInputElement>();
  let choose = $state<HTMLInputElement>();

  let gone = false;
  const urlOf = (s: (typeof shown)[string] | undefined) => (s && typeof s === 'object' && 'url' in s ? s.url : undefined);
  async function load(id: string) {
    shown[id] = 'loading';
    const r = await app.photoData(id);
    // The screen closed, or the photo left the list while its picture was on the way.
    if (gone || !photos.some((p) => p.id === id)) { delete shown[id]; return; }
    // Copied into a fresh ArrayBuffer: a Blob part must not be a view onto a shared buffer.
    shown[id] = r.ok ? { url: URL.createObjectURL(new Blob([new Uint8Array(r.data)], { type: 'image/jpeg' })) } : { missing: r.reason };
  }
  // A photo brought back by undo, or arrived by sync, has no entry yet and loads here. One that
  // left the list (quick add took it, or it was removed on another device) lets its picture go.
  $effect(() => {
    const here = new Set(photos.map((p) => p.id));
    for (const p of photos) if (!untrack(() => p.id in shown)) void load(p.id);
    untrack(() => {
      for (const id of Object.keys(shown)) {
        if (here.has(id)) continue;
        const u = urlOf(shown[id]);
        if (u) URL.revokeObjectURL(u);
        delete shown[id];
      }
    });
  });
  // A picture not synced yet may have arrived with any sync since: each finished sync tries again,
  // one at a time. One that could not be fetched waits for the screen to open again.
  $effect(() => {
    if (!app.lastSyncAt) return;
    const waiting = untrack(() => Object.entries(shown).filter(([, s]) => typeof s === 'object' && 'missing' in s && s.missing === 'not-synced').map(([id]) => id));
    void (async () => { for (const id of waiting) await load(id); })();
  });
  onDestroy(() => { gone = true; for (const s of Object.values(shown)) { const u = urlOf(s); if (u) URL.revokeObjectURL(u); } });

  /** Converts each chosen file as an attached photo is converted; the ones that are not pictures are named. */
  async function add(files: FileList | null) {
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
        await app.addInboxPhotos(kept);
        undoToast(kept.length === 1 ? 'Added a photo to the inbox' : `Added ${kept.length} photos to the inbox`);
      }
      if (failed.length) error = `Could not read ${failed.join(', ')} as a picture.`;
    } finally {
      busy = false;
      if (take) take.value = '';
      if (choose) choose.value = '';
    }
  }

  async function remove(id: string) {
    await app.removeInboxPhoto(id);
    const u = urlOf(shown[id]);
    if (u) URL.revokeObjectURL(u);
    delete shown[id];
    undoToast('Removed a photo from the inbox');
  }
</script>

<section class="inbox">
  <h2>Receipt inbox</h2>
  <p class="dim">Photos taken here wait for quick add on the computer, which reads each one and keeps it with its transaction or lets it go.</p>
  {#if app.syncStatus === 'disabled'}
    <p class="note" data-testid="inbox-sync-note">Sync is not connected on this device: photos stay here until it is (Settings → Sync).</p>
  {/if}
  <div class="actions">
    <label class="button primary">
      <input bind:this={take} type="file" data-testid="inbox-take" accept="image/*" capture="environment" disabled={busy}
        onchange={(e) => void add(e.currentTarget.files)} />
      <span>Take a photo</span>
    </label>
    <label class="button">
      <input bind:this={choose} type="file" data-testid="inbox-choose" accept="image/*,.heic,.heif" multiple disabled={busy}
        onchange={(e) => void add(e.currentTarget.files)} />
      <span>Choose photos</span>
    </label>
    {#if busy}<span class="dim">Adding…</span>{/if}
  </div>
  {#if error}<p class="error" data-testid="inbox-error">{error}</p>{/if}
  {#if photos.length}
    <ul class="list" data-testid="inbox-list">
      {#each photos as p (p.id)}
        {@const s = shown[p.id]}
        <li data-testid={`inbox-photo-${p.id}`}>
          {#if s && typeof s === 'object' && 'url' in s}
            <img src={s.url} alt="Receipt" />
          {:else if s && typeof s === 'object'}
            <span class="missing">{s.missing === 'not-synced' ? 'Not synced yet' : "Can't load this photo"}</span>
          {:else}
            <span class="missing">Loading…</span>
          {/if}
          <span class="when dim">{p.addedAt ? new Date(p.addedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''}</span>
          <button type="button" data-testid={`inbox-remove-${p.id}`} onclick={() => void remove(p.id)}>Remove</button>
        </li>
      {/each}
    </ul>
  {:else}
    <ul class="list" data-testid="inbox-list"></ul>
    <p class="dim" data-testid="inbox-empty">The inbox is empty.</p>
  {/if}
</section>

<style>
  .inbox { max-width: 640px; margin: 0 auto; padding: 16px; }
  .note { padding: 8px 12px; border: 1px solid var(--line); border-radius: 4px; }
  .actions { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; margin: 16px 0; }
  .button { position: relative; display: inline-flex; cursor: pointer; }
  .button input { position: absolute; width: 1px; height: 1px; opacity: 0; }
  .button span { padding: 12px 18px; border: 1px solid var(--line); border-radius: 6px; font-size: 1.05rem; }
  .button.primary span { border-color: var(--blue); }
  .button:focus-within span { outline: 2px solid var(--blue); }
  .list { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 12px; padding: 0; list-style: none; }
  .list li { display: flex; flex-direction: column; gap: 6px; }
  .list img { width: 100%; height: 180px; object-fit: cover; border: 1px solid var(--line); border-radius: 4px; }
  .missing { display: flex; align-items: center; justify-content: center; height: 180px; border: 1px dashed var(--line); border-radius: 4px; color: var(--dim); }
  .when { font-size: 0.85rem; }
  .error { color: var(--red); }
</style>
