#!/usr/bin/env bash
set -euo pipefail
umask 077
repo=$(cd "$(dirname "$0")/.." && pwd)
node "$repo/tests/account_mail.mjs"
sandbox=$(mktemp -d)
suffix=$(basename "$sandbox" | tr -cd 'a-z0-9' | tail -c 12)
source_project="mb-audit-src-$suffix"
restore_project="mb-audit-restore-$suffix"
mail_project="mb-audit-mail-$suffix"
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
    # Avoid a collision with outbound connections on ephemeral port 54324.
    # The isolated clients use the actual mailbox URL from supabase status.
    sed -i -E 's/^port = 54324([[:space:]]*)$/port = 24324\1/' supabase/config.toml
    if [[ "$active" == "$mail_project" ]]; then
      # The dedicated stack accepts SMTP on loopback. No external relay,
      # publisher config, email hook or reminder endpoint is installed.
      sed -i -E '/^\[(inbucket|mailpit)\]$/,/^\[/ { /^smtp_port[[:space:]]*=/d; }' supabase/config.toml
      sed -i -E '/^\[(inbucket|mailpit)\]$/a smtp_port = 24325' supabase/config.toml
      grep -q '^smtp_port = 24325$' supabase/config.toml
    fi
    # Match hosted Auth: this version supports PKCE for both signup and confirmation resends.
    mkdir -p supabase/.temp
    printf '%s' 'v2.199.0' >supabase/.temp/gotrue-version
    sed -i 's|^additional_redirect_urls = .*|additional_redirect_urls = ["http://127.0.0.1:3000/confirm-email/", "http://127.0.0.1:3000/account-link/"]|' supabase/config.toml
    sed -i '/^\[auth.mfa.totp\]$/,/^\[/s/^\(enroll_enabled\|verify_enabled\) = .*/\1 = true/' supabase/config.toml
    sed -i '/^\[auth.rate_limit\]$/,/^\[/s/^email_sent = .*/email_sent = 16/' supabase/config.toml
    sed -i "/^\\[auth.email\\]$/,/^\\[/s/^enable_confirmations = .*/enable_confirmations = $confirm_email/" supabase/config.toml
    # These templates exist only in disposable, confirmation-enabled stacks. Keep the
    # original Auth URL for the legacy callback suite alongside our new path.
    if [[ "$active" == "$source_project" || "$active" == "$mail_project" ]]; then
      mkdir -p supabase/templates
      cat >supabase/templates/confirm-fixture.html <<'MAIL'
<a href="{{ .ConfirmationURL }}">Legacy</a>
<a href="http://127.0.0.1:3000/email/confirm/#token_hash={{ .TokenHash }}">Confirm email</a>
MAIL
      cat >supabase/templates/reset-fixture.html <<'MAIL'
<a href="http://127.0.0.1:3000/email/reset/#token_hash={{ .TokenHash }}">Reset password</a>
MAIL
      cat >>supabase/config.toml <<'MAIL'

[auth.email.template.confirmation]
subject = "Local confirmation fixture"
content_path = "./supabase/templates/confirm-fixture.html"
[auth.email.template.recovery]
subject = "Local recovery fixture"
content_path = "./supabase/templates/reset-fixture.html"
MAIL
    fi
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
    elif [[ "$active" == "$source_project" && "${migration##*/}" == 099_family_privacy.sql ]]; then
      db -v before_upgrade=true <"$repo/tests/family_privacy_upgrade.sql"
      db <"$migration"
      db -v before_upgrade=false <"$repo/tests/family_privacy_upgrade.sql"
      echo "Family privacy upgrade verified existing workspace access and records."
    elif [[ "$active" == "$source_project" && "${migration##*/}" == 100_policy_refresh.sql ]]; then
      db -v before_upgrade=true <"$repo/tests/policy_refresh_upgrade.sql"
      db <"$migration"
      db -v before_upgrade=false <"$repo/tests/policy_refresh_upgrade.sql"
      echo "Policy refresh preserved existing and pending receipts and required a new decision."
    else
      db <"$migration"
    fi
  done
  db -c "notify pgrst, 'reload schema';"
}
recovery() { node "$repo/tests/receipt_recovery.cjs" "$1" "$sandbox" "$sandbox/$active.json"; }

