# Investment Activity Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Import a broker's activity export (xlsx) into an investment account, converting US-dollar rows at the Bank of Canada's daily rate, and square the account to a value the owner types.

**Architecture:** The xlsx becomes rows of strings (`xlsx.ts`, no library: the zip's central directory, `DecompressionStream('deflate-raw')`, regex over the sheet XML). An adapter (`investImport.ts`) turns those rows into the same `ImportCandidate`s a CSV gives, so `planImport` skips, matches and creates them as it does for any file. Rates come from the Bank of Canada's Valet API (`prices/bankOfCanada.ts`). The import view adds the file kind, an Account # choice when a file holds several, and a "Current value" box whose difference is booked through `adjustmentEdits`.

**Tech Stack:** Svelte 5, TypeScript, Vitest, Playwright. No new dependencies.

**Spec:** the backlog entry in `docs/HANDOFF.md` (To do 3, "Investment activity import"), planned with the owner on 2026-12-18. There is no separate design doc; rulings below are provisional against that entry.

## Global Constraints

- Columns: Transaction Date, Settlement Date, Action, Symbol, Description, Quantity, Price, Gross Amount, Commission, Net Amount, Currency, Account #, Activity Type, Account Type. No market value.
- Deposits, withdrawals, dividends, interest and fees import with amounts; buys and sells import with no amount and a note ("Bought 10 XYZ at 52.10").
- US-dollar rows convert to CAD at the Bank of Canada's daily rate for their date; the US amount stays in the note.
- Each import asks for the account's current value and books the difference as gain or loss, as a balance adjustment does.
- Adapter keyed by format (the header), never by institution. Fixtures synthetic; nothing personal in the repo.
- New network destination www.bankofcanada.ca: Settings and the README name it; the request carries dates only.

## Verified (2026-12-19)

- Valet's OpenAPI definition (`https://www.bankofcanada.ca/valet/static/swagger/api-en.yml`, which the docs page loads) declares no security scheme; an unauthenticated GET of `/valet/observations/FXUSDCAD/json?start_date=…&end_date=…` returned 200 with `Access-Control-Allow-Origin: *`.
- Response: `observations: [{ d: 'YYYY-MM-DD', FXUSDCAD: { v: '1.3978' } }]`, business days only; unit "Canadian dollars per US dollar".
- Terms (`https://www.bankofcanada.ca/terms/`) require attribution and mention unspecified request limits. "Free" is not stated; inferred from a keyless public service.

## Decisions (rulings, provisional)

1. A row is a trade (no amount, a note) when Activity Type contains "trade", or when it has a Symbol and a nonzero Quantity and Action reads as a buy or sell (`/^(buy|sell|bought|sold)/i`). Every other row books its Net Amount. Cost if wrong: a misread row's amount is off, and the typed current value absorbs it into gain or loss.
2. Net Amount's sign is the account's view (positive = cash in). Assumed; the owner's real file is not on disk to measure. `private/verify-invest.ts` is left for the owner to run.
3. A row's date is its Transaction Date; the rate is the Valet observation on that date or the latest one before it (weekends, holidays). The fetch asks for the file's range less 10 days.
4. The note: trades "Bought 10 XYZ at 52.10" / "Sold 5 XYZ at 60.00"; a USD row adds "US$123.45 at 1.3978". The descriptor (payee) is the Description, else the Action.
5. Row ids: `inv:` + fnv1a(every column but Account Type) + an occurrence count, so a re-import skips and identical rows stay distinct.
6. A file holding several Account # values asks which to import (a select of the numbers as written); the choice is remembered as the account's `externalRef` (as an OFX account id is), and picks the Magpie account next time.
7. Current value: a box shown for xlsx imports into any account. Empty books no adjustment. Filled, the adjustment is value minus the projected balance, dated today, in the same undo entry.
8. Rates are fetched when a file with USD rows is chosen; failure shows "Could not reach the Bank of Canada." and blocks the import (a guessed rate is the confident wrong value to avoid).

## Review Focus

- A file with only CAD rows makes no network request.
- An xlsx whose dates are serial numbers and one whose dates are text both read.
- A trade in USD has no amount but its note still states the US price.
- Re-importing the same file creates nothing.
- Shared strings with rich-text runs and XML entities read as plain text.

---

### Task 1: xlsx reader

**Files:** Create `src/lib/domain/xlsx.ts`, `src/lib/domain/xlsxFixture.ts`, `src/lib/domain/xlsx.test.ts`.

**Produces:** `isXlsx(bytes: Uint8Array): boolean` (a zip holding `xl/workbook.xml`); `readXlsx(bytes: Uint8Array): Promise<string[][]>` (the first sheet, cells as text, a serial date cell left as its number text, empty cells ''). Fixture: `xlsxBytes(rows: (string | number)[][], opts?: { deflate?: boolean; dateSerials?: boolean }): Promise<Uint8Array>`.

- [ ] Tests: round trip of strings, numbers and blanks (sparse cells by reference); shared strings with `<r>` runs and `&amp;`; inline strings; deflated and stored entries; a non-xlsx zip is not xlsx. Run, see them fail, implement, pass. Commit "Read the first sheet of an xlsx, without a library".

### Task 2: Bank of Canada rates

**Files:** Create `src/lib/prices/bankOfCanada.ts` and its test.

**Produces:** `fetchUsdCad(start: IsoDate, end: IsoDate, fetchImpl?): Promise<Map<IsoDate, number>>`; `rateOn(rates, date): number | null` (that date or the latest before it).

- [ ] Tests: URL is `https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json?start_date=…&end_date=…`; parses the verified shape; a weekend takes Friday; network failure throws "Could not reach the Bank of Canada."; a bad body throws. Commit "Bank of Canada USD/CAD rates".

### Task 3: Activity adapter

**Files:** Create `src/lib/domain/investImport.ts` and its test.

**Produces:** `isActivityHeader(header: string[]): boolean`; `activityAccounts(rows: string[][]): string[]`; `usdRange(rows, accountNo?): { start; end } | null`; `candidatesFromActivity(rows: string[][], opts: { accountNo?: string; rates?: Map<IsoDate, number>; batchId: string }): ImportCandidate[]` (throws a row-numbered message on an unreadable date or amount, or a USD row with no rate).

- [ ] Tests: decisions 1 to 5 each, serial and text dates, the account filter, `usdRange` null for CAD-only. Commit "Broker activity rows as import candidates".

### Task 4: The import view

**Files:** Modify `src/lib/ui/ImportView.svelte`, `src/lib/ui/SettingsView.svelte`, `README.md`, `CLAUDE.md`, `docs/HANDOFF.md`; test `e2e/import-files.spec.ts` (or a new `e2e/invest-import.spec.ts`).

**Test ids:** `inv-account-no` (select), `inv-value` (current value), `inv-adjust-note` ("Books a gain of $X" / "a loss of $X"), `invest-privacy` (Settings).

- [ ] e2e: a synthetic xlsx with a deposit, a USD dividend and a buy into Brokerage with Valet stubbed: three rows, the dividend in CAD with its note, the buy with no amount; current value typed books the difference; re-import creates nothing; a CAD-only file makes no Valet request. Fails first; implement; full gates. Commit "Import a broker's activity export into an investment account". HANDOFF: move the item to done; note decision 2's assumption and the verify script for the owner.
