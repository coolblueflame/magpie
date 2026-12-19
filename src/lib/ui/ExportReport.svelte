<!-- The category view's "Export expense report": checks the rows, then downloads the zip. -->
<script lang="ts">
  import { app } from '../state/app.svelte';
  import type { CategoryLine } from '../domain/categoryView';
  import { photoFileNames, REPORT_DEFAULTS, reportProblems, reportRows, reportTitle, safeFileName, selectForReport, type Problem, type ReportLine } from '../domain/expenseReport';
  import { monthLabel, todayKey } from '../domain/month';
  import { reportPdf } from '../domain/reportPdf';
  import type { MonthKey } from '../domain/types';
  import { storedZip } from '../domain/zip';
  import { measureText } from './measureText';
  import { undoToast } from './toast.svelte';

  let { rows, picked, month, supplierOf }: {
    /** The category view's rows, newest first. */
    rows: CategoryLine[];
    /** Ticked rows by line key. */
    picked: Record<string, boolean>;
    /** The shown month; undefined for All time. */
    month?: MonthKey;
    /** The name a row shows for who was paid. */
    supplierOf: (r: CategoryLine) => string;
  } = $props();

  const settings = $derived(app.state.settings.report ?? REPORT_DEFAULTS);
  const ready = $derived(!!settings.heading.trim() && !!settings.name.trim());
  // Only ticked rows still shown count: one moved to another category or deleted cannot be unticked here.
  const pickedSet = $derived(new Set(rows.filter((r) => picked[r.key]).map((r) => r.key)));
  const chosen = $derived(selectForReport(rows, pickedSet, month));
  const blocked = $derived(
    !ready ? "Set the report's heading and name in Settings first."
      : chosen.length ? ''
        : pickedSet.size || month ? `No spending to export in ${month ? monthLabel(month) : 'the ticked rows'}` : 'Tick the rows to export');

  /** Problems found before building, shown until "Export anyway" or "Cancel". */
  let pending = $state<{ problems: Problem[] } | null>(null);
  let busy = $state(false);
  let error = $state('');

  function linesOf(chosen: CategoryLine[]): ReportLine[] {
    const txById = new Map(app.transactionsSnap.map((t) => [t.id, t]));
    return chosen.map((r) => {
      const tx = txById.get(r.txId);
      const tax = tx?.lines[r.lineIndex]?.tax;
      return {
        key: r.key, txId: r.txId, date: r.date, supplier: supplierOf(r), description: r.memo, amount: r.amount,
        photoIds: app.photosOf(r.txId).map((p) => p.id),
        ...(tax ? { tax: { ...tax } } : {}),
        ...(tx?.reportedOn ? { reportedOn: tx.reportedOn } : {}),
      };
    });
  }

  type Signature = { jpeg: Uint8Array; width: number; height: number };
  /** The rows as they are now, every photo's bytes, the signature, and what is worth a look. */
  async function gather() {
    const lines = linesOf(chosen);
    // Every photo's bytes before building, so a photo this device can't get is named first.
    const bytes = new Map<string, Uint8Array>();
    const missing = new Set<string>();
    for (const id of lines.flatMap((l) => l.photoIds)) {
      const got = await app.photoData(id);
      if (got.ok) bytes.set(id, got.data); else missing.add(id);
    }
    // A signature set in Settings but not on this device would leave the PDF unsigned without a word.
    // One whose photo was removed is no signature at all, not a missing one.
    let signature: Signature | undefined;
    let signatureMissing = false;
    const sigId = settings.signaturePhotoId;
    const sigRow = sigId ? app.state.photos.find((p) => p.id === sigId) : undefined;
    if (sigId && sigRow) {
      const got = await app.photoData(sigId);
      if (got.ok) signature = { jpeg: got.data, width: sigRow.width, height: sigRow.height };
      else signatureMissing = true;
    }
    return { lines, bytes, signature, problems: reportProblems(lines, missing, signatureMissing) };
  }
  const problemKey = (p: Problem) => `${p.key}|${p.kind}`;

  async function start() {
    if (busy || blocked) return;
    busy = true;
    error = '';
    try {
      const { lines, bytes, signature, problems } = await gather();
      if (problems.length) pending = { problems };
      else await build(lines, bytes, signature);
    } catch (e) { error = (e as Error).message; } finally { busy = false; }
  }

  /**
   * Rows can be edited while the list is open, so the export is gathered again: fixed problems
   * drop out, and a problem not yet shown is listed instead of exported past.
   */
  async function anyway() {
    if (!pending || busy) return;
    const seen = new Set(pending.problems.map(problemKey));
    busy = true;
    error = '';
    try {
      if (blocked) { pending = null; return; }
      const { lines, bytes, signature, problems } = await gather();
      if (problems.some((p) => !seen.has(problemKey(p)))) { pending = { problems }; return; }
      pending = null;
      await build(lines, bytes, signature);
    } catch (e) { error = (e as Error).message; } finally { busy = false; }
  }

  async function build(lines: ReportLine[], bytes: Map<string, Uint8Array>, signature: Signature | undefined) {
    const today = todayKey();
    const title = safeFileName(reportTitle(settings.heading, settings.name, lines.map((l) => l.date)));
    const { rows: printed, totals } = reportRows(lines);
    const pdf = reportPdf({ heading: settings.heading, subheading: settings.subheading, name: settings.name, rows: printed, totals, signedOn: today, ...(signature ? { signature } : {}) }, measureText);
    const photos = photoFileNames(lines).filter((p) => bytes.has(p.photoId)).map((p) => ({ name: `${title}/${p.name}`, data: bytes.get(p.photoId)! }));
    const zip = storedZip([{ name: `${title}/` }, ...photos, { name: `${title}/${title}.pdf`, data: pdf }]);
    const url = URL.createObjectURL(new Blob([zip as BlobPart], { type: 'application/zip' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${title}.zip`;
    a.click();
    // The click starts the download from the URL; revoking at once can cancel it in some browsers.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    await app.markReported(lines.map((l) => l.txId), today);
    undoToast('Exported the expense report');
  }
</script>

<button data-testid="cv-export" disabled={!!blocked || busy} title={blocked} onclick={() => void start()}>Export expense report</button>
{#if pending}
  <div class="problems" data-testid="cv-export-dialog">
    <p>Worth a look before exporting:</p>
    <ul data-testid="cv-export-problems">
      {#each pending.problems as p (p.key + p.kind)}<li>{p.text}</li>{/each}
    </ul>
    <button data-testid="cv-export-anyway" class="primary" onclick={() => void anyway()}>Export anyway</button>
    <button data-testid="cv-export-cancel" onclick={() => (pending = null)}>Cancel</button>
  </div>
{/if}
{#if error}<p class="error" data-testid="cv-export-error">{error}</p>{/if}

<style>
  .problems { flex-basis: 100%; background: var(--bg1); border: 1px solid var(--amber); border-radius: 8px; padding: 8px 12px; }
  .problems p { margin: 0 0 4px; color: var(--amber); }
  .problems ul { margin: 0 0 8px; padding-left: 20px; }
  .primary { border-color: var(--blue); color: var(--blue); }
  .error { flex-basis: 100%; color: var(--red); margin: 0; }
</style>