# Customer budgets and their billing state. Auth identity/factor rows are distinct from
# customer access, workspace settings and membership. Receipt bytes use Storage separately.
# Keep the staff-maintained destinations and their revisions. Exclude mail
# activation, review markers, delivery queues, old sessions, browser checkout
# handoffs and verification codes.
budget_tables=(
  auth.users auth.identities auth.mfa_factors public.users public.staff public.workspaces
  mushavo_internal.account_policy mushavo_internal.identity_scope
  mushavo_internal.android_release_history mushavo_internal.staff_grant_reviews
  public.billing_catalog mushavo_internal.plan_feature_display mushavo_internal.payment_methods mushavo_internal.payment_method_changes
  public.prices mushavo_internal.business_registration mushavo_internal.payment_instruction_requests public.invoices mushavo_internal.billing_history
  mushavo_internal.savings_goals mushavo_internal.savings_goal_actions mushavo_internal.policy_acceptances
  mushavo_internal.pending_signup_agreements mushavo_internal.mailbox_changes
  public.members public.invites mushavo_internal.company_membership_proof
  mushavo_internal.removed_family_members public.reminder_preferences
  mushavo_internal.reminder_prompt_delays
  mushavo_internal.business_notice_routing mushavo_internal.business_notice_preferences mushavo_internal.business_invitation_settings
  public.accounts public.movements mushavo_internal.cashbook_edits mushavo_internal.cash_requests public.budgets mushavo_internal.business_budget_revisions public.requests
  public.bills public.bill_schedule_versions public.bill_occurrences public.bill_amount_adjustments public.payments
  mushavo_internal.personal_payment_edits
  public.set_aside_targets public.set_aside_entries public.statement_imports public.statement_lines
  public.statement_matches public.payment_voids public.payday_plans public.payday_plan_accounts
  public.bill_funding_rules public.expected_inflows public.payment_cash_treatments
  public.business_setup public.business_income mushavo_internal.business_commands
  mushavo_internal.business_accounts mushavo_internal.business_entries
  mushavo_internal.business_checks mushavo_internal.business_opening_history mushavo_internal.business_opening_drafts
  mushavo_internal.business_audit_events
  mushavo_internal.closures mushavo_internal.closure_events mushavo_internal.closure_notices
)
budget_fingerprints() {
  db -At -v tables="${budget_tables[*]}" -v phase="$1" <<'SQL'
set timezone='UTC';
select format($query$
  select %L, count(*), encode(sha256(convert_to(coalesce(
    string_agg(contents, E'\n' order by contents collate "C"),''),'UTF8')),'hex')
  from (select (%s)::text as contents from %s as r) as rows
$query$, name,
  case when :'phase'='source' and name='public.reminder_preferences' then
    $projection$to_jsonb(r) || '{"enabled":false,"verified_at":null,"verified_address_hash":null}'::jsonb$projection$
  else 'to_jsonb(r)' end, name::regclass)
from unnest(string_to_array(:'tables',' ')) as t(name) order by name collate "C"
\gexec
select format('select %L, last_value, is_called from %s', sequence_name, sequence_name::regclass)
from (values (pg_get_serial_sequence('mushavo_internal.billing_history','id')),
             (pg_get_serial_sequence('mushavo_internal.closure_events','id'))) as seq(sequence_name) order by sequence_name
\gexec
SQL
}
restore_budget() {
  [[ "$active" == "$restore_project" ]] || return 1
  # Restore existing rows without rerunning signup, accounting or schedule triggers.
  # PostgreSQL's internal FK triggers stay enabled throughout the dependency-ordered
  # COPY. Any missing referenced row aborts the entire transaction.
  {
    cat <<'SQL'
do $$begin
  if exists(select from auth.users) or exists(select from public.workspaces)
     or exists(select from public.prices) or exists(select from public.invoices)
     or (select count(*) from mushavo_internal.android_release_history)<>1
     or not exists(select from mushavo_internal.android_release_history where revision=0 and mode='off')
     or exists(select from mushavo_internal.payment_instruction_requests)
     or exists(select from mushavo_internal.browser_checkouts)
     or exists(select from mushavo_internal.identity_scope)
     or exists(select from mushavo_internal.business_registration)
     or not exists(select from mushavo_internal.account_policy where singleton and not separated)
     or exists(select from mushavo_internal.plan_feature_display)
     or exists(select from mushavo_internal.payment_method_changes)
     or (select count(*) from mushavo_internal.payment_methods)<>5
     or exists(select from mushavo_internal.payment_methods
       where country is distinct from 'ZW' or enabled or revision<>0 or details<>'{}'::jsonb)
     or exists(select from vault.secrets where name='mushavo_reminder_endpoint')
     or not exists(select from mushavo_internal.payment_mail_config where singleton and enabled_at is null)
     or not exists(select from mushavo_internal.subscription_mail_config where singleton and enabled_at is null)
     or not exists(select from mushavo_internal.notice_mail_config where singleton and enabled_at is null)
     or exists(select from mushavo_internal.notice_mail)
     or exists(select from mushavo_internal.staff_grant_reviews)
     or exists(select from mushavo_internal.billing_history) then
    raise exception 'Recovery destination must be a newly migrated, empty fixture'; end if;
end$$;
-- Replace plans, ZW payment method defaults and the disabled Android
-- revision with their backed-up histories in the same transaction.
delete from mushavo_internal.account_policy;
delete from mushavo_internal.android_release_history;
delete from public.billing_catalog;
delete from mushavo_internal.payment_methods;
create temporary table budget_triggers on commit drop as
  select tgrelid::regclass as relation, tgname, tgenabled from pg_trigger
  where not tgisinternal and tgenabled in ('O','A')
    and tgrelid=any(string_to_array(:'tables',' ')::regclass[]);
select format('alter table %s disable trigger %I',relation,tgname) from budget_triggers
\gexec
SQL
    cat "$sandbox/fixture.sql"
    cat <<'SQL'
-- An enabled subscription requires a working unsubscribe key. Keys and outbound
-- jobs belong to the old environment. Keep the chosen time/zone and require a
-- fresh opt-in before this installation can queue anything for the recipient.
update public.reminder_preferences set enabled=false,verified_at=null,verified_address_hash=null
where enabled or verified_at is not null or verified_address_hash is not null;
set constraints all immediate;
select format('alter table %s enable %s trigger %I',relation,
  case when tgenabled='A' then 'always' else '' end,tgname) from pg_temp.budget_triggers
\gexec
-- Rebuild only open work after the trigger-free restore. Do not replay deliveries.
select mushavo_internal.seed_staff_alerts();
do $$begin
  if not exists(select from mushavo_internal.closures c join mushavo_internal.closure_events e
      on e.request_id=c.id where c.id='98000000-0000-4000-8000-000000000024'
      and c.status='Cancelled' and e.action='Cancelled')
    then raise exception 'Cancelled request or its audit entry missing after restore'; end if;
end$$;
do $$begin
  if not exists(select from mushavo_internal.business_audit_events
      where section='Team' and action='Invitation created' and not legacy)
    then raise exception 'Business invitation history missing from restored journal'; end if;
  if exists(select from public.invoices i where i.status='In review' and not exists
      (select from mushavo_internal.staff_alerts where kind='invoice' and source=i.id::text and state='action'))
    or exists(select from mushavo_internal.payment_instruction_requests r where closed_at is null and not exists
      (select from mushavo_internal.staff_alerts where kind='instructions' and source=r.id::text and state='action'))
  then raise exception 'An open Finance request is missing from the restored inbox'; end if;
end$$;
SQL
  } | db --single-transaction -v tables="${budget_tables[*]}" -f - >/dev/null
}

