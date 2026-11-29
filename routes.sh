#!/bin/sh
set -eu
mkdir -p dist/assets
cp "MUSHAVO BUDGET WB2.png" dist/assets/mushavo-budget.png
cp "MUSHAVO M BUDGET.png" dist/assets/mushavo-m-budget.png
node scripts/build-routes.cjs
