/** Integer minor units. Outflows negative, inflows positive, everywhere. */
export type Cents = number;
/** ISO calendar date, YYYY-MM-DD. */
export type IsoDate = string;
/** YYYY-MM. Sorts lexicographically, which is why months are strings. */
export type MonthKey = string;

/** Fields every synced row carries (PB §2.3). */
export interface Row {
  id: string;
  /** Merge key. Written as max(now, current + 1); never a bare Date.now(). */
  updatedAt: number;
  /** Honest wall-clock write time; tie-breaker when clamped stamps collide. */
  editedAt?: number;
  /** Tombstone. Deleted rows stay on disk and in sync; the mirror hides them. */
  deleted: boolean;
}

/** `asset`: something owned and valued by hand (a house, a vehicle, a collection), revalued with Set balance. */
export type AccountKind =
  | 'chequing' | 'savings' | 'credit' | 'cash' | 'person' | 'loan' | 'investment' | 'asset' | 'other';

/** Every account kind, in the order the kind pickers list them. */
export const ACCOUNT_KINDS: AccountKind[] = ['chequing', 'savings', 'credit', 'cash', 'person', 'loan', 'investment', 'asset', 'other'];

export interface Account extends Row {
  name: string;
  kind: AccountKind;
  /** Money that belongs to the budget. Person accounts are on-budget (a receivable is money you have). */
  onBudget: boolean;
  closed: boolean;
  sortOrder: number;
  note: string;
  /** Hash of the bank's own account identifier from a statement file, so the next file preselects this account. Never the number itself. */
  externalRef?: string;
  /** Terms for a `loan` account (spec §4.8). */
  loan?: LoanTerms;
  /** A coin this tracking account holds; price updates bring its balance to units × CAD price. */
  crypto?: CryptoHolding;
  /** The working balance this account should stay at or above; below it, Accounts and Review warn. */
  minBalance?: Cents;
  /** A tracking account's balance split across goals (budget categories); amounts are derived by `earmarkBuckets`. */
  earmarks?: Earmarks;
  /** Last four digits of cards that pay from this account (a person account: cards the partner pays with); quick add picks the account from them. */
  cards?: string[];
}

/** Earmarking from `start` on: history before it is one opening balance in Unassigned. */
export interface Earmarks {
  start: IsoDate;
  /** Each goal's share of the balance at the start of the start day; the rest is Unassigned. */
  split: { categoryId: string; amount: Cents }[];
  /** Later moves between buckets, each counted after its day's rows. */
  moves: EarmarkMove[];
}

/** Money moved between buckets at the end of `date`; an absent `from` or `to` is Unassigned. */
export interface EarmarkMove {
  id: string;
  date: IsoDate;
  amount: Cents;
  from?: string;
  to?: string;
}

export interface CryptoHolding {
  /** CoinGecko's id for the coin, e.g. `bitcoin`. The only thing sent to the price source. */
  coinId: string;
  /** Amount of the coin held, edited by hand after a buy or sell. */
  units: number;
  /**
   * Payee and optional reporting-only category for this account's price rows. Kept on the
   * holding, not taken from Set balance's last choice, so a Set balance on another account
   * never changes how price moves are booked.
   */
  payeeName: string;
  categoryId?: string;
}

export interface LoanTerms {
  /** Nominal annual rate in percent, e.g. 4.79. */
  annualRatePct: number;
  /** What is normally paid each payment (each month, or each two weeks on that schedule), in cents. */
  standardPayment: Cents;
  /** Post a monthly interest row (a loan with no statements to import). */
  generateInterest: boolean;
  /** Day of month the interest row is dated, 1..28. */
  interestDay: number;
  /**
   * Text that precedes the interest amount in a statement row ("Interest Payment 512.94"), so
   * an imported payment gains its interest row. Absent means the default; empty turns it off.
   */
  interestLabel?: string;
  /** How often `standardPayment` is paid; absent means monthly. `anchor` is any one payment date. */
  schedule?: { every: 'month' } | { every: 'two-weeks'; anchor: IsoDate };
  /** How the nominal rate compounds; absent means monthly (rate / 12 a month). */
  compounding?: 'monthly' | 'semiannual';
  /**
   * Repaid as yearly minimums over a window (an RRSP Home Buyers' Plan withdrawal, say): each
   * year owes what is left divided by the years left, by day 60 of the next year
   * (`repayment.ts`). Absent means no window.
   */
  repayment?: { firstYear: number; years: number };
}

