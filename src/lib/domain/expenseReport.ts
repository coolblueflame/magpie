import type { CategoryLine } from './categoryView';
import { dayLabel, monthLabel, monthOf } from './month';
import { subtotalOf, type Tax } from './tax';
import type { Cents, IsoDate, MonthKey, Settings } from './types';

/** One category line on its way into an expense report, with what the report needs from its row. */
export interface ReportLine {
  key: string;
  txId: string;
  date: IsoDate;
  /** The payee's name. */
  supplier: string;
  description: string;
  /** The budget's view of the line: negative for spending, positive for a refund. */
  amount: Cents;
  tax?: Tax;
  /** The row's kept photos, oldest first. */
  photoIds: string[];
  /** The day a report last included this row. */
  reportedOn?: IsoDate;
}

/** One printed row: spending is positive, a refund negative, so the totals net it. */
export interface ReportRow { date: IsoDate; supplier: string; description: string; subtotal: Cents; gst: Cents; pst: Cents; total: Cents }
export type Totals = Omit<ReportRow, 'date' | 'supplier' | 'description'>;

/** The report's header before the user sets one. */
export const REPORT_DEFAULTS: NonNullable<Settings['report']> = { heading: '', subheading: 'Expense Report', name: '' };

export type ProblemKind = 'noPhoto' | 'noTax' | 'reported' | 'photoMissing' | 'signatureMissing';
export interface Problem { kind: ProblemKind; key: string; text: string }

/**
 * The lines a report takes: the ticked ones when any are, otherwise the shown month's spending.
 * All time with nothing ticked takes nothing, so a report never sweeps up every row by accident.
 *
 * @param month The month shown; undefined for All time.
 * @returns The lines, oldest first.
 */
export function selectForReport(rows: CategoryLine[], picked: ReadonlySet<string>, month: MonthKey | undefined): CategoryLine[] {
  const chosen = picked.size > 0
    ? rows.filter((r) => picked.has(r.key))
    : month ? rows.filter((r) => monthOf(r.date) === month && r.amount < 0) : [];
  return [...chosen].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/**
 * The printed rows and their column totals. A line with no tax prints GST and PST as 0.
 *
 * @returns One row per line, in the order given, and the sum of each money column.
 */
export function reportRows(lines: ReportLine[]): { rows: ReportRow[]; totals: Totals } {
  const totals: Totals = { subtotal: 0, gst: 0, pst: 0, total: 0 };
  const rows = lines.map((l) => {
    const total = -l.amount;
    // Tax is stored as printed (positive); a refund gives it back, so it prints negative.
    const sign = total < 0 ? -1 : 1;
    const row: ReportRow = {
      date: l.date, supplier: l.supplier, description: l.description,
      subtotal: subtotalOf(total, l.tax), gst: sign * (l.tax?.gst ?? 0), pst: sign * (l.tax?.pst ?? 0), total,
    };
    totals.subtotal += row.subtotal;
    totals.gst += row.gst;
    totals.pst += row.pst;
    totals.total += row.total;
    return row;
  });
  return { rows, totals };
}

/**
 * What is worth a second look before exporting: a line with no photo or no tax, one already
 * reported, a photo whose bytes are not on this device, and a signature that is set but not
 * here. Each is a warning, never a block.
 *
 * @param missingPhotoIds Kept photos whose bytes this device does not have.
 * @param signatureMissing The signature is set in Settings but its bytes cannot be had.
 */
export function reportProblems(lines: ReportLine[], missingPhotoIds: ReadonlySet<string>, signatureMissing = false): Problem[] {
  const out: Problem[] = [];
  if (signatureMissing) out.push({ kind: 'signatureMissing', key: 'signature', text: 'Signature not on this device yet: the report will be unsigned' });
  for (const l of lines) {
    const what = `${dayLabel(l.date)} ${l.supplier}`;
    if (l.photoIds.length === 0) out.push({ kind: 'noPhoto', key: l.key, text: `No photo: ${what}` });
    if (!l.tax) out.push({ kind: 'noTax', key: l.key, text: `No tax entered: ${what}` });
    if (l.reportedOn) out.push({ kind: 'reported', key: l.key, text: `Already in the report of ${dayLabel(l.reportedOn)}: ${what}` });
    if (l.photoIds.some((id) => missingPhotoIds.has(id))) out.push({ kind: 'photoMissing', key: l.key, text: `Photo not on this device yet: ${what}` });
  }
  return out;
}

/**
 * The report's title, also its file name: "Heading - Name Nov 2026", with the months the dates
 * cover ("Oct-Nov 2026", "Dec 2025-Jan 2026"). An empty heading or name is left out.
 */
export function reportTitle(heading: string, name: string, dates: IsoDate[]): string {
  const who = [heading.trim(), name.trim()].filter(Boolean).join(' - ');
  if (dates.length === 0) return who;
  const months = dates.map(monthOf).sort();
  const first = months[0]!, last = months[months.length - 1]!;
  const [fy, fm] = monthLabel(first).split(' ').reverse();
  const [ly, lm] = monthLabel(last).split(' ').reverse();
  const period = first === last ? monthLabel(first) : fy === ly ? `${fm}-${lm} ${ly}` : `${monthLabel(first)}-${monthLabel(last)}`;
  return who ? `${who} ${period}` : period;
}

/** A name Windows accepts: no `<>:"/\|?*` or control characters, and no trailing dot or space. */
export function safeFileName(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/[. ]+$/, '').trim();
}

/**
 * The zip's photo names: the row's number in the report, padded to the width of the last one,
 * then the supplier, with "(2)" onward for a row's further photos. A supplier with nothing but
 * symbols becomes "Receipt". A transaction with several lines in the report has its photos once,
 * under the first of them.
 */
export function photoFileNames(lines: ReportLine[]): { photoId: string; name: string }[] {
  const width = Math.max(2, String(lines.length).length);
  const out: { photoId: string; name: string }[] = [];
  const named = new Set<string>();
  lines.forEach((l, i) => {
    // Letters (accents included), digits and the spaces between words; punctuation and emoji go.
    const cleaned = safeFileName(l.supplier.replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' '));
    const base = `${String(i + 1).padStart(width, '0')} - ${cleaned || 'Receipt'}`;
    l.photoIds.filter((id) => !named.has(id)).forEach((photoId, n) => {
      named.add(photoId);
      out.push({ photoId, name: `${base}${n === 0 ? '' : ` (${n + 1})`}.jpg` });
    });
  });
  return out;
}