start_stack "$source_project" true
migrate
# New suites activate separate accounts inside rollback-only transactions.
# Run both even if one fails. No production scheduler or mail gateway is used.
sql_failures=()
for check in company_invitations company_invitation_inbox recovery_codes; do
  if db <"$repo/tests/$check.sql" >/dev/null; then
    echo "$check SQL checks passed in isolated PostgreSQL."
  else
    sql_failures+=("$check")
    echo "::error::$check SQL checks failed."
  fi
done
# Never print operational IDs. First run the unmodified report against the
# migrated schema, then test boundary cases with synthetic temporary tables.
report="$repo/scripts/retention-review.sql"
db -At <"$report" >/dev/null
{
  cat "$repo/tests/retention_review.sql"
  sed -e 's/mushavo_internal\./pg_temp./g' -e 's/public\./pg_temp./g' "$report"
} | db -At | awk -F '|' '
  $1=="initial review" && $3=="historic" && $4=="2012-02-29" && $5=="2012-03-30" {old++}
  $1=="initial review" && $3=="recent" && $6~/within 30 days/ {recent++}
  $1=="restricted history" && $3=="historic" && $5=="2014-02-28" {history++}
  $1=="reconcile closure" && $3=="detached" && $4=="" && $5=="" {detached++}
  $1=="support age screen" && $3=="old" && $5=="2012-04-02" && $6~/Confirm actual/ {ticket++}
  $1=="support age screen" && $3=="support" && $5=="2011-01-01" {enquiry++}
  $1=="finance age screen" && $3=="approved" && $5=="2016-01-04" && $6~/Finance to confirm/ {invoice++}
  END {if (NR!=7 || old!=1 || recent!=1 || history!=1 || detached!=1 || ticket!=1 || enquiry!=1 || invoice!=1) {
    print "Retention review scope or dates changed." > "/dev/stderr"
    exit 1
  }}'