export interface CategoryGroup extends Row {
  name: string;
  sortOrder: number;
  hidden: boolean;
}

/** Reserved category id for Ready to Assign. Income lines target it; it is never listed. */
export const RTA = 'rta';

export interface Category extends Row {
  groupId: string;
  name: string;
  /** Monthly goal in cents; 0 when unset. */
  goal: Cents;
  sortOrder: number;
  hidden: boolean;
  note: string;
  /**
   * The available amount carried into the cutover month, set by the YNAB
   * import so the cutover month matches YNAB to the penny (spec §4.1).
   * Absent or 0 for categories created after cutover.
   */
  carriedIn?: Cents;
  /** Quick add's "Keep this photo with the transaction" starts ticked for a receipt entered on this category. */
  keepPhotos?: boolean;
}

export interface Assignment extends Row {
  categoryId: string;
  month: MonthKey;
  amount: Cents;
}

/** Deterministic id so two devices assigning the same month collapse into one row. */
export function assignmentId(categoryId: string, month: MonthKey): string {
  return `asg_${categoryId}_${month}`;
}

export type ClearedState = 'uncleared' | 'cleared';
export type TxStatus = 'new' | 'ok';

export interface Line {
  categoryId?: string;
  transferAccountId?: string;
  amount: Cents;
  memo: string;
  /** Cleared state and bank id of the far side of a transfer (spec §4.3). */
  farCleared?: ClearedState;
  farExternalId?: string;
  /** Tax on this line, in cents (the expense report's GST and PST); its subtotal is the outflow minus both. */
  tax?: { gst: Cents; pst: Cents };
}

export interface TxSource {
  kind: 'ynab' | 'ofx' | 'csv' | 'sheet' | 'manual';
  profileId?: string;
  batchId: string;
}

export interface Transaction extends Row {
  accountId: string;
  date: IsoDate;
  payeeId?: string;
  memo: string;
  /** The account's view; lines sum to this exactly. */
  amount: Cents;
  cleared: ClearedState;
  status: TxStatus;
  /** The bank's id for this row in this account; the dedup key across imports. */
  externalId?: string;
  source: TxSource;
  /**
   * Present when split with a person account: percent is the other person's share and
   * total what both people paid together (absent means the whole amount, the simple case).
   */
  shared?: { accountId: string; percent: number; total?: Cents };
  /**
   * On a row a person account paid: the receipt's total and the person's percent its amount was
   * worked out from. Display only; trusted while the amount is still the user's share of it.
   */
  receipt?: { total: Cents; percent: number };
  /** The day an expense report holding one of this row's lines was exported. */
  reportedOn?: IsoDate;
  lines: Line[];
}

/**
 * A photo kept with a transaction (`receipt`) or the expense report's signature (`signature`, no
 * transaction). Its JPEG lives on the device and in the data repo at `receipts/<id>.jpg`, never in
 * a JSON file; the id is random, so that file is written once and never changes.
 */
export interface Photo extends Row {
  transactionId?: string;
  /** `inbox`: taken into the receipt inbox, waiting for quick add; it has no transaction. */
  kind: 'receipt' | 'signature' | 'inbox';
  width: number;
  height: number;
  /** The JPEG's size in bytes. */
  bytes: number;
  /** When it was attached (ms); orders a transaction's photos, since undo and redo restamp `updatedAt`. */
  addedAt?: number;
}

