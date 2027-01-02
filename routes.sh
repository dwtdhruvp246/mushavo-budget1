#!/bin/sh
set -eu
node scripts/pages-config.cjs
node scripts/build-routes.cjs
node scripts/build-worker.cjs
# The production domain serves checked-in assets. Verify the update signal
# against the same generated files used in the release tests.
if [ "${GITHUB_EVENT_NAME:-}" = pull_request ] && ! git diff --quiet -- dist/sw.js dist/checkout/index.html dist/workspace/index.html dist/v1/index.html dist/admin/index.html; then
  echo "The website pages or update file are stale. Run sh routes.sh locally and commit the generated changes."
  grep '^const cacheName =' dist/sw.js
  exit 1
fi
node tests/company_mail.mjs
node tests/company_invitation_ui.cjs
# Chrome is preinstalled on the audit runner, Playwright is not. Keep the
# pinned driver in the disposable runner, separate from all published assets.
if [ "${GITHUB_ACTIONS:-}" = true ]; then
  (
    driver=$(mktemp -d)
    trap 'rm -rf -- "$driver"' EXIT
    npm install --prefix "$driver" --ignore-scripts --no-audit --no-fund --no-save playwright@1.56.1
    export NODE_PATH="$driver/node_modules"
    export CHROME_BIN="${CHROME_BIN:-$(command -v google-chrome)}"
    node tests/phase2_sessions.cjs
    invitation_status=0
    node tests/company_join_browser.cjs || invitation_status=1
    node tests/recovery_browser.cjs || invitation_status=1
    # Run the actual packaged forms on a fixture origin with no external API.
    latest=$(node -e 'process.stdout.write(Object.keys(require("./tests/android-releases.json")).sort((a,b)=>a.localeCompare(b,"en",{numeric:true})).at(-1))')
    unzip -q "dist/downloads/Mushavo-Budget-$latest.apk" 'assets/public/*' -d "$driver/android"
    ANDROID_ASSETS="$driver/android/assets/public" node tests/confirmed_company_inbox.cjs || invitation_status=1
    ANDROID_ASSETS="$driver/android/assets/public" node tests/direct_company_join.cjs || invitation_status=1
    node tests/employee_login_browser.cjs || invitation_status=1
    ANDROID_ASSETS="$driver/android/assets/public" node tests/accounts-141/forms.cjs || invitation_status=1
    test "$invitation_status" = 0
  )
else
  node tests/phase2_sessions.cjs
fi
node tests/recovery_codes.mjs
node tests/recovery_page.cjs
node tests/currencies.cjs
node tests/exchange.cjs
node tests/rate-cache.mjs
node tests/site-worker.mjs
node tests/budget_planning.mjs
node tests/subscription_mail.mjs
node tests/payment_notifications.mjs
node tests/notice_mail.mjs
node tests/business_notice_delivery.mjs
node tests/business_notices.cjs
node tests/business_reporting_periods.cjs
node tests/business_budget_revisions.cjs
node tests/business_audit.cjs
node tests/business_setup_lists.cjs
node tests/closure_ui.cjs
node tests/checkout_billing.cjs
node tests/checkout_route.cjs
if [ "${GITHUB_ACTIONS:-}" = true ]; then
  checkout_status=0
  node tests/checkout_billing_browser.cjs || checkout_status=1
  node tests/checkout_route_browser.cjs || checkout_status=1
  test "$checkout_status" = 0
fi
node tests/closure_mail.mjs
node tests/closure_worker.mjs
if [ "${GITHUB_ACTIONS:-}" = true ]; then node tests/budget_planning_browser.cjs; fi
node tests/ui.cjs
node tests/reminder_prompt.cjs
node tests/zone_labels.cjs
if [ "${GITHUB_ACTIONS:-}" = true ]; then node tests/reminder_prompt_browser.cjs; fi
node tests/renewal_dates.cjs
node tests/business_delete.cjs
if [ "${GITHUB_ACTIONS:-}" = true ]; then node tests/delete_forms.cjs; node tests/reports_trial_browser.cjs; fi
if [ "${GITHUB_ACTIONS:-}" = true ]; then node tests/renewal_forms.cjs; fi
node tests/settings_order.cjs
for suite in settings_recovery settings_alerts settings_company settings_editor settings_currencies settings_reminders; do
  node "tests/$suite.cjs"
done
node tests/customer_screenshots.cjs
node tests/plan_preview.cjs
node tests/section_headers.cjs
node tests/policy_versions.cjs
node tests/support_threads.cjs
node tests/public_contact.cjs
node tests/account_deletion.cjs
node tests/signin.cjs
node tests/account_email.cjs
node tests/staff_overview.cjs
node tests/staff_usage.cjs
node tests/workspace_visits.cjs
node tests/financial_views.cjs
node tests/payment_dates.cjs
node tests/workspace_day.cjs
node tests/traffic_budget.cjs
node tests/workspace_speed.cjs
node tests/saved_refresh.cjs
node tests/page_batches.cjs
node tests/estimated_payments.cjs
node tests/payment_drafts.cjs
node tests/cashbook_edits.cjs
for suite in command_center cashbook_ledger family_hub business_ledger business_purchases business_settlements business_claimant business_expiry business_account_links business_reports business_approvals_phase1 business_reconcile_phase1 business_schedules_phase1 business_periods_phase1 business_public_phase1 business_links_phase1 business_income_phase1; do
  node "tests/$suite.cjs"
done
if [ "${GITHUB_ACTIONS:-}" = true ]; then
  node tests/credential_forms.cjs
  node tests/business_daily_browser.cjs
  node tests/plan_availability_ui.cjs
  browser_status=0
  node tests/section_headers_browser.cjs || browser_status=1
  node tests/plan_editor_browser.cjs || browser_status=1
  test "$browser_status" = 0
  node tests/cashbook_browser.cjs
fi
node tests/savings_goals.cjs
node tests/spending_trends.cjs
node tests/report_charts.cjs
if [ "${GITHUB_ACTIONS:-}" = true ]; then node tests/report_charts_browser.cjs; fi
node tests/payment_export.cjs
node tests/theme.cjs
if [ "${GITHUB_ACTIONS:-}" = true ]; then node tests/theme_browser.cjs; fi
node tests/release_config.cjs
node tests/pwa_install.cjs
node tests/service_worker.cjs
node tests/release_update.cjs
node tests/android_release.cjs
node tests/android_sender.mjs
if [ "${GITHUB_ACTIONS:-}" = true ]; then
  bash android-credentials/renewal-135/verify.sh dist/downloads/Mushavo-Budget-1.3.35.apk
  bash android-credentials/archive-136/verify.sh dist/downloads/Mushavo-Budget-1.3.36.apk
  bash android-credentials/reports-137/verify.sh dist/downloads/Mushavo-Budget-1.3.37.apk
  bash android-credentials/reminder-138/verify.sh dist/downloads/Mushavo-Budget-1.3.38.apk
  bash android-credentials/charts-139/verify.sh dist/downloads/Mushavo-Budget-1.3.39.apk
  bash android-credentials/checkout-140/verify.sh dist/downloads/Mushavo-Budget-1.3.40.apk
fi
# Run a real in-place installation test once per Android release candidate.
case "${GITHUB_EVENT_NAME:-}/${GITHUB_REF_NAME:-}/${RUNNER_ENVIRONMENT:-}" in
  push/audit/business-phase-one-1319/github-hosted|push/audit/android-*/github-hosted)
    bash tests/android_upgrade.sh ;;
esac