echo "Read-only retention review passed for completed closures, Support and invoice age checks."
node "$repo/tests/account_admission.cjs" "$sandbox/$active.json" after-upgrade "$sandbox/waiting.json"
for suite in browser_checkout reminder_prompt reminder_zone_offsets reminder_minute reports_access archive_schedules reverse_payment archive_notices renewal_dates renewal_notices payment_methods payment_countries payment_instruction_requests payment_notifications subscription_mail connected_budget financial_flow shared_cashbook world_currencies currency_preferences dashboard_payments payment_responsibility personal_payment_edits cashbook_ledger cashbook_edits cashbook_payments cashbook_access workspace_billing family_hub support_ticket_visibility business_ledger business_purchases business_settlements business_claimant business_expiry business_accounts business_daily_checks business_openings business_reimbursement_controls business_first_record company_settings business_review_history business_receipts business_approvals_phase1 business_reconcile_phase1 business_schedules_phase1 business_periods_phase1 business_income_phase1 staff_navigation staff_search staff_finance_report staff_workspace_switch staff_notifications staff_admin_alerts staff_record_details staff_price_detail public_plan_comparison plan_feature_display plan_availability staff_mfa android_updates android_push android_push_events android_push_dispatch payment_dates finance_sale_types android_inbox android_push_test subscription_changes grant_review savings_goals subscription_activity policy_acceptance public_contact account_deletion notice_push notice_mail business_finance_notices business_notice_delivery business_inbox business_alert_edits business_budget_revisions business_audit_access business_audit_team business_audit_finance closure_workspace closure_mail closure_export closure_flow closure_access closure_wake; do
  if db <"$repo/tests/$suite.sql" >/dev/null; then
    echo "$suite SQL checks passed on the fresh local schema."
  else
    sql_failures+=("$suite")
    echo "::error::$suite SQL checks failed."
  fi
done
node "$repo/tests/notice_inbox.mjs" "$sandbox/$active.json" "$active"
node "$repo/tests/payment_inbox.mjs" "$sandbox/$active.json" "$active"
node "$repo/tests/account_admission.cjs" "$sandbox/$active.json" confirm-email
node "$repo/tests/subscription_inbox.mjs" "$sandbox/$active.json" "$active"
node "$repo/tests/reminder_inbox.mjs" "$sandbox/$active.json" "$active"
# Run only on the disposable source project. Age the fictional email
# without waiting an hour or altering Auth expiry or signing settings.
[[ "$active" == "$source_project" ]]
node "$repo/tests/account_email_backend.cjs" "$sandbox/$active.json" verify
db -c "update auth.users set confirmation_sent_at=now()-interval '2 days'
  where email='fixture-email-aged@example.com' and email_confirmed_at is null"
