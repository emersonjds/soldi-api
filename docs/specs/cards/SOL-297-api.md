# SOL-297 (API): optional card limit

A card may store its limit as a reminder for its owner. Order: API, then web, then app, because request bodies are
strict and an older API answers 422 to `credit_limit`.

## Rules

| # | Input | Result |
|---|---|---|
| R1 | Absent or `null` on create | No limit |
| R2 | Absent on edit | Keeps the current one, so an older client never erases it |
| R3 | `null` on edit | Clears it |
| R4 | `0.01` to `9999999999.99` | Saved, answered with two places |
| R5 | `0` or negative | 422 on `credit_limit`, `must be greater than zero` |
| R6 | More than two decimal places, or `10000000000` and up | 422 on `credit_limit`, never rounded |
| R7 | Any value on a bill without `closing_day` | 422 on `credit_limit`, `only a card has a limit` |
| R8 | Another person's card | 404 |

R9: the limit enters no sum, balance, projection or report. No answer carries what is left of it or a percentage, and a
fatura above it changes nothing.

## Contract

`credit_limit`, decimal string or null, optional in `Bill`, `CreateBill` and `UpdateBill`. Nothing else changes.

## Migration

`0006_card_credit_limit`: one nullable `NUMERIC(12,2)` column on `recurring_bills` and one check, above zero and only
with `closing_day`. No table rewrite. The previous version names its columns on every read and write, so it keeps working
on the new table. The limit leaves with its row when the account is deleted.

## Tests

- `bills/__tests__/unit/domain.test.ts`: bounds, messages, conta fixa.
- `bills/__tests__/integration/routes.test.ts`: create with and without; edit sets, keeps and clears; refusals store
  nothing; another person's card; months, forecast, fatura and year report equal before and after a limit below the fatura.
- `shared/db/__tests__/integration/migrate.test.ts`: a stored card survives, the previous version's insert works, the
  check refuses 0 and a limit on a conta fixa.
