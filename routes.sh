#!/bin/sh
set -eu
node scripts/pages-config.cjs
node scripts/build-routes.cjs
node tests/currencies.cjs
node tests/exchange.cjs
node tests/rate-cache.mjs
node tests/ui.cjs
node tests/signin.cjs
node tests/staff_overview.cjs
node tests/financial_views.cjs
node tests/release_config.cjs
