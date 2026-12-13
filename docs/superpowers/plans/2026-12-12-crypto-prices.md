# Crypto prices Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A tracking account can hold an amount of one coin; "Update prices" (and a once-a-day refresh) fetches CAD prices from CoinGecko and writes one balance adjustment per account per day.

**Architecture:** A pure domain function computes each account's day row from balances and prices; a tiny fetch client talks to CoinGecko; the store turns the result into creates, patches or revivals, through `commitEdits` (button, undoable) or `writeBatch` (daily refresh, no undo).

**Tech Stack:** Svelte 5 runes, Dexie, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-12-crypto-prices-design.md` (extends main spec §4.8).

## Global Constraints

- Money is integer cents; `target = Math.round(units × price × 100)`.
- No em dashes in user-facing copy.
- Nothing personal in the repo: fixtures use synthetic amounts and the seed's "Brokerage" account.
- Only coin ids leave the device; the request is `GET https://api.coingecko.com/api/v3/simple/price?ids=<ids>&vs_currencies=cad`.
- No `SCHEMA_VERSION` bump (optional field on an existing row).
- Gates: `npm run check` → `npx vitest run` → `npx playwright test`, from the top after the last edit.

## Review Focus

- A second update the same day must replace that day's row, never stack a second one (store test: two runs, one row).
- The owner deleted today's price row, then updates again: the row comes back (store test: revive).
- The amount held goes to 0 after a sale: the account goes to $0.00; a day row that would be $0 is not created (domain + store tests).
- CoinGecko is unreachable or rate limiting on the daily path: nothing written, no error shown, the day is not marked done (store test).
- A coin id CoinGecko does not know: the other accounts still update and the toast names the missing one (store test `missing`).

---

### Task 1: Domain `crypto.ts`

**Files:** Create `src/lib/domain/crypto.ts`, `src/lib/domain/crypto.test.ts`; modify `src/lib/domain/types.ts` (`Account.crypto?: CryptoHolding`, `export interface CryptoHolding { coinId: string; units: number }`).

**Interfaces (produces):**
- `KNOWN_COINS: { id: string; symbol: string; name: string }[]` (bitcoin BTC, bitcoin-cash BCH, bitcoin-cash-sv BSV, litecoin LTC, ethereum ETH, dogecoin DOGE, solana SOL)
- `coinLabel(coinId: string): string` (symbol if known, else the id)
- `priceRowId(accountId: string, date: IsoDate): string` → `px_<accountId>_<date>`
- `parseUnits(text: string): number | null` (plain non-negative decimal, else null)
- `formatPrice(price: number): string` (`$68,646.00` at or above 1; up to 8 decimals, trailing zeros trimmed, below 1)
- `interface PriceAdjustment { id: string; accountId: string; date: IsoDate; target: Cents; amount: Cents; memo: string }`
- `priceAdjustments(accounts: Account[], transactions: Transaction[], prices: Map<string, number>, today: IsoDate): PriceAdjustment[]`: accounts with `crypto`, not closed, off-budget, with a finite price ≥ 0; `amount = target − (working − existing day row amount)`; `memo = "<units> <label> @ <formatPrice>"`. Includes `amount: 0` entries; the store decides.

- [ ] Tests first: id format; target rounding (0.5 × 50,000.005); amount against a balance with and without an existing day row; closed / on-budget / unpriced / no-crypto accounts skipped; units 0 gives target 0; `parseUnits` accepts `0.00012345`, `2`, rejects `-1`, `1e3`, `abc`, empty; `formatPrice(68646)` = `$68,646.00`, `formatPrice(0.123)` = `$0.123`.
- [ ] `npx vitest run src/lib/domain/crypto.test.ts` fails, implement, passes.

### Task 2: Price client and sync round trip

**Files:** Create `src/lib/prices/coingecko.ts`, `src/lib/prices/coingecko.test.ts`; modify `src/lib/sync/fixtures.ts` (account `a1` gains `crypto: { coinId: 'bitcoin', units: 0.5 }`).

**Interfaces (produces):** `fetchCadPrices(coinIds: string[], fetchImpl?: typeof fetch): Promise<Map<string, number>>`. Errors in plain words: network failure "Could not reach CoinGecko.", 429 "CoinGecko is busy; try again in a minute.", other non-200 "CoinGecko answered <status>.", non-object body "CoinGecko sent an answer Magpie could not read.". Entries without a numeric `cad` are left out.

- [ ] Tests with a fake fetch: URL has sorted, de-duplicated ids and `vs_currencies=cad` and nothing else; each error; malformed entry skipped. The existing files round-trip test now carries `crypto`.
- [ ] Fail, implement, pass.

### Task 3: Store

**Files:** modify `src/lib/state/app.svelte.ts`, `src/lib/state/app.test.ts`.

**Interfaces (produces):**
- `Edit` gains `{ table; id; revive: Partial<Row> }`: first apply and redo patch `{ ...revive, deleted: false }`, undo patches `{ deleted: true }`.
- `priceFetcher: (ids: string[]) => Promise<Map<string, number>>` test seam, default `fetchCadPrices`.
- `setCrypto(accountId: string, crypto: CryptoHolding | undefined): Promise<void>` (undoable patch).
- `updatePrices(today?: IsoDate): Promise<{ updated: number; missing: string[] }>`: throws the client's error; one undo entry; records device key `pricesLastRun = today` on success.
- `refreshPricesDaily(today?: IsoDate): Promise<void>`: no-op without crypto accounts or when `pricesLastRun === today`; swallows fetch errors without marking the day; writes with `writeBatch` (no undo). Called at the end of `syncThenSweep`.
- Row shape for a create: `{ accountId, date, payeeId, memo, amount, cleared: 'cleared', status: 'ok', source: { kind: 'manual', batchId: 'prices' }, lines: [{ amount, memo: '', categoryId? }] }`, payee and category from `settings.adjustment` (fallback payee "Balance adjustment"). Live row: patch amount, lines, memo, payeeId (amount 0 → tombstone). Tombstoned on disk (`repo.existingIds`) and amount ≠ 0 → revive with the same fields. Not on disk and amount 0 → nothing.

- [ ] Tests: two updates same day → one row, balance = units × second price; undo restores the first row's amount, a second undo removes it; delete the day row then update → revived; units 0 → balance 0; unknown id in `missing`; daily refresh runs once per day, a throwing fetcher writes nothing and leaves the day unmarked; no crypto → fetcher never called.
- [ ] Fail, implement, pass.

### Task 4: UI and e2e

**Files:** modify `src/lib/ui/LedgerView.svelte` (crypto summary and form beside "Set balance"; testids `crypto-edit`, `crypto-coin`, `crypto-units`, `crypto-save`, `crypto-remove`, `crypto-summary`, `crypto-error`), `src/lib/ui/AccountsView.svelte` (`update-prices` button and "Prices from CoinGecko" link to https://www.coingecko.com when any account has `crypto`; toast), `src/lib/ui/SettingsView.svelte` (privacy text names api.coingecko.com and that it is sent coin names only); create `e2e/crypto.spec.ts`.

- [ ] e2e: stub `https://api.coingecko.com/api/v3/simple/price**`; seed; Brokerage gets bitcoin 0.5; no update button before, one after; update at 50,000 → working `$25,000.00` and memo `0.5 BTC @ $50,000.00`; update at 60,000 → `$30,000.00`, still one price row; the stub saw `ids=bitcoin&vs_currencies=cad` only.
- [ ] Full gates; update `docs/HANDOFF.md`; commit.
