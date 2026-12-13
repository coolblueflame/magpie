# Crypto prices: CAD value from an amount held

Short design, 2026-12-12. Extends spec §4.8 (balance adjustments on tracking accounts).

## Intent

The owner holds small amounts of a few coins in tracking accounts. Keeping their CAD value
current means looking up each price and typing a new balance into "Set balance". The goal:
record how much of a coin an account holds, and let Magpie fetch CAD prices and write the
balance adjustment itself, on a button and at most once a day on opening the app.

- **Goals:** one click (or none) brings every crypto account to `amount held × CAD price`;
  the change is the existing reporting-only adjustment, so the budget never sees it.
- **Non-goals:** quantities on individual transactions, cost basis, capital gains, price
  charts beyond what adjustment rows already give, any exchange account link.
- **Anti-goals:** rewriting past rows when the amount held changes (history keeps the CAD
  value it had); sending anything but coin ids to the price source; an undo toast popping up
  because the app was opened.

## Decided with the owner

- The crypto accounts are tracking (off-budget) accounts; the owner has already moved them.
- One "amount held" figure per account, edited by hand after a buy or sell. Editing it
  changes nothing until the next price update, which writes a row dated that day.
- Both triggers: an "Update prices" button, and a refresh at most once a day when the app
  opens or the tab becomes visible.
- Prices come from CoinGecko's keyless public API.

## Approaches considered

1. **CoinGecko keyless API (picked).** Probed 2026-12-12: `GET
   https://api.coingecko.com/api/v3/simple/price?ids=…&vs_currencies=cad` answered 200 with
   `access-control-allow-origin: *`, and the ids `bitcoin`, `bitcoin-cash`,
   `bitcoin-cash-sv`, `litecoin` all resolved in CAD. Its docs give a rate limit near 5
   calls a minute, call the keyless tier "not suitable for production", and require
   attribution. One batched call a day is far inside that; attribution is a link beside the
   button. Risk: the keyless tier could be withdrawn; the failure mode is a toast and nothing
   written.
2. **The owner's exchange (Robinhood, which absorbed Coinsquare).** Rejected: its Crypto
   Trading API is for customers in the United States only, quotes USD pairs, and needs an
   Ed25519 private key signing every request, a secret a static page cannot hold.
   coinsquare.io refused connections.
3. **Manual price per coin.** No network; the owner types one CAD price per coin and every
   account holding it updates. Kept as the fallback if CoinGecko goes away, not built now.

## Design

- **Data.** `Account.crypto?: { coinId: string; units: number; payeeName: string;
  categoryId?: string }` (`coinId` is CoinGecko's id; `units` the amount held; payee and
  reporting-only category for this account's price rows, prefilled from another holding or
  Set balance's last choice but then kept on the holding, so a later Set balance on another
  account never changes how price moves are booked). An optional field on an existing synced row, like
  `Account.loan`: patches are partial, so an older build keeps it, and no `SCHEMA_VERSION`
  bump is needed. A sync round-trip test with the field populated pins that.
- **Domain** (`src/lib/domain/crypto.ts`, pure, tested): given accounts, transactions, a
  price map and today's date, return per account with `crypto` set, not closed, and a price
  present: the id `px_<accountId>_<YYYY-MM-DD>`, the target cents `round(units × price ×
  100)`, and the amount the day's row must carry: target minus the working balance without
  that day's row. A memo such as `0.05 BTC @ $68,646.00` keeps the amount and price on the
  row, so history explains itself after the amount held changes.
- **One row per account per day.** The deterministic id means a second update the same day,
  or a second device, replaces the day's row instead of stacking another (the interest rows'
  trick, spec §4.8). A day whose row would be $0 writes nothing, or removes that day's row.
- **Store.** `updatePrices()` fetches once for every distinct coin, then writes all rows in
  one `commitEdits` batch with each holding's own payee and category: one undo entry. The daily refresh
  runs from the existing pull-then-sweep hook after the pull, so it sees a row another device
  wrote; it writes through the no-undo path the interest sweep uses, and records the date it
  last ran in the device table (per device, never synced). A failed fetch on the daily path
  is silent and retried on the next visit.
- **Price client** (`src/lib/prices/coingecko.ts`): one `fetch`, returns `Map<coinId,
  number>`, throws a plain-words error on non-200 or a malformed body. e2e stubs it with
  `context.route`.
- **UI.** Ledger header of a tracking account: "Crypto" shows `0.05 BTC` and edits coin id
  and amount held (with a short suggestion list of common coin ids). Accounts screen: an
  "Update prices" button when any account has `crypto`, with "Prices from CoinGecko" linked
  beside it and a toast giving what changed or why it failed. Settings privacy text names
  api.coingecko.com as a second destination and what it is sent (coin ids only).

## Left to the builder

- Exact placement and styling of the controls; the suggestion list's contents.
- Whether "Update prices" also lives on the ledger header.
- How a tombstoned day row is revived (patch `deleted: false` versus skip), following how
  `commitEdits` treats a create over an existing id.
