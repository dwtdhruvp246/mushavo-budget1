# Budgeting currencies

Mushavo supports 153 currencies for bills, payments, budgets and cash accounts. The catalogue uses the current territorial tender codes in Unicode CLDR and the accounting minor units in ISO 4217. The snapshot is dated 29 November 2026. The registry, English names and country lookup data ship with the app, including countries that use more than one currency.

- [SIX currency code maintenance and amendments](https://www.six-group.com/en/products-services/financial-information/market-reference-data/data-standards.html)
- [Unicode CLDR currency validity](https://github.com/unicode-org/cldr/blob/main/common/validity/currency.xml)
- [Unicode regional currency data](https://github.com/unicode-org/cldr-json/blob/main/cldr-json/cldr-core/supplemental/currencyData.json)
- [Unicode data license](unicode-license.txt)

Customers select a default and additional budgeting currencies at signup. Approval carries the selection into their Personal workspace. Account Settings can change it from any workspace. Shared workspace owners can also set their workspace’s entry default. Removed currencies remain in reports wherever there are original records. Each bill and cash account retains its currency. A transfer records the actual debit and credit amounts. A closed period can be reported in each recorded currency. Public plan prices use the active published price for the selected billing period. The homepage example uses USD.

Dashboard and Reports translate the selected month’s bills into the customer’s default currency using a shared CurrencyAPI USD snapshot. The calculator and foreign-currency Cashbook balance estimates use the same timestamp and rates. The three monthly totals round once at the target currency’s accounting precision. Missing quotes make affected estimates unavailable. Old snapshots retain their date and display a stale notice after 48 hours. The original ledger and CSV stay in their recorded units.

The scheduled Worker under `workers/exchange-rates/` keeps one snapshot in the dedicated Cloudflare D1 database. Its encrypted secret is named `CURRENCYAPI_KEY`. Apply `schema.sql` and bind that database as `FX_RATES` to the Worker and to the production Pages project. The schedule runs at 07:30 and 19:30 UTC. A database claim caps the whole app at two provider attempts a day, including failures. For a failed first install with an empty cache, an operator can set `FX_INITIAL_RECOVERY_SLOT` to the current UTC morning slot to bring that evening’s attempt forward once. The reserved evening then skips automatically. Remove the setting after recovery. The Pages endpoint verifies the requesting customer with Supabase and returns only the requested codes. Preview builds and tests use isolated fixtures.

To update the catalogue, check the current SIX amendments and CLDR tender dates. Record changes in `dist/currency-data.js` and a new migration. Keep retired codes and their original precision available to existing records and exports when retiring a code from new entry. Run `tests/currencies.cjs` and the isolated financial suites. Review the currency count in public copy when the set changes.