export interface Payee extends Row {
  name: string;
  /** Normalised raw import descriptors that resolve to this payee. */
  aliases: string[];
  note: string;
  /** Header lines of receipts saved to this payee, as receiptKeys gives them; how a receipt photo suggests it. */
  receiptLines?: string[];
  /**
   * Payees the user said are a different place, never grouped or suggested with this one. Kept on
   * both sides, and either side listing the other is enough, so a sync that keeps one side still holds.
   */
  apart?: string[];
}

/**
 * A shared-expense row the user paid, waiting for its bank transaction
 * (spec §4.4, §5.4). `total` is what both people paid together, `paid` the
 * user's own payment (the bank amount to match), `percent` the partner's share.
 */
export interface ShareClaim extends Row {
  date: IsoDate;
  total: Cents;
  paid: Cents;
  percent: number;
  description: string;
  /** Free text from the sheet's category column, used to pre-fill. */
  categoryHint?: string;
  status: 'open' | 'applied' | 'dismissed';
  transactionId?: string;
}

/**
 * One row of the shared sheet Magpie knows about (design D§4.3); `id` is the row's
 * Magpie ID. Kept apart from `Transaction` because sync merges whole rows by last
 * write: recording a push on one device must not race an edit of the same
 * transaction on another.
 */
export interface SheetRowLink extends Row {
  /** The year tab the row lives in. */
  year: string;
  /** 'magpie': Magpie writes the row and the sheet mirrors it; 'sheet': Magpie only reads it. */
  owner: 'magpie' | 'sheet';
  transactionId?: string;
  claimId?: string;
  /**
   * For a Magpie-owned row: the person account it is shared with. A share with anyone else (or
   * none) clears the row, whatever the sheet setting says now.
   */
  personAccountId?: string;
  /**
   * The row's cells as the sheet showed them right after Magpie wrote (or took over) the row;
   * absent means not written. A different read later is an edit made in the sheet.
   */
  pushed?: string;
  /** The content Magpie meant to write that time; a transaction whose content differs is rewritten. */
  wrote?: string;
  /** Hash of the cells last read, to notice an edit made in the sheet. */
  seen?: string;
  /**
   * A partner's row the user merged a receipt into: the total and the partner's percent to write
   * to it once. Cleared when the sheet shows them, or when the partner changed the row first,
   * whose edit then wins as any sheet edit does.
   */
  want?: { total: Cents; percent: number };
}

export interface CsvProfile extends Row {
  headerSignature: string;
  name: string;
  mapping: {
    date: string; payee: string; memo?: string; id?: string;
    amount?: string; outflow?: string; inflow?: string;
  };
  dateFormat: string;
  amountMode: 'signed' | 'outflow-inflow' | 'negate';
  /** The account files with this header usually belong to. */
  accountId?: string;
}

/** YNAB's own numbers for months before cutover; display-only (spec §4.1). */
export interface YnabHistory extends Row {
  categoryId: string;
  month: MonthKey;
  assigned: Cents;
  activity: Cents;
  available: Cents;
}

export function ynabHistoryId(categoryId: string, month: MonthKey): string {
  return `yh_${categoryId}_${month}`;
}

export interface Settings {
  cutoverMonth?: MonthKey;
  currency: string;
  /** Shared-sheet import answers: which "Paid" column is the user's, and the partner's person account. */
  sheet?: { mineFirst: boolean; personAccountId: string };
  /** Last balance-adjustment choices (spec §4.8): the payee name and an optional reporting-only category. */
  adjustment?: { payeeName: string; categoryId?: string };
  /** The expense report's header and signature; the signature is a `signature` photo. */
  report?: { heading: string; subheading: string; name: string; signaturePhotoId?: string };
}

export const DEFAULT_SETTINGS: Settings = { currency: 'CAD' };
