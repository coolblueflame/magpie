<script lang="ts">
  import { app } from '../state/app.svelte';
  import { REPORT_DEFAULTS } from '../domain/expenseReport';
  import { convertPhoto } from '../receipts/keepPhoto';
  import type { Settings } from '../domain/types';

  const SHEET_PRIVACY = 'With the shared sheet connected, Magpie also talks to script.google.com, which runs the script attached to your sheet, and to script.googleusercontent.com, where Google sends back its answers. '
    + 'Anyone with the web address and the secret can read and change the sheet. The secret stays on this device and is never synced or exported.';

  let error = $state('');
  let armed = $state(false);
  let owner = $state('');
  let repo = $state('magpie-data');
  let token = $state('');
  let syncError = $state('');
  let connecting = $state(false);
  async function connect() {
    syncError = '';
    connecting = true;
    try { await app.connectSync({ owner: owner.trim(), repo: repo.trim(), token: token.trim() }); token = ''; }
    catch (err) { syncError = (err as Error).message; }
    finally { connecting = false; }
  }
  const lastSync = $derived(app.lastSyncAt ? new Date(app.lastSyncAt).toLocaleTimeString() : 'never');

  // ── the shared sheet (design D§4.8, §4.9) ──
  const personAccounts = $derived(app.state.accounts.filter((a) => a.kind === 'person' && !a.closed));
  // Pre-filled from the answers a sheet import already gave; the form is mounted per visit.
  // svelte-ignore state_referenced_locally
  let sheetPerson = $state(app.state.settings.sheet?.personAccountId ?? '');
  // svelte-ignore state_referenced_locally
  let sheetMineFirst = $state(app.state.settings.sheet?.mineFirst ?? true);
  let sheetUrl = $state('');
  let sheetSecret = $state('');
  let sheetError = $state('');
  let sheetConnecting = $state(false);
  const lastSheet = $derived(app.lastSheetSyncAt ? new Date(app.lastSheetSyncAt).toLocaleTimeString() : 'never');
  /** 24 random bytes as base64url: 32 characters the script's SECRET property can hold as is. */
  function makeSecret() {
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    sheetSecret = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  async function connectSheet() {
    sheetError = '';
    // The privacy note names Google's two script hosts as the only new destinations; hold the address to the one asked for.
    if (!sheetUrl.trim().startsWith('https://script.google.com/')) { sheetError = 'Paste the web app address from Deploy. It starts with https://script.google.com/.'; return; }
    sheetConnecting = true;
    try {
      const cur = app.state.settings.sheet;
      if (!cur || cur.personAccountId !== sheetPerson || cur.mineFirst !== sheetMineFirst) {
        await app.updateSettings({ sheet: { mineFirst: sheetMineFirst, personAccountId: sheetPerson } });
      }
      await app.connectSheet({ url: sheetUrl.trim(), secret: sheetSecret.trim() });
      sheetSecret = '';
      sheetUrl = '';
    } catch (err) { sheetError = (err as Error).message; }
    finally { sheetConnecting = false; }
  }
  let armTimer: ReturnType<typeof setTimeout> | undefined;

  // ── the expense report's header and signature ──
  const report = $derived(app.state.settings.report ?? REPORT_DEFAULTS);
  let reportError = $state('');
  function saveReport(patch: Partial<NonNullable<Settings['report']>>) {
    void app.updateSettings({ report: { ...$state.snapshot(report), ...patch } });
  }
  async function pickSignature(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    reportError = '';
    try { await app.setSignature(await convertPhoto(file)); }
    catch (err) { reportError = (err as Error).message; }
  }
  // The kept signature, shown from this device's copy or the data repo's.
  let signatureUrl = $state('');
  $effect(() => {
    const id = report.signaturePhotoId;
    let url = '';
    let gone = false;
    if (id) {
      void app.photoData(id).then((r) => {
        if (gone || !r.ok) return;
        url = URL.createObjectURL(new Blob([r.data as BlobPart], { type: 'image/jpeg' }));
        signatureUrl = url;
      });
    }
    signatureUrl = '';
    return () => { gone = true; if (url) URL.revokeObjectURL(url); };
  });

  async function loadSeed() {
    if (app.state.transactions.length && !confirm('Add the sample data on top of what is here?')) return;
    await app.loadSeed();
  }

  async function exportJson() {
    const text = await app.exportJson();
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `magpie-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function importJson(e: Event) {
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    if (!file) return;
    error = '';
    try { await app.importJson(await file.text()); }
    catch (err) { error = (err as Error).message; }
  }

  // Armed confirm (PB §4 UX patterns): first click arms for 5 s, second click acts, blur disarms.
  function deleteAll() {
    if (!armed) {
      armed = true;
      armTimer = setTimeout(() => (armed = false), 5000);
      return;
    }
    disarm();
    void app.deleteAllData();
  }
  function disarm() { armed = false; clearTimeout(armTimer); }
</script>

<section class="settings">
  <h2>Settings</h2>
  <p>Version <span data-testid="version">{__APP_VERSION__}</span></p>
  <p>Storage persistence: <span data-testid="persistence">{app.persistentStorage}</span></p>

  {#if app.updateReady}<p class="warn" data-testid="update-ready">A new version is installed. <button data-testid="reload-app" onclick={() => location.reload()}>Reload</button></p>{/if}

  <h3>Sync</h3>
  {#if app.syncTarget}
    <p data-testid="sync-status">Connected to <b>{app.syncTarget.owner}/{app.syncTarget.repo}</b>: {app.syncStatus}{app.syncDetail ? `, ${app.syncDetail}` : ''}. Last sync <span data-testid="sync-last">{lastSync}</span>.</p>
    <p><button data-testid="sync-now" onclick={() => void app.syncNow()}>Sync now</button> <button data-testid="sync-disconnect" onclick={() => void app.disconnectSync()}>Disconnect this device</button></p>
  {:else}
    <p class="dim">Keep the data in a private GitHub repository so it survives this browser and follows you to another machine.</p>
    <div class="row">
      <label>Owner <input data-testid="sync-owner" bind:value={owner} placeholder="github user" /></label>
      <label>Repository <input data-testid="sync-repo" bind:value={repo} /></label>
      <label>Token <input data-testid="sync-token" type="password" bind:value={token} placeholder="github_pat_…" /></label>
      <button data-testid="sync-connect" disabled={connecting || !owner.trim() || !repo.trim() || !token.trim()} onclick={() => void connect()}>{connecting ? 'Connecting…' : 'Connect and sync'}</button>
    </div>
    {#if syncError}<p class="error" data-testid="sync-error">{syncError}</p>{/if}
  {/if}
  <p class="dim small" data-testid="sync-privacy">
    Plain facts: sync talks only to api.github.com. GitHub can read a private repository. Git history keeps
    everything ever synced, including deleted rows. The token is stored unencrypted on this device only and is never
    synced or included in a backup. Never make the data repository public.
  </p>
  <p class="dim small">{SHEET_PRIVACY}</p>
  <p class="dim small" data-testid="prices-privacy">
    Once an account holds a coin, price updates ask api.coingecko.com for CAD prices. The request carries coin ids only
    (such as bitcoin), with no key, account or amounts.
  </p>
  <p class="dim small" data-testid="invest-privacy">
    Importing a broker's activity file with US dollar rows asks www.bankofcanada.ca for USD/CAD rates. The request
    carries a date range only, with no key, account or amounts.
  </p>

  <h3>Shared sheet</h3>
  {#if app.sheetConnected}
    <p data-testid="sheet-status">Connected: {app.sheetStatus}{app.sheetDetail ? `, ${app.sheetDetail}` : ''}. Last refresh <span data-testid="sheet-last">{lastSheet}</span>.</p>
    <p><button data-testid="sheet-refresh" onclick={() => void app.sheetSyncNow()}>Refresh now</button> <button data-testid="sheet-disconnect" onclick={() => void app.disconnectSheet()}>Disconnect</button></p>
  {:else}
    <p class="dim">Write the purchases you share into the expense sheet you keep with your partner, and read theirs back. Setup is in docs/SHEET-LINK-SETUP.md.</p>
    <div class="row">
      <label>Partner's account
        <select data-testid="sheet-person" bind:value={sheetPerson}>
          <option value="">Choose…</option>
          {#each personAccounts as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
        </select>
      </label>
      <fieldset>
        <legend>Your Paid column</legend>
        <label class="inline"><input type="radio" name="sheet-mine" data-testid="sheet-mine-first" checked={sheetMineFirst} onchange={() => (sheetMineFirst = true)} /> The first</label>
        <label class="inline"><input type="radio" name="sheet-mine" data-testid="sheet-mine-second" checked={!sheetMineFirst} onchange={() => (sheetMineFirst = false)} /> The second</label>
      </fieldset>
    </div>
    <div class="row">
      <label class="grow">Script web address <input data-testid="sheet-url" bind:value={sheetUrl} placeholder="https://script.google.com/macros/s/…/exec" /></label>
      <label>Secret <input data-testid="sheet-secret" type="password" bind:value={sheetSecret} /></label>
      <button data-testid="sheet-make-secret" onclick={makeSecret}>Make a secret</button>
      <button data-testid="sheet-connect" disabled={sheetConnecting || !sheetPerson || !sheetUrl.trim() || !sheetSecret.trim()} onclick={() => void connectSheet()}>{sheetConnecting ? 'Connecting…' : 'Connect'}</button>
    </div>
    {#if !personAccounts.length}<p class="dim small">Add a person account for your partner on the Accounts screen first.</p>{/if}
    {#if sheetSecret && !app.sheetConnected}<p class="dim small" data-testid="sheet-secret-shown">Put this secret in the script's SECRET property: <code>{sheetSecret}</code></p>{/if}
    {#if sheetError}<p class="error" data-testid="sheet-error">{sheetError}</p>{/if}
  {/if}
  <p class="dim small" data-testid="sheet-privacy">{SHEET_PRIVACY}</p>

  <h3>Expense report</h3>
  <div class="row">
    <label>Heading <input data-testid="report-heading" value={report.heading} onchange={(e) => saveReport({ heading: e.currentTarget.value.trim() })} /></label>
    <label>Subheading <input data-testid="report-subheading" value={report.subheading} onchange={(e) => saveReport({ subheading: e.currentTarget.value.trim() })} /></label>
    <label>Your name <input data-testid="report-name" value={report.name} onchange={(e) => saveReport({ name: e.currentTarget.value.trim() })} /></label>
  </div>
  <div class="row signature">
    <label>Signature <input type="file" accept="image/*,.heic,.heif" data-testid="report-signature" onchange={(e) => void pickSignature(e)} /></label>
    {#if signatureUrl}
      <img data-testid="report-signature-img" src={signatureUrl} alt="Your signature" />
      <button data-testid="report-signature-remove" onclick={() => void app.setSignature(null)}>Remove</button>
    {/if}
  </div>
  {#if reportError}<p class="error" data-testid="report-error">{reportError}</p>{/if}
  <p class="dim small">The heading, name and signature print on the expense report a category exports. They sync with your data; the signature is kept like a receipt photo, in your private data repo.</p>

  <h3>Data</h3>
  <p><button data-testid="export-json" onclick={() => void exportJson()}>Export backup (JSON)</button></p>
  <p><label>Restore a backup into an empty database <input type="file" accept=".json,application/json" data-testid="import-json" onchange={(e) => void importJson(e)} /></label></p>
  <p><button data-testid="load-seed" onclick={() => void loadSeed()}>Load sample data</button></p>
  <p>
    <button data-testid="delete-all" class:armed onclick={deleteAll} onblur={disarm}>{armed ? 'Really delete everything?' : 'Delete all data'}</button>
    {#if armed}<span data-testid="delete-all-armed" class="warn">Click again within 5 seconds. This cannot be undone.</span>{/if}
  </p>
  {#if error}<p class="error" data-testid="settings-error">{error}</p>{/if}
</section>

<style>
  .settings { max-width: 960px; margin: 0 auto; padding: 16px 24px; }
  .error { color: var(--red); }
  .dim { color: var(--dim); }
  .small { font-size: 0.85rem; max-width: 720px; }
  .row { display: flex; gap: 12px; align-items: end; flex-wrap: wrap; }
  .row label { display: grid; gap: 3px; color: var(--dim); font-size: 0.9rem; }
  .row label.grow { flex: 1; min-width: 320px; }
  .signature img { max-height: 60px; max-width: 240px; background: #fff; border: 1px solid var(--line); border-radius: 4px; }
  .row label.inline { display: inline-flex; gap: 6px; align-items: center; margin-right: 12px; }
  .row select { font: inherit; color: var(--text); background: var(--bg2); border: 1px solid var(--line); border-radius: 4px; padding: 3px 6px; }
  fieldset { border: none; padding: 0; margin: 0; color: var(--dim); font-size: 0.9rem; }
  legend { padding: 0; margin-bottom: 3px; }
  .warn { color: var(--amber); margin-left: 8px; }
  button.armed { border-color: var(--red); color: var(--red); }
</style>
