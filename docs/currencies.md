# Budgeting currencies

Mushavo supports 153 currencies for bills, payments, budgets and cash accounts. The catalogue uses the current territorial tender codes in Unicode CLDR and the accounting minor units in ISO 4217. The snapshot is dated 29 November 2026. The registry, English names and country lookup data ship with the app, including countries that use more than one currency.

- [SIX currency code maintenance and amendments](https://www.six-group.com/en/products-services/financial-information/market-reference-data/data-standards.html)
- [Unicode CLDR currency validity](https://github.com/unicode-org/cldr/blob/main/common/validity/currency.xml)
- [Unicode regional currency data](https://github.com/unicode-org/cldr-json/blob/main/cldr-json/cldr-core/supplemental/currencyData.json)
- [Unicode data license](unicode-license.txt)

The owner chooses a budgeting currency at signup and can change a workspace’s default in Settings. Each bill and cash account retains its currency. A transfer records the actual debit and credit amounts. A closed period can be reported in each recorded currency. Public plan prices use the active published price for the selected billing period. The homepage example uses USD.

To update the catalogue, check the current SIX amendments and CLDR tender dates. Record changes in `dist/currency-data.js` and a new migration. Keep retired codes and their original precision available to existing records and exports when retiring a code from new entry. Run `tests/currencies.cjs` and the isolated financial suites. Review the currency count in public copy when the set changes.
