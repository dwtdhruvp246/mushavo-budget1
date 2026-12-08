#!/usr/bin/env bash
set -euo pipefail
umask 077
repo=$(cd "$(dirname "$0")/.." && pwd)
sandbox=$(mktemp -d)
suffix=$(basename "$sandbox" | tr -cd 'a-z0-9' | tail -c 12)
source_project="mb-audit-src-$suffix"
restore_project="mb-audit-restore-$suffix"
active=
finish_stack() {
  if [[ -n "$active" ]]; then
    (cd "$sandbox/$active" && supabase stop --no-backup >/dev/null)
    active=
  fi
}
cleanup() { finish_stack; rm -rf -- "$sandbox"; }
trap cleanup EXIT
start_stack() {
  active=$1
  local confirm_email=$2
  mkdir "$sandbox/$active"
  (
    cd "$sandbox/$active"
    supabase init >/dev/null
    # Match hosted Auth: this version supports PKCE for both signup and confirmation resends.
    mkdir -p supabase/.temp
    printf '%s' 'v2.199.0' >supabase/.temp/gotrue-version
    sed -i 's|^additional_redirect_urls = .*|additional_redirect_urls = ["http://127.0.0.1:3000/confirm-email/", "http://127.0.0.1:3000/account-link/"]|' supabase/config.toml
    sed -i '/^\[auth.mfa.totp\]$/,/^\[/s/^\(enroll_enabled\|verify_enabled\) = .*/\1 = true/' supabase/config.toml
    sed -i '/^\[auth.rate_limit\]$/,/^\[/s/^email_sent = .*/email_sent = 8/' supabase/config.toml
    sed -i "/^\\[auth.email\\]$/,/^\\[/s/^enable_confirmations = .*/enable_confirmations = $confirm_email/" supabase/config.toml
    cat >>supabase/config.toml <<'HOOK'

[auth.hook.custom_access_token]
enabled = true
uri = "pg-functions://postgres/public/mushavo_access_token_hook"
HOOK
    # Each stack has a distinct Docker project. The recovery client accepts loopback API URLs only.
    supabase start -x studio,imgproxy,edge-runtime,realtime,logflare,vector,postgres-meta,supavisor >"$sandbox/start.log"
    supabase status -o json >"$sandbox/$active.json"
  )
}
in_db() {
  docker exec -i "supabase_db_$active" sh -c 'export PGPASSWORD="$POSTGRES_PASSWORD"; exec "$@"' sh "$@"
}
db() { in_db psql -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -U supabase_admin -d postgres "$@"; }
migrate() {
  for migration in "$repo"/migrations/*.sql; do
    if [[ "$active" == "$source_project" && "${migration##*/}" == 007_cash_requests.sql ]]; then
      db -v before_upgrade=true <"$repo/tests/cash_upgrade.sql" >/dev/null
      db <"$migration"
      db -v before_upgrade=false <"$repo/tests/cash_upgrade.sql" >/dev/null
      echo "Cashbook upgrade preserved the original account and entry."
    elif [[ "$active" == "$source_project" && "${migration##*/}" == 009_world_currencies.sql ]]; then
      db -v before_upgrade=true <"$repo/tests/currency_upgrade.sql"
      db <"$migration"
      db -v before_upgrade=false <"$repo/tests/currency_upgrade.sql"
      echo "Currency upgrade preserved original USD and ZAR history."
    elif [[ "$active" == "$source_project" && "${migration##*/}" == 012_self_service_signup.sql ]]; then
      node "$repo/tests/account_admission.cjs" "$sandbox/$active.json" before-upgrade "$sandbox/waiting.json"
      db -v before_upgrade=true <"$repo/tests/self_service_upgrade.sql"
      db <"$migration"
      db -v before_upgrade=false <"$repo/tests/self_service_upgrade.sql"
      echo "Self-service upgrade admitted waiting customers and preserved staff and revoked accounts."
    else
      db <"$migration"
    fi
  done
  db -c "notify pgrst, 'reload schema';"
}
recovery() { node "$repo/tests/receipt_recovery.cjs" "$1" "$sandbox" "$sandbox/$active.json"; }

start_stack "$source_project" true
migrate
node "$repo/tests/account_admission.cjs" "$sandbox/$active.json" after-upgrade "$sandbox/waiting.json"
sql_failures=()
for suite in connected_budget financial_flow shared_cashbook world_currencies currency_preferences dashboard_payments payment_responsibility cashbook_ledger workspace_billing family_hub support_ticket_visibility business_ledger staff_navigation staff_record_details staff_price_detail public_plan_comparison staff_mfa public_contact account_deletion; do
  if db <"$repo/tests/$suite.sql" >/dev/null; then
    echo "$suite SQL checks passed on the fresh local schema."
  else
    sql_failures+=("$suite")
    echo "::error::$suite SQL checks failed."
  fi
done
node "$repo/tests/account_admission.cjs" "$sandbox/$active.json" confirm-email
recovery backup
in_db pg_dump -h 127.0.0.1 -U supabase_admin -d postgres --data-only --disable-triggers \
  --no-owner --no-privileges --table=auth.users --table=auth.identities \
  --table=public.users --table=public.staff --table=public.workspaces --table=public.bills --table=public.payments >"$sandbox/fixture.sql"
backup_time=$(date +%s)
finish_stack

restore_start=$(date +%s)
start_stack "$restore_project" false
migrate
db <"$sandbox/fixture.sql" >/dev/null
recovery restore
now=$(date +%s)
echo "Synthetic restore completed in $((now-restore_start))s. Fixture backup age at verification was $((now-backup_time))s."
node "$repo/tests/account_admission.cjs" "$sandbox/$active.json" immediate

if ((${#sql_failures[@]})); then
  echo "Failed SQL suites: ${sql_failures[*]}" >&2
  exit 1
fi