node "$repo/tests/account_email_backend.cjs" "$sandbox/$active.json" expired
recovery backup
db <<'SQL'
-- Preserve the three-day prompt delay independently of the disabled mail
-- queue. The fingerprint comparison below checks the timestamp as well.
do $$begin
  insert into mushavo_internal.reminder_prompt_delays(workspace_id,recipient,remind_at)
    select w.id,w.owner_id,statement_timestamp()+interval '72 hours'
      from public.workspaces w join public.users u on u.user_id=w.owner_id
      where w.kind='Personal' and not exists(
        select from public.reminder_preferences r where r.workspace_id=w.id and r.recipient=w.owner_id)
      order by w.id limit 1;
  if not found then raise exception 'Missing reminder prompt recovery fixture'; end if;
end$$;
-- Seed a private display override on the disposable recovery source only.
insert into mushavo_internal.plan_feature_display(plan,revision,display_features,changed_by)
values ('Family',3,'[{"label":"Fixture only","scope":"","available":true,"visible":false}]',
  '10100000-0000-4000-8000-000000000027');
SQL
# A cancelled fixture exercises both the request and its append-only journal.
db -c "insert into mushavo_internal.closures(id,user_id,kind,status)
  select '98000000-0000-4000-8000-000000000024',user_id,'account','Cancelled'
  from public.users order by user_id limit 1"
reminder_preference=$(db -At -v source=true -f - <"$repo/tests/reminder_recovery.sql")
budget_fingerprints source >"$sandbox/budget-before"
dump_tables=()
for table in "${budget_tables[@]}"; do dump_tables+=(--table="$table"); done
billing_sequence=$(db -Atc "select pg_get_serial_sequence('mushavo_internal.billing_history','id')::regclass")
dump_tables+=(--table="$billing_sequence")
closure_sequence=$(db -Atc "select pg_get_serial_sequence('mushavo_internal.closure_events','id')::regclass")
dump_tables+=(--table="$closure_sequence")
in_db pg_dump -h 127.0.0.1 -U supabase_admin -d postgres --data-only \
  --no-owner --no-privileges "${dump_tables[@]}" >"$sandbox/fixture.sql"
backup_time=$(date +%s)
finish_stack

restore_start=$(date +%s)
start_stack "$restore_project" false
migrate
restore_budget
budget_fingerprints restore >"$sandbox/budget-after"
if ! cmp -s "$sandbox/budget-before" "$sandbox/budget-after"; then
  echo "::error::Restored budget table counts or data differ from the source." >&2
  exit 1
fi
echo "Verified ${#budget_tables[@]} restored budget, billing and access tables, including disabled reminder opt-ins, a cancelled closure, and both journal sequences."
db -v source=false -v preference="$reminder_preference" -f - <"$repo/tests/reminder_recovery.sql" >/dev/null
echo "Verified independent ZW and ZA payment settings and revision history, empty disabled mail queues, and fresh bill reminder opt-in."
recovery restore
node "$repo/tests/closure_live.mjs" "$sandbox/$active.json" "$active"
now=$(date +%s)
echo "Synthetic restore completed in $((now-restore_start))s. Fixture backup age at verification was $((now-backup_time))s."
node "$repo/tests/account_admission.cjs" "$sandbox/$active.json" immediate

# Start a clean, confirmation-enabled project for invitation and recovery
# delivery. No cutover, pending orders or outbox state cross test boundaries.
finish_stack
start_stack "$mail_project" true
migrate
[[ "$active" == "$mail_project" ]]
db -Atc "select mushavo_internal.activate_account_separation()" >/dev/null
for suite in company_mailbox recovery_backend; do
  if ! node "$repo/tests/$suite.mjs" "$sandbox/$active.json" "$active"; then
    sql_failures+=("$suite")
  fi
done

if ((${#sql_failures[@]})); then
  echo "Failed isolated suites: ${sql_failures[*]}" >&2
  exit 1
fi
