# Audit checks during development

For each change, use the original control numbers from the Mushavo Budget 2 audit. Keep the detailed 123-control register private. The person making the change owns its checks until a named reviewer takes over.

| When the change touches | Audit IDs to start with | Evidence to collect before shipping the affected feature |
| --- | --- | --- |
| Workspace membership, permissions, Auth or staff | 10–24, 58–59, 79–80, 119 | Exercise the permitted role with two fictional workspaces on an isolated backend. Check effective database permissions. For staff MFA changes, verify enrolment and recovery before enforcement. |
| Amounts, schedules, payments or entitlements | 36, 38–40, 51–52, 60, 83–84, 90–92, 97, 113 | Reconcile Dashboard, Budgets, Reports, CSV and print by currency and due month. For writes, cover retries, concurrency and the previous client on existing history. |
| Receipts and recovery | 29–32, 42–43, 75, 99–100, 104, 112, 120–121 | Verify the linked payment, private object access and the file checksum on restore. Check expiry and removal when the permission changes. |
| Public forms and release configuration | 6–9, 23–28, 34–35, 44–47, 61–63, 117–118 | Check server validation, published configuration, user-visible errors and destination from the built preview. |
| Privacy, terms, pricing disclosures and user requests | 5, 31, 51, 61–63, 72–76, 94, 98–100, 104, 107–108, 112–113 | Open the notices before signup. Match claims about receipts, people, browser storage, processors, plan limits and payment review to the effective implementation. Follow the support route with a fictional request on an isolated target. |
| New delivery channels or providers | 48–49, 78, 81–82, 85–89, 96, 106–116 | Activate the original conditional controls when their trigger first appears. |
| Every release | 1–5, 41–47, 55–57, 65–73, 101–105, 121–123 | Record release SHA and environment, check the affected features, verify ordinary public navigation after deployment and retain the last known working release. |

Run `sh routes.sh` from the repository root to build the site and run the offline checks. With Docker, Node and the Supabase CLI installed, `bash tests/isolated-backend.sh` runs the SQL suites, upgrade fixtures, Auth checks and receipt recovery exercise in disposable local projects. Run backend checks before releasing database, authorization or Storage changes. Use only fictional accounts and receipts.

Cloudflare production uses the `main` branch. A preview without a test backend can display the public pages. To exercise account and data flows, configure both `MUSHAVO_PREVIEW_SUPABASE_URL` and `MUSHAVO_PREVIEW_PUBLISHABLE_KEY` for a separate test project in the Pages preview environment.

For each applicable control, record its ID, scope, severity, responsible role, commit and environment, expected and observed result, evidence, next action and recheck date or named trigger. Use the audit’s five statuses. Record a failed case before fixing it, then rerun the same case on the release candidate. Hold the affected release when workspace data is exposed, a staff action is unauthorised, a transaction repeats, a total is wrong or records cannot be recovered. Keep private findings, recovery details, customer records, credentials and signed links out of public issues and logs.

Account admission checks cover controls 10, 12, 14, 15, 17, 18, 79, 80 and 110. The offline sign-in suite exercises saved sessions, staff routing and recovery links. The isolated backend suite exercises the Auth hook, automatic customer provisioning, staff permissions, revocation and the email-confirmation flow. With confirmation enabled, the email regression opens signup and resend messages in a disposable inbox and checks that the customer can sign in after confirming. With confirmation disabled, the signup regression checks that the session can open the customer’s new Personal workspace immediately. The migration checks cover previously pending customers and retained financial records. The production check follows an invalid link as far as the hosted redirect and verifies the destination. Keep the hosted hook and the disposable Auth configuration aligned when changing sign-in.

Currency and staff-console checks cover controls 23–28, 36, 38–40, 44–47, 51–52, 83–84, 90–92, 97 and 113. The release job checks the full currency catalogue, exact payments, ledger balances, original-currency exports, plan billing independence, paired transfers, retries and USD/ZAR history after migration. Chrome exercises the three staff roles, navigation, bordered panels and keyboard currency selection at mobile and desktop widths.

Multi-currency preferences and exchange estimates activate controls 23–28, 36, 38–40, 48–52, 83–89, 97 and 113. The release checks cover signup through workspace creation, owner-only preference updates, currency changes on existing records, exact cross-rates and rounding, missing rates, timestamp handling, duplicate refreshes and upstream failures. The first hosted refresh exposed an unsupported redirect mode. Regression checks verify that both outbound requests use manual redirects, that first-install recovery stays within the daily budget, and that hosted Auth rejects an invalid session through the production exchange endpoint.

USD default checks exercise direct signup, signup from a published price, workspace creation with missing or invalid currency metadata, and staff-created workspaces. Fixtures retain a previously saved ZAR preference and a non-USD invoice.

Email form checks cover controls 6–9 and 23–28. The sign-in suite reproduces simultaneous submissions and verifies that signup, confirmation resend and password recovery each issue one request. It also checks form values, earlier confirmation links and retry guidance with and without a provider-supplied delay.

Staff overview changes cover controls 10–24, 44–47 and 65–73. The full-width layout, role-specific queries, exact directory counts and UTC activity periods are checked against single-workspace, empty, populated and paginated fixtures. The disposable backend compares overview counts against the underlying staff directory.

Website layout checks use fictional customer and staff accounts. Chrome checks the signed-in navigation, account switching, menu focus and dismissal, panel borders and overflow from 320px through 1920px. The release run saves desktop and mobile screenshots of the workspace and an expanded mobile menu alongside the public and staff previews.

Navigation performance checks use the same fictional customer and staff accounts in Chrome with 100 ms of simulated latency per API response. They measure initial entry, first visits, repeated visits, reads and document reloads. Performance branches also run the benchmark against the published source. The hosted release check verifies the route scripts, styles, compact logo, Latin font and asset cache headers.

Workspace screen releases exercise controls 10–24, 29–32, 36, 38–40, 51–52, 58–60, 83–84 and 90–92. The Chrome job checks desktop, drawer and company navigation, restores workspace identity through browser history, measures warm navigation reads, and verifies manual billing retries. The isolated database job provisions fictional owners and invitees. It reconciles installments and transfers, tests accepted and removed memberships, checks seat rounding and dated renewals, and restores a private receipt. The production job compares the served application assets with the tested commit. Each Actions run records the commit, observed checks and responsive captures.

Admin page navigation checks cover controls 15, 18, 24, 79 and 80. On a first visit the server reads the live staff role and the permitted page in one request. Lists return up to 50 records, and Dashboard and Analytics return daily counts and bounded previews. Returning to a cached page requires fresh role validation. Compare identical browser journeys on the previous and candidate builds with fictional staff roles. Check pagination, history navigation, role removal and row visibility while validation is pending. Run the SQL permission checks on the isolated database before applying the migration.

Text layout checks cover controls 23–28, 44–47 and 65–73. The browser suite measures fictional account addresses, workspace names and record text in narrow and wide layouts. The offline UI checks preserve escaped text, punctuation and exact currency values when the display includes optional line breaks.

For signed-in branding, release controls 44–47 and 65–73 verify the WB2 artwork against the original PNG, exercise its desktop and mobile navigation placement with fictional accounts, and compare the published bytes with the tested asset.

Public plan comparison checks cover controls 23–28, 36, 44–47 and 83–84. Validate the prerendered plan cards without scripts, then compare each feature and seat allowance after a live catalogue update. The isolated database checks public output fields, active offers and decimal precision. The production check opens the deployed pricing page and retrieves the catalogue with a public key.

Release notice checks cover controls 23–28, 41–47 and 65–73. Verify independent refresh consent in two open windows, continued editing and saving, and keyboard access to the notice on a phone-sized screen. Exercise first installation, subsequent worker activation, offline and foreground checks, and overlapping operations. The build checks the worker fingerprint and the public cache boundaries. The production check compares the served worker and client with the tested release.

## 1 December 2026 review of the web and PWA controls

The private register retains the 123 original IDs, including the activation triggers for future delivery channels. Review any confirmed issue with the developer or operator who can fix it. Record the failing case, correct the accepting service or user-facing flow, run the regression, then attach the candidate and production evidence. Keep owner decisions, individual findings and provider recovery details in the private register. Correct a misleading public claim even when its underlying operational review is still open.

| Controls | Release evidence and recheck |
| --- | --- |
| 5, 51, 61–63, 73, 76, 83, 107, 113 | Compare the visible plan grid on a direct visit and after the live catalogue loads. Verify Free’s monthly report export exception, paid plan activation steps and self-service signup against billing behavior. Check the equivalent signed-in plan labels. |
| 23, 25–28, 33, 61–63, 75, 118 | Check the ordinary enquiry path and a retry with fictional data on an isolated backend. Verify that the accepting service validates field requirements, honors the rate limit and cannot be bypassed by an old direct table grant. Check that limits for Auth email remain separately accountable. |
| 31, 61–62, 72, 74–76, 94, 98–100, 104, 107–108, 112 | Open Privacy and Terms directly and from the public footer and signup. Compare receipt visibility with the enforced permissions for its workspace and purpose. Distinguish a submitted support request from completed deletion. Use the documented ownership rule when rehearsing a verified request. Close only the confirmed owned shared workspaces, remove the person from surviving workspaces, and preserve their authorized payment history, saved payer/recorder names and proof. Record retention periods, processor settings and backup expiry only when the operator can substantiate them. |
| 34, 66, 69, 72, 88, 93, 110, 117 | `tests/release_config.cjs` checks headers in the built site. `tests/deployed-site.cjs` reads actual headers on public, signed-in and Auth callback documents. Verify callback cache handling, private page indexing, same-origin framing on protected routes and the application’s no-referrer policy. Record the branded site and hosting alias separately when testing redirects. |
| 61–68, 73, 83 | Check empty, populated and settled dashboards with fictional workspaces. At phone width verify the next action is reachable before detailed filters and totals. Check borders, keyboard focus, status text, the mobile menu and the saved bill on return. |

Receipt recovery, accounting retries, dashboard totals, signup and explicit refresh remain covered by the established release suites. A disposable restore establishes fixture recoverability. A production-backup restore, staff enrolment and recovery, provider credential and password settings, and platform billing, support or backup retention require their own dated operator evidence. The release run identifies the commit and records which checks actually completed.

For the budget recovery drill, run `bash tests/isolated-backend.sh`. It backs up fictional budgets and their proof files, rebuilds a separate database from the migrations, and compares restored data and file checksums before checking sign-in, membership and financial totals. The isolated-backend job records the elapsed restore time and the age of the fixture backup at verification. For a hosted rehearsal, use a dated database backup with its matching private Storage files in a separate, access-controlled destination. Disable outbound email and reminder jobs there before restoring. Keep customer data, credentials and signed links out of release evidence.

The website and the latest signed Android download share one public release number. Keep the current number while preparing a new build. Publish the signed APK, its SHA-256 in `tests/android-releases.json`, the README heading and the Super Admin download version together. Run `sh routes.sh` and commit the generated workspace, v1 and admin pages with the updated service worker. An optional or mandatory update notice is a separate owner decision.

The workspace and staff menus display the release number from the current document. The build takes that number from the README release heading. Release checks compare all three signed-in entry pages with that heading and check the published pages on mushavobudget.com. Mobile and desktop layout checks cover the displayed menu label.

Admin record details cover controls 10–24, 29–32, 36, 44–47, 51–52, 74–76, 79–80 and 113. Use fictional payments with different payer, submitting account and reviewer identities. Check historical invoices without a payer name, original currency and amount, billing links, pagination and current role checks on direct links. Check that workspace details use recorded visit times and preserve unknown historical dates. Run the database suite before applying these migrations to production.

Published price detail checks cover controls 15, 18, 23–28, 36, 44–47, 51–52, 79–80 and 83. Compare each active price with its live feature catalogue and quotation rules, including the billing period, exact currency amount and seat allowances. Exercise an unpublished price, keyboard navigation, narrow screens and direct links under the permitted and restricted roles.

Payment history checks cover controls 10–24, 29–32, 36, 38–40, 51–52, 58–60 and 83–84. Follow a bill and an individual installment from Payments. Compare paid dates, due dates and original-currency amounts across recurring installments. Use different people for the Family assignment, payer and recorder. Check assignment changes, missing historical names, workspace access and receipt permissions with fictional records.

Payment method and decision checks cover controls 10–24, 29–32, 36, 38–40, 44–47, 51–52, 65–73, 79–80, 90–92 and 97. The sign-in test reproduced a lost destination after opening staff and customer links. Recheck role-specific return paths, verification, drafts, stale quotes and the absence of receiving details from the public catalogue and invoice history. Use the isolated inbox for staff alerts, private decline links and a single receipt per paid approval. Restore the method configuration, change history and outstanding invoice without replaying deliveries. The release checks attach the commit, role and layout checks and isolated results to each candidate. Repeat on changes to billing, staff access, mail delivery or recovery.

Country selection and Finance requests cover controls 10–24, 36, 38–40, 44–47, 51–52, 79–80, 83–84, 90–92, 97 and 113. The previous quote showed USD destinations without a country. Reproduce with fictional Zimbabwe and South Africa instructions on the same price, then check that an unselected country returns no destination. A delayed reply must never replace the current selection. Check a third country with no configured methods, duplicate requests, role changes, manual closure and the isolation of public enquiries. The isolated release job restores both configurations, a pending request and an invoice without restoring old deliveries. Recheck on changes to quotes, Finance access, payment methods or recovery.

Business ledger checks cover controls 10–24, 29–32, 36, 38–40, 51–52, 58–60, 65–73, 79–80, 83–84, 90–92 and 97. On each candidate run the Business browser-model and isolated SQL suites with fictional companies. Match one approved request to one invoice, race two payment entries and inspect the original, reversal and corrected balance after restore. Verify a reporting period spanning two calendar months, search partial reimbursements by employee and compare owner, reviewer, member and viewer visibility before and after expiry. Confirm suspension, removal, renewal and cross-company boundaries. Recheck the subscription entry point and existing plan availability after deployment.

Business Accounts covers controls 10–24, 29–32, 36, 38–40, 51–52, 58–60, 65–73, 79–80, 83–84, 90–92, 97, 113 and 120–121. The migration 044 candidate passed isolated checks for custom types, dated balances, legacy retries, simultaneous transfers, reporting fees, reimbursements, sign-off and role boundaries. Phone and desktop checks confirmed that slow saves preserve the submitted values and locked accounts stay out of new postings. The isolated recovery drill matched all 45 tables. The release workflow records the commit and independent restore results. Engineering and QA should repeat these checks when changing company records, access, currencies or recovery and verify plan availability after deployment.

Opening review and reimbursement controls cover 10–24, 29–32, 36, 38–40, 51–52, 58–60, 65–73, 79–80, 83–84, 90–92, 97, 113 and 120–121. The 045–046 candidate passed isolated checks for a private draft, an unknown balance and a verified zero, dated multi-currency assignments, late ledger changes, competing activations, retries and reversal of assigned history. Mobile and desktop checks covered resuming, changing dates and assigning accounts. Both finance roles were checked as claimants and colleagues, including older payment entry points. The isolated 46-table recovery verified an unfinished draft, opening correction and signed-off period. Engineering and QA should repeat the opening, reimbursement, upgrade and recovery tests on changes to roles, payments, company setup or account history. Verify plan availability after deployment.

Business daily checks and reports cover 10–24, 29–32, 36, 38–40, 51–52, 58–60, 65–73, 79–80, 83–84, 90–92, 97, 113 and 120–121. Engineering and QA own the release checks for migration 047. Test a shortfall, a pending debit and a pending deposit through sign-off, the next statement, reopening, archival and recovery. Confirm a second company cannot see the references. Compare filtered totals, dates, original currencies, unpaid balances, statement movements, printed output and exported CSV across all pages. Recheck role changes before export and after expiry. The release workflow records browser and database results against the candidate. Repeat on changes to account checks, permissions, reports or recovery.

## Plan availability

Controls 10–24, 36, 38–40, 51–52, 58–63, 79–80, 83–84, 90–92, 97, 113 and 119 cover signup, plan visibility, staff roles and billing. The release owner should recheck the following on changes to pricing, provisioning or purchase flows. Use the tested commit and both workflow results as release evidence.

- The pricing regression first reproduced an unpriced plan offering a quote. The UI tests check the four plan states, real signup links, a closed offer, missing prices and retry after failed reads.
- The staff browser fixture first caught a repeated switch click during a pending save. It verifies one conditional write, explicit failure and stale-edit handling, keyboard-accessible switch state, refresh and role loss across phone and desktop sizes.
- The isolated SQL suite verifies Super Admin authority, signup eligibility, the initial Free workspace, first purchases, older invoices, history, renewals and pending reviews. The isolated browser billing suite checks the matching customer actions. Verify production pricing with a read-only request and leave live switches unchanged during release checks.

## Business workspace retest for 049–051

Engineering and QA tested the candidate based on `d36db7f` on 14 December 2026. The generated client identifier is `7f7acf49dfd1aec68d42`. All scenarios below use isolated fictional records. The release workflow should record the final commit and rerun the checks when the client, permission rules or database changes.

| Controls | Scope and priority | Result in isolated PostgreSQL and Chromium | Repeatable evidence |
| --- | --- | --- | --- |
| 36, 38–40, 51–52, 60, 83–84, 90–92, 97, 113 | First record, critical | A second posting after a lost reply was reproduced on the earlier version. Concurrent submissions and reopened drafts now save once. A deliberate second sale still posts. Upgrade preserves pending drafts. | `business_first_record.sql`, `business_purchases.cjs`, `budget_recovery.cjs` |
| 36, 38–40, 51–52, 83–84, 90–92, 97, 113 | Reporting, high | A partial overdue amount was missing and invoice search dropped settlements. Both references and outstanding amounts now agree across filtered views, CSV and print. | `business_reports.cjs`, `business_reports_browser.cjs` |
| 10–24, 58–59, 79–80 | Review history, high | Similar submissions previously lacked names. Names and decision dates now persist across membership changes. No reviewer or decision date is inferred for missing history. | `business_review_history.sql`, `business_claimant.cjs` |
| 10–24, 29–32, 42–43, 75, 99–100, 104, 112, 120–121 | Receipts and recovery, high | The missing attachment and existing proof controls now work with simulated Storage. Database permissions, interrupted saves, conflicting uploads, account selection on direct Team visits, restored rows and a separately backed-up PDF matched expectations. | `business_receipts.sql`, `business_receipts_browser.cjs`, `receipt_recovery.cjs` |
| 41–47, 65–73 | Forms and mobile layout, medium | Navigation overlap, invalid time zone entry and broken text were reproduced before correction. The combined browser checks passed at 320, 375, 390, 768 and 1366 pixels. | `business_layout_browser.cjs`, `business_daily_browser.cjs` |

Release verification remains open for controls 1–5, 29–32, 41–47, 55–57, 65–73, 99–105, 112 and 120–123. The release owner should run the full disposable Supabase stack including Auth and the four-file Storage recovery drill, and run the desktop pointer check in Chrome before deployment. Local worker updates and draft preservation passed. The available headless browser lacked desktop hover input. Apply migrations in order, retain a compatible client, verify ordinary navigation and check the unchanged plan switches after an authorised release.

### Step 3 independent tests

On 14 December 2026, the disposable backend job for `824173b` passed all 36 SQL suites, the account admission and isolated inbox checks, and the four-file restore across 46 tables and the billing history sequence. Independent runs of Supabase Auth, Storage and PostgREST confirmed reviewer removal, token refresh and receipt checksums with fictional accounts. Controls 10–24, 29–32, 42–43, 58–59, 75, 79–80, 99–100, 104, 112 and 120–121 should be rechecked whenever access rules or recovery paths change.

For controls 41–47 and 65–73, the desktop runner exposed wrapping at 1366 pixels with a wider system font. Client `fd3e34aa94efc1bfb0a2` sizes the amount to the space inside the card. The local regression passed seven widths, including 420 and 1241 pixels, with both the preferred and wider font. Desktop mouse, touch, keyboard, reduced motion and two-tab draft preservation passed locally. Keep the independent workflow result with the final commit. Production release and plan availability are separate decisions.

### Mushavo Budget 1.3.2 visual release

Engineering and QA compared the 14 December 2026 candidate with the previous production source `87a8d2a`. The design uses the Budget logo and a self-hosted Inter Latin variable font from @fontsource-variable/inter 5.3.2 (OFL supplied with the font). No backend, role rules, workspace calculations or integration settings changed. All captured financial and account data is fictional.

| Controls | Scope and severity | Expected and observed result | Evidence and next check |
| --- | --- | --- | --- |
| 6–9, 23–28, 41–47, 65–73 | Public pages, access forms and menus, medium | A contact confirmation lost its heading association. The corrected form retains its heading. The staff menu name did not match its visible text and the billing list had an invalid description. The same issues were present in the original snapshots. The new markup derives the name from the visible label and groups hints with values. | `tests/public_contact.cjs`, `tests/page_motion.cjs`, `tests/brand-preview.cjs`. Rerun on changes to forms, menus or billing details. |
| 10–24, 36, 38–40, 51–52, 58–59, 79–80, 83–84, 90–92, 97, 113, 119 | Role access and record views, high | The first review build `b997ea2` passed the offline checks, layout checks, two-tab edit protection, billing and navigation performance tests. Expected access still depends on the Budget account. Visual access to controls alone does not establish backend permissions. | The release workflow runs the same checks on the final commit and verifies isolated Auth, SQL and receipt recovery. Rerun before changing any role or financial workflow. |
| 1–5, 41–47, 55–57, 65–73, 101–105, 121–123 | Publication and client update, high | Review build `7ce38a1` includes the final theme and accessibility corrections. Recheck the generated shell stamp, menu version, static assets, public plan catalogue and account redirects on production. Retain `87a8d2a` for rollback. | Release owner checks the development audit on the release commit, then the production run on main before building the separate Android pilot. Repeat at each release. |

To reproduce the screen comparison, use Node 24 with Chrome and install Playwright 1.58.2 and axe-core 4 in a temporary directory. Set NODE_PATH to its node_modules and CHROME_BIN to Chrome. Run `node tests/brand-preview.cjs <original-dist> captures before` and then `node tests/brand-preview.cjs dist captures after`. The original and candidate use matching data and dates. Inspect the comparison and the manual review entries separately from automated failures, especially contrast on translucent backgrounds.

## Platform Admin notification bell

Release candidate based on `600c0ac`. GitHub Actions records the tested commit and production SHA in the Development audit runs. The previous staff client works with the additive endpoints in 052 and 053. Retain that client for rollback.

| Controls | Scope and severity | Expected and observed result | Evidence and next check |
| --- | --- | --- | --- |
| 10–24, 58–59, 79–80, 119 | Staff access and privacy, high | The baseline had no staff inbox. Isolated tests passed for MFA, role changes, customer denial, private read markers and off-page record access. Previews omit customer messages, addresses and payment references. | Run `tests/staff_notifications.sql` when changing roles, record access or staff endpoints. Verify private grants on release. |
| 36, 38–40, 51–52, 83–84, 90–92, 97, 113 | Financial and delivery events, high | Fictional approvals stayed separated by currency. Duplicate writes, new replies, grouped delivery errors and fault injection passed. Reading leaves payments and work queues unchanged. | Run `tests/staff_admin_alerts.sql` with both mail suites. Apply 052 before 053 and check the single hourly digest job. Compare plan, payment and email configuration before and after. |
| 29–32, 75, 99–100, 104, 112, 120–121 | Recovery, high | Trigger-free imports need an explicit rebuild. Open Finance items are checked after the isolated restore. | Require both disposable Supabase projects and the receipt checksum test in `tests/isolated-backend.sh` before promotion. |
| 1–5, 41–47, 55–57, 65–73, 101–105, 121–123 | Staff header and release, medium | Chromium checks passed at 320–1920 px with isolated data, including Escape focus, direct links, role downgrade, refresh failure, unsaved preferences and navigation performance. The plan switch fixture now accepts the badge count request. | `tests/staff_layout.cjs`, `tests/staff_notifications_browser.cjs`, `tests/plan_availability_ui.cjs` and the release workflow. Verify live assets, public routes and backend destination after deployment. |

## Switching between Platform Admin and a budget workspace

The release owner retains `07e5ea5` as the previous client. Record the release SHA from the Development audit run when publishing. Existing staff and customer permissions remain independent. The website update changes no permissions by itself.

| Controls | Scope and severity | Expected and observed result | Evidence and next check |
| --- | --- | --- | --- |
| 10–24, 58–59, 79–80, 119 | Dual access, high | The original client lacked both sidebar controls. An isolated Super Admin with an existing Personal workspace regained that same budget and term when the customer grant was restored twice. A shared Viewer role remained limited, another owner's private bill stayed hidden and staff verification and customer revocation remained effective. | `tests/staff_workspace_switch.sql` passed in the isolated PostgreSQL run. Rerun with the Auth and permissions checks whenever account admission changes. |
| 1–5, 41–47, 55–57, 65–73, 101–105, 121–123 | Navigation and release, medium | The original 320 px checks failed for both missing links. Isolated Chrome exercised the round trip for Personal, Family and Business, retained the selected budget, and verified the staff directory, keyboard access, mobile menu, role changes and verification prompt. | `tests/staff_layout.cjs` and the existing browser performance and update suites. Repeat at each release. Verify production assets and the separate account grant after approval. |

## Admin search and invoice status

The baseline client `ab56dc1` lacked search controls on all five list pages and displayed invoice status in the description. The release owner retains it for rollback. The Development audit runs record candidate and production commit IDs. Install 054 before the new assets. The migration adds read-only function signatures and keeps existing navigation calls available.

| Controls | Scope and severity | Expected and observed result | Evidence and next check |
| --- | --- | --- | --- |
| 10–24, 58–59, 79–80, 119 | Staff access and privacy, high | The 40-suite isolated PostgreSQL run passed. Search uses verified roles, rejects invalid filters, treats wildcards literally, and counts matches before paging. Tests covered dual roles, unauthorized direct calls and staff verification. | `tests/staff_search.sql` and `tests/account_admission.cjs`. Verify old and new API signatures in disposable Supabase before publication. Recheck on staff, list or access changes. |
| 36, 38–40, 51–52, 83–84, 90–92, 97, 113 | Invoice search, high | Approved and declined references, exact KWD amounts, open requests beyond 50 and financial role boundaries passed on fictional records. Private proof and internal note fields stay out of results. | Verify the grants and unchanged billing records after installing 054. Repeat on invoice or request changes. |
| 1–5, 41–47, 55–57, 65–73, 101–105, 121–123 | Search and status display, medium | Initial Chrome checks confirmed missing controls and status badges. The candidate passed at 320–1920 px with four right-aligned text labels, long references, request paging, cleared searches and return from detail. Search terms stay out of URLs and local storage. | `tests/staff_search_browser.cjs` runs inside `tests/staff_layout.cjs`. Review captured layouts, production assets and release checks at deployment. |

## Personal bill scheduling and payment corrections

Keep `36ad1e8` as the previous client. Install migration 055 before publishing the updated assets. The Development audit runs record the exact candidate and production commits. Check unchanged billing and payment data at deployment. A client rollback can retain the new columns and edit history.

| Controls | Scope and severity | Expected and observed result | Evidence and next check |
| --- | --- | --- | --- |
| 10–24, 58–59, 79–80, 119 | Owner access, high | The baseline had no correction function. The isolated tests allowed the Personal owner and denied cross-owner, Family, suspended, voided and paused access. Anonymous callers have no execute privilege. Clients have no direct payment write access. | Recheck function grants and private table access with `tests/personal_payment_edits.sql` whenever permissions change. |
| 36, 38–40, 51–52, 60, 83–84, 90–92, 97, 113 | Payment totals, high | Isolated PostgreSQL checked KWD precision, installment caps, reopening a bill, monthly purchase alignment, stale revisions and duplicate requests. Simultaneous local edits and Cashbook attachments exposed a race with an older client. The corrected trigger rejected an outdated amount or date. Chrome reconciled edited totals in Dashboard, Reports, print and CSV. | Recheck with `tests/personal_payment_edits.sql`, `tests/personal_payments.cjs` and `tests/financial_views.cjs` when changing the schedule or ledger. |
| 29–32, 42–43, 75, 99–100, 104, 112, 120–121 | Proof and recovery, high | Isolated edits kept the payment ID, receipt path, payer and recorder. Another owner could not read the payment or proof. | Confirm concurrent submissions, the private table fingerprint, restored revision and receipt checksums in the disposable Supabase run with `tests/receipt_recovery.cjs`. |
| 1–5, 41–47, 55–57, 65–73, 101–105, 121–123 | Bill and payment forms, medium | Both forms originally offered 153 options for a two-currency budget. Chrome checked the saved list, unsupported typed codes, keyboard, touch and hover help, payment editing and layout at mobile and desktop widths. | Repeat `tests/staff_layout.cjs` and verify the generated client update and deployed routes. |

## Compact Personal dashboard

The release candidate uses client `bd9e5e80ab9975c60e8d`. Keep `a9be555` for rollback. The Development audit runs identify the tested and published commits. This display change leaves Cashbook forecasts, saved plans and financial calculations in place.

| Controls | Scope and severity | Expected and observed result | Evidence and next check |
| --- | --- | --- | --- |
| 36, 38–40, 51–52, 60, 83–84, 90–92, 97, 113 | Bill visibility and actions, medium | The original dashboard included an unwanted payday panel. With fictional records, the updated dashboard omitted it, opened set-aside targets from the schedule, retained the correct next payment and kept the four summary figures. First-bill and Family controls passed. | Repeat `tests/command_center.cjs`, `tests/customer_layout.cjs` via `tests/staff_layout.cjs` and the financial view checks on dashboard changes. |
| 1–5, 41–47, 55–57, 65–73, 101–105, 121–123 | Layout and release, medium | The same bill schedule heading moved from 668 to 440 CSS pixels below the top at 1536 px wide, and from 864 to 582 at 390 px. Chrome checks covered 320–1920 px, currency amounts, month controls and row spacing. | Check the release fingerprint and compare the published files with the tested build. |

## Compact Family, Business and Admin dashboards

Client `fa7edec62efd19d7376c` follows `b537a0b`, the rollback point. The Development audit records the candidate and production commits. Measurements below are CSS pixels from the top of the page with the same fictional records before and after each change. No migration or account changes are required.

| Controls | Scope and severity | Expected and observed result | Evidence and next check |
| --- | --- | --- | --- |
| 10–24, 58–59, 79–80, 119 | Role-specific controls, high | A Family viewer could expand assignments and open targets without gaining permission to record shared payments. Super Admin, Support and Finance kept their own queues. At 390 px wide, Recent records moved from 897 to 684 for Super Admin, 798 to 604 for Support and 725 to 549 for Finance. | Repeat the role, queue and navigation checks in `tests/staff_layout.cjs` and `tests/customer_layout.cjs`. |
| 36, 38–40, 51–52, 60, 83–84, 90–92, 97, 113 | Amounts and bill access, medium | The separate Family targets panel stretched the next-bill row. Moving the action beside Bill schedule brought the heading from 929 to 493 at 1536 px wide and 838 to 614 at 390 px. Mixed-currency totals retained KWD precision. With three company accounts and two currencies, recent Business transactions moved from 1144 to 695 at 1440 px and 1533 to 1137 at 390 px. | Repeat `tests/command_center.cjs`, financial views and the Business daily browser checks with balance breakdowns and role restrictions. |
| 1–5, 41–47, 55–57, 65–73, 101–105, 121–123 | Layout and release, medium | Focused Chrome checks covered widths from 320 to 1920 px, including 44 px controls, phone layouts and desktop charts. A two-tab update preserved the open payment draft. | Run both Development audit jobs and verify the deployed assets and account routes against this build. |

## Admin subscription sales and invoice audit

Client `6307d33e0dc59bc4ce56` follows `5e41e2c`. Use migration 056 after 055 before rolling out the new client. The previous client uses the unchanged navigation signatures and can be restored independently. The Development audit runs identify the exact candidate and published commits.

| Controls | Scope and severity | Expected and observed result | Evidence and next check |
| --- | --- | --- | --- |
| 10–24, 58–59, 79–80, 119 | Staff report access, high | The summary is available to verified Finance and Super Admin staff. Detailed Analytics and CSV are restricted to Super Admin. Direct calls from Support, customers and revoked staff failed. The request gate still requires staff verification for dual accounts. | Repeat `tests/staff_finance_report.sql`, staff navigation and MFA suites. Compare the installed request gate with 052 before rollout. |
| 36, 38–40, 51–52, 60, 83–84, 90–92, 97, 113 | Sales and audit amounts, high | Only positive approved invoices count as sales, on the UTC review date as in 053. Current open invoices are separate. In PostgreSQL 17 the 56-decision fixture reconciled KWD and USD separately across leap day and page boundaries. A second 732-sale fixture reconciled 15 pages to the daily, plan and currency totals. | Recheck totals, zero-charge approvals, declines and date filters in the isolated backend. CSV has separate invoice amount and approved income columns. |
| 1–5, 41–47, 55–57, 65–73, 101–105, 121–123 | Layout and release, medium | The previous client lacked the summary. Chrome checked widths from 320 to 1920 px, staff roles, filters, chart selection, drill-down and Back. The 51-decision export contained every ID once and escaped a formula-like reference. All 42 local SQL suites passed with simulated provider integrations. | Repeat `tests/staff_layout.cjs`, both hosted jobs and deployed asset verification. Check anonymous execute privileges and migration definitions on release. |

## Closed support tickets

Client `8759a4f351c95afebf92` follows `0d1206b`. Apply migration 057 after 056 before deploying the client. An earlier client can still read the thread and use the existing ticket routes. Keep the database rule in place if the client is rolled back. The Development audit and pull request record the candidate, results and production commit.

| Controls | Scope and severity | Expected and observed result | Evidence and next check |
| --- | --- | --- | --- |
| 10–24, 58–59, 79–80, 119 | Customer and staff access, high | Customers retain history. Only authorised staff can change status. A reply to a waiting ticket still returns it to Open. | Before release, the database reviewer checks Personal and Family permissions, staff-only sign-in, rollback on invalid input and stale submissions in the isolated `tests/support_ticket_visibility.sql` suite. |
| 23–28, 44–47, 61–63 | Thread and draft handling, medium | The old thread showed a reply field on a closed ticket. The offline check reproduced this and passed with the new client. A rejected draft should remain available to copy. | The application reviewer repeats `tests/support_threads.cjs` and the Chrome Family support journey for each thread change. |
| 1–5, 41–47, 55–57, 65–73, 101–105, 121–123 | Release, medium | The offline build and update checks passed. | The release owner checks both audit jobs before merge and verifies the published site and backend destination after deployment. |

## Annual Business plan comparison

Client `df7e47bf39fd6d2ed736` follows `36013b7`, the rollback point. No data migration, price change or subscription update is needed. The pull request and Development audit runs identify the candidate and published commits.

| Controls | Scope and severity | Expected and observed result | Evidence and next check |
| --- | --- | --- | --- |
| 23–28, 44–47, 61–63 | Pricing, signup and plan selection, medium | Monthly previously showed “Coming soon” with an annual price and could offer a historical monthly rate in a fixture. Offline tests now show “Annual only” and reject old monthly signup links. The shortcut should show the annual price without starting payment. | The application reviewer checks `tests/ui.cjs`, `tests/signin.cjs`, `tests/staff_layout.cjs` and `tests/workspace_billing_ui.cjs` before release and after any billing period change. |
| 36, 38–40, 51–52, 83–84, 90–92, 97, 113 | Pricing and entitlements, high | Both comparisons should use the published annual seat allowance. Disabled plans stay closed. New Business purchases use Annual. Existing invoices and renewals keep their terms. | The billing reviewer checks the isolated comparison and quote fixtures, including a stale monthly price and an unavailable annual price. |
| 1–5, 41–47, 55–57, 65–73, 101–105, 121–123 | Release, medium | The offline build and update checks passed. | The release owner checks both audit jobs, then the production site, pricing HTML and backend destination. |

## Admin navigation and session renewal

Client `2aa3c686fd893ddb7b96` follows `9a56dde`. Keep that client as the rollback point. Migration 058 adds a read-only overload alongside the existing staff calls, so older clients continue to work. The Development audit runs identify the candidate and release commits. Compare identical journeys at 100 ms per simulated API response.

| Controls | Scope and severity | Expected and observed result | Evidence and next check |
| --- | --- | --- | --- |
| 10–24, 58–59, 79–80, 119 | Identity and navigation, high | The previous client sent two expired reads before renewal and waited for access before starting a known dual member’s workspace read. The offline sign-in suite now verifies one shared renewal, identity matching before saving the session, parallel reads, a fresh permission check before display, revocation and sign-out. Staff-only accounts skip workspace reads. | The application reviewer checks `tests/signin.cjs` and `tests/site_performance.cjs` for every session or navigation change, including rapid clicks, role removal and history. |
| 15, 18, 24, 36, 51–52, 79–80, 83–84 | Staff controls, high | Plans previously needed three API requests and Payment Methods needed two. Each should take one fresh request and retain the same role and MFA checks. Opening a payment editor still requires its own authorized read. | The database reviewer checks `tests/staff_navigation.sql` and `tests/account_admission.cjs` on the disposable backend before applying 058. Compare the Chrome journeys for both countries and all plan switches. |
| 1–5, 41–47, 55–57, 65–73, 101–105, 121–123 | Release, medium | Offline build, target configuration and update checks passed. Only the selected backend can receive a connection hint. | The release owner checks both audit jobs, verifies the new function and compares the served app assets with the release after deployment. |

## Personal Cashbook entries, Family payments and Free access

Client `e422b8b123c4fb515c9e` follows `549ff4f`. The pull request and Development audit identify each tested commit. Apply migrations 059–061 together after verification. Keep the previous frontend available and preserve movements, revisions and trial deadlines if reverting the client. The first 30 days start when 061 is applied for existing Personal workspaces and on creation for new workspaces. There is no automatic charge.

| Controls | Scope and severity | Expected and observed result | Evidence and next check |
| --- | --- | --- | --- |
| 10–24, 58–59, 79–80, 119 | Identity and access, high | The original ledger offered only recorded Personal payments and had no trial. Verify current assignment, actual payer, active Family seats, expiry and loss of access. History remains private and readable. | The database reviewer runs `cashbook_access.sql` and `cashbook_payments.sql` in the isolated audit before releasing or changing roles or billing rules. |
| 36, 38–40, 51–52, 60, 83–84, 90–92, 97, 113 | Posting and balance integrity, high | The former row had no edit control. Offline tests now pass for corrections, precision, stale edits, protected amounts, retries and movement totals. An unpaid installment and its debit must commit together. A second request cannot duplicate the posting. | Check `cashbook_edits.cjs`, `cashbook_ledger.cjs`, all three Cashbook SQL suites, report totals and the earlier client on every related write change. |
| 29–32, 42–43, 75, 99–100, 104, 112, 120–121 | Proof and recovery, high | Receipt retry must retain the original payment ID. A Family payment never carries private Cashbook notes. The recovery list includes the new private correction table. | The release owner verifies the mobile and desktop Cashbook browser run and isolated restore before shipping. |
| 5, 31, 51, 61–63, 72–76, 94, 98–100, 104, 107–108, 112–113 | Customer disclosures, medium | Signup, pricing, terms, privacy and plan comparison explain access and visibility. Offline public and subscription checks passed. | Check the built mobile and desktop comparisons whenever limits change. |
| 1–5, 41–47, 55–57, 65–73, 101–105, 121–123 | Release, medium | The offline build and update tests passed. | Verify both workflow jobs, effective function grants, migration state, published routes and the app update after release. |

The first narrow-screen run found that the new picker referenced a renamed view check. The picker and entry editor now share the same identity and workspace guard. A legacy posting test also covers payments already included in an opening balance.

## Reverse from Cashbook entry details

Client `5a1a85ec9ebc21d9995f` follows `46da301`, the rollback point. The pull request and Development audit record the candidate and release commits. No data migration is required.

| Controls | Scope and severity | Expected and observed result | Evidence and next check |
| --- | --- | --- | --- |
| 36, 38–40, 51–52, 60, 83–84, 90–92, 97, 113 | Cashbook reversal, high | The original ledger failed the check for a row-level Reverse button. The offline suite now finds the action only in eligible entry details. Earlier entries and paired transfers keep the confirmation step. Reversed items and expired accounts remain read-only. | The application reviewer checks `cashbook_edits.cjs` and `cashbook_browser.cjs` on each action change. Test cancellation, the required reason and the resulting balance after a single confirmed reversal. |
| 1–5, 41–47, 55–57, 65–73, 101–105, 121–123 | Release, medium | The offline build and update checks passed. | The release owner checks the mobile and desktop journeys, isolated ledger tests and published assets. |

Android release notices cover controls 10–24, 41–47, 58–59, 65–73, 79–80, 101–105 and 119. Engineering and QA use the commit and the isolated workflow logs to check private history, approved URLs, disabled initial state, role removal, verified staff access, both reminder modes on a single version, competing edits and withdrawal. Browser tests open Super Admin Settings on desktop and mobile. The Android suite checks foreground notices, restart behavior, draft safety and the required update across outages. Repeat when editing authentication, announcements, signing or delivery. Confirm the public download matches the signed release and the live initial announcement is off. Never upload signing keys or their passwords to the repository or its runners.

Android 1.3.7 (version code 7) starts the permanent com.mushavobudget.app installation. The test application has a separate package name. Users sign in once in the new installation and can remove the test app after checking access. Pin each new signed release to the same package and signing certificate, with a higher version code. Keep the previous downloads available while older notices may be active.

The first audit caught an extra read when opening Settings. The website now reads Android settings when the Super Admin opens the editor. Keep the one-request navigation checks in place. The isolated database checks and Android 15 launch passed. Verify each new download against the release digest and repeat the installation check before enabling its notice.

## Desktop PWA installation

Client `40f3aae15eaf25980f38` follows `d8197e8`, the rollback point. The pull request and Development audit track the release commits. No database or Android package change.

| Controls | Scope and severity | Expected and observed result | Evidence and next check |
| --- | --- | --- | --- |
| 44–47, 65–73, 101–105 | Installation offer, medium | The previous HTML exposed a manifest on all 17 pages. The offline regression first failed on the sign-in page. All generated pages now defer installation to a device check. Phones and tablets suppress prompts, including iPad and Android desktop mode. A narrow desktop keeps the original manifest. | Engineering runs `pwa_install.cjs` on each build. Use `release_update_browser.cjs` to verify Chrome manifest discovery and cancelable prompts on the device profiles. A browser can still offer manual shortcuts. Treat ambiguous touchscreen Linux devices as tablets. |
| 1–5, 41–47, 55–57, 65–73, 101–105, 121–123 | Release, medium | Offline build, service worker cache, refresh, draft protection and signed Android package checks passed. | Release owner checks the published pages, original manifest and signed APK in `deployed-site.cjs`. Repeat on shell, install or update changes. |

## Android push and Super Admin announcements

The previous website release is 18d2736 and the last signed Android app is 1.3.7. Keep both available. Engineering checks access and staff verification (10–24, 58–59, 79–80, 119), automatic event routing and delivery (48–49, 78, 81–82, 85–89, 96, 106–116) and opt-in and privacy (5, 31, 51, 61–63, 72–76, 94, 98–100, 104, 107–108, 112–113). High severity cases include a reassigned phone, cancelled schedule, revoked membership, duplicate lease, stale reminder or cross-role delivery. The isolated SQL suites use fictional recipients and start with delivery disabled. Browser checks cover the announcement form. The Android workflow checks permissions, routing and installation. The sender uses mocked HTTP in CI. Retest on each change to identity, delivery or the provider. Store only redacted delivery outcomes. A release owner can pause dispatch by disabling the private push configuration while retaining email and in-app notifications. Never restore live sender credentials to a test database.

The first isolated run of 8d29151 passed the browser and device settings checks. The event fixture attempted a Family invitation before selecting its owner. The invitation guard correctly rejected the attempt. The fixture now selects its fictional owner before reserving a seat. Release checks repeat with a stale registration, invalid announcement text and an empty recipient list. The previous website version stays available until the signed upgrade has passed validation.

The isolated database suites on 3d7ca70 passed. An invisible background inbox refresh prevented a first-time staff consent prompt and the logout test erroneously restored a fictional session. The Android candidate 73630b8 fixes both cases. All 75 browser and Node checks passed and Android 15 verified sign-in, native permission checks, notification rendering, hidden lock-screen details, tap handling, duplicate prevention and sign-out. Sender validation against Firebase succeeded using a dry run. No private credentials, test APK or emulator fixtures belong in the distributed APK.

Version code 8 retains the permanent application ID and certificate. The release owner must check that both website downloads match their signed digests and that Android installs 1.3.8 over 1.3.7. Publishing an APK leaves the previously configured update notice unchanged. Revisit the delivery and consent controls after changing the mobile application or sender.

## Payment and balance fixes for Android 1.3.9 and the website

Controls 10–24, 36, 38–47, 51–52, 58–60, 65–73, 79–80, 83–84, 90–92, 97, 113 and 119. The candidate GitHub runs record the commit, environment and outcome. Use isolated fixtures only for writes.

- A payment just after local midnight could fail against yesterday in UTC. Run payment_dates.cjs and the payment_dates SQL suite to check a validated local zone, future dates, signed-in retries and old clients.
- The open dashboard could retain yesterday’s labels. Run workspace_day.cjs on the web and mobile builds. With the same rows, cross New Year, keep a chosen month and wait for a draft to finish.
- An estimated amount could open a payment that cannot be saved. Run estimated_payments.cjs to check confirmation, permissions and stale revisions before payment or proof.
- The selected Cashbook period could omit its starting amount and filtering could obscure the scope of totals. Check cashbook_ledger.cjs and financial_views.cjs against the report, with and without matches.
- A Paid filter could suggest the whole month was paid. Run command_center.cjs for whole-month totals, earlier unpaid bills and Family scope.
- A first paid Personal upgrade could appear as a renewal. Run finance_sale_types.sql and staff_finance_browser.cjs. Check both sale types in the report and exported audit with no change to income, review permissions or original actions.
- An on-screen Close could silently discard a payment draft. Run payment_drafts.cjs, the customer browser scenarios and Android phone tests. Check Close, Escape and Android Back, keeping proof and field values on cancellation.

## Android 1.3.10 and reviewed subscription grants

Engineering owns controls 10–24, 36, 41–49, 51–52, 58–60, 65–73, 78–82, 83–89, 90–92, 96–97, 101–116 and 119. Record each run against the candidate commit. Use only isolated identities, test notifications and fictional subscription grants for writes.

- First-time users could not reach signup and View plans returned to a status page. Check the fixed external destinations, guidance, comparison, manual refresh and return to sign-in on a phone.
- Family totals always included Personal bills. Compare both scopes for each month, search, status and account. Keep the current combined default.
- Taps lost payment decisions and announcements. Check inbox list, exact detail, receipt, decline reason, original audience, expired session, staff permissions, sign-out, duplicate delivery and account changes.
- A saved preference did not confirm that a phone had received a message. Check Android permission, registration, cooldown, consent removal and dispatch separately from the local acknowledgement. Keep tests private and distinguish provider acceptance from device receipt.
- Matching staff grants by a typed name could create an unwanted workspace. Select a verified owner and exact workspace, or explicitly choose creation. Exercise preview, role loss, changed terms, retry, the private audit record and opt-in grant notices. Check existing workspaces and billing history during isolated recovery.

Before publication repeat the database and browser suites and verify the signed installation over 1.3.9 on Android 15. Retain the existing customer notice and all prior hosted downloads. Recheck these controls when changing phone delivery, staff grants or access.

## Shared release number from 1.3.10

Engineering owns controls 41–47 and 65–73. The previous website heading displayed 1.3.2 while the signed download was 1.3.10. The new Android release test reproduced this discrepancy before the heading was corrected. Recheck on every release. Compare versions numerically, verify the published APK digests and check the newest app’s three packaged screens against the signed-in website pages. Production checks read the live version tags and download each signed file. The release runs record the tested commit and results.

## Priority 3 release checks

Engineering owns controls 10–24, 36, 38–47, 51–52, 58–60, 65–73, 78–84, 90–92, 96–97, 100–105 and 119–123. Record the commit tested for each platform. Use fictional records and isolated devices for all write tests.

- Reopen and resume with App lock on. Check cancellation, sign-out, private session storage, staff verification and the unsupported hardware path. Verify fingerprint and face authentication separately on compatible phones.
- Exercise Device default, Light and Dark. Check persistence, readable labels, narrow menus and unfinished forms.
- Track Personal and Family savings without posting any financial movement. Check permissions, duplicate requests, corrections, stale revisions and restoration of goals and actions.
- Compare actual payment dates across currencies and matching days. Reconcile reversed entries, filters, exports and Business permissions. Check spreadsheet escaping and Android sharing after account changes.
- Restrict subscription history to verified Super Admin sessions. Check attribution, prior terms, older records, renewals and repeat requests. Preserve existing grant and payment rules.
- Verify the signed upgrade over 1.3.10 and confirm the website version and download together. Keep prior downloads and the operator's saved update notice.

## Account links and Android forms

Engineering owns controls 6–28, 41–47, 58–59, 65–73, 79–80, 96–105 and 119–123. Test with fictional identities and a disposable mail service. Record the commit and run for the browser, Android and isolated backend before promotion.

- Open signup, password recovery and resend inside the signed-out Android app. Verify Free availability, currency preferences, duplicate submissions, offline handling, errors, dark mode and Android Back. Continue to open policy and purchase pages on the website.
- Check direct confirmation and recovery with the isolated inbox. Reject malformed, expired, wrong-purpose and already-used links. Preserve existing sessions and staff verification. Keep credentials out of logs, persistent client storage and requests for static assets.
- Match the public domain declaration to the release certificate. Test the cold and warm Android intent routes, both fallback pages and older email links. Publish and check both fallback pages before switching the email templates. Restore the old template destination if a delivery issue appears.
- Verify the signed installation over 1.3.11 and publish the matching menu version and download together. Leave the administrator's notice unchanged.

## Versioned Terms and Privacy policy

The release follows `445e7aa9`, the previous client and rollback point. The pull request and Development audit identify the candidate, the published commit and the two rendered notices. The website updates the documents used by Android's external links. The signed 1.3.12 package is unchanged.

| Controls | Scope and severity | Expected and observed result | Evidence and next check |
| --- | --- | --- | --- |
| 5, 31, 51, 61–63, 72–76, 94, 98–100, 104, 107–108, 112–113 | Notices and agreement, high | The old Terms failed the version check. Both pages now show a version, date and summary. The offline test compares the documents with recorded digests and database versions. | Engineering checks the signed-out pages, browser review, saved receipt, cancellation and retries on every revision. Keep prior release commits and digests, assign a new identifier for any changed text and add a migration changing the current pair. |
| 10–24, 58–59, 79–80, 119 | Account isolation, high | Only a verified session can confirm the current pair. Each account has one original server timestamp per pair. No acceptance is inferred from a visit, prior agreement or notification preferences. | Database reviewer runs the isolated acceptance and recovery tests, including staff verification, stale sessions, revoked access, duplicate writes and prior versions. Verify the private table and signed-out denial after release. |
| 1–5, 41–47, 55–57, 65–73, 101–105, 121–123 | Release, medium | Build, shell, update and signed Android file checks passed locally. | Release owner applies migration 075 after the candidate passes tests and before publishing the web client. Verify the production HTML, scripts, anonymous denial and APK digests. A web rollback preserves acceptance records. |

## Zimbabwe disclosures and version change

The previous release is `c566ab12`. The published web pages and the review prompt now identify Zimbabwe. The existing case-by-case refund process applies alongside the Consumer Protection Act's mandatory rights. The Privacy policy explains how to object, raise a complaint and ask about processing outside Zimbabwe.

| Controls | Scope and severity | Expected and observed result | Evidence and next check |
| --- | --- | --- | --- |
| 5, 31, 51, 61–63, 72–76, 94, 98–100, 104, 107–108, 112–113 | Policy revision, high | The previous pages failed the Zimbabwe check. The revised documents and version digests pass the offline tests. | The release owner verifies the operator information, current versions and signed-out pages whenever the disclosures change. |
| 1–5, 10–24, 41–47, 55–59, 65–73, 79–80, 101–105, 119, 121–123 | Prior agreements, high | Migration 076 advances only the current versions. An earlier confirmation remains dated and cannot confirm a different pair. | Engineering checks the previous pair, wrong versions, retry and fresh acceptance on fictional identities. Check the published versions and protected account functions against the release commit after deployment. |

## Android notification dispatch for 1.3.13

Release baseline `b0c578e4`. Mobile and delivery controls 48–49, 78, 81–82, 85–89, 96 and 106–116 cover both the existing minute schedule and the additional five-second check. Run the isolated dispatch suite on the candidate commit before enabling migration 077. It substitutes a transaction-local worker to test the private scheduler, disabled configuration, idle checks, newly queued events, retries, expiry, in-flight work and scheduled announcements. The original sender still checks consent and session validity. Local sender and website checks passed.

After promotion, confirm both schedules and successful runs, and check for a backlog without reading device tokens. Firebase acceptance and on-phone display are separate results. To roll back dispatch frequency, unschedule only `mushavo-android-push-fast`. The existing minute schedule continues to collect reminders and recover expired leases.

## Version 1.3.14 signup and subscriptions

Baseline website `5413b6d6` and Android `d4827e41`. Controls 5–28, 31, 41–49, 51, 61–76, 94, 98–105, 107–113 and 119–123 cover the two signup forms, private version records, payment permissions, mobile proof handling and release checks.

- New customers see the Terms and Privacy links beside Create account. Capture the two displayed versions on that action. Check the server time and the verified account separately. Preserve earlier agreements and keep Later available on review for accounts with no current receipt. Test both confirmation modes with disposable accounts, duplicate signup, resend, changed metadata and a stale version. Restore the pending records with their original account IDs. Existing customers, staff rights, marketing, phone preferences and reminders stay unchanged.
- In the Android release, compare the owner's subscription screens with the website. Test monthly and annual terms, Business annual availability, current currency, pending approval, inactive plans, eligibility, payment instructions, proof attachment, a lost submission response and workspace changes. Never submit a real payment during these checks.
- Run the isolated backend and browser checks on the proposed commit before deployment. Apply migration 078 before the updated website. Verify the disclosure on the published site and check access to agreement records. Keep the download and version at the latest signed app until the signed update passes the in-place installation check. Keep the existing release notice.

## Required policy review dialog

The website baseline is `44a47cb6` and the Android baseline is `d95b8a71`. Previously the review pushed Settings down the page and Later let a customer continue without agreeing. The current receipt still comes from the authenticated service. A failed background check cannot establish that a review is due. A failed confirmation keeps the dialog open. No notice wording, version, permission or server record changes with this deployment.

- Engineering and QA cover controls 5, 10–24, 31, 41–47, 51, 61–76, 79–80, 94, 98–105, 107–108, 112–113 and 119–123. In the release workflow check an account missing the current pair, an existing receipt, independent access to both documents, keyboard focus, phone layout, interruptions, retry and a single confirmed write. Check sign-out without consent and Android Back on the phone branch.
- Record the candidate and deployment results in the Development audit runs. Recheck the hosted script and stylesheet, public signup and existing signed APKs. Keep the published version and download at 1.3.14 until the signed Android upgrade passes its independent installation check. Preserve the saved update notice.

## Workspace directory alignment

At web baseline `79823756` and Android baseline `195f5801`, the narrow Analytics preview retained a 47% first cell while other fields spanned the row. Workspaces combined type, plan and email in a single string. The new shared directory keeps the first three headings aligned and wraps the email below them on phones. The original renderer failed the new Workspace heading regression. Both updated renderers pass the isolated checks for column labels, escaping, preview privacy, page offsets, empty results and restricted roles.

- Controls 10–24, 44–47, 58–59, 65–73, 79–80, 101–105 and 119–123 apply. Run the browser checks with fictional workspaces, including long names and emails. Check navigation, filters and pagination. Review the phone and desktop captures and the Development audit results for the candidate commit.
- No database or permission changes. Verify the deployed staff assets. Keep Android 1.3.15 as the public download until the signed 1.3.16 upgrade has passed installation checks. Keep the existing update notice.

## Super Admin email delivery

At baseline `6f920b73`, the payment review queue selected both Finance and Super Admin. Daily reminders could also reach a customer who became a Super Admin. Migration 079 limits review emails to Finance, suppresses automated due emails for Super Admin and cancels only waiting deliveries of those kinds. Existing staff alerts, Finance access, customer receipts, sign-in and user-requested account verification stay available.

- Engineering and QA cover controls 10–24, 41–49, 58–59, 65–73, 78–82, 96, 101–116 and 119–123. Run the payment notification, connected budget, inbox, staff alert and recovery fixtures before deployment. Test role changes between queueing and delivery. Confirm five Finance alerts and five owner messages with no Super Admin mail in the isolated inbox.
- Verify the two internal recipient functions, existing execute permissions, pending queues and payment notification switch after deployment. Check the production site and isolated recovery runs against the release commit. Keep account identifiers, invitation links and credentials out of the repository.

## Payment schedules and renewals

The 1.3.34 baseline is 909f8b67. Engineering owns controls 10–24, 36, 38–47,
51–52, 58–60, 65–73, 83–84, 90–92, 97, 113 and 119–123. Previously, paying
a 30-day bundle three days late still left 27 days until the next bill. The
new choice changes only the selected recurring bill. Existing schedules
continue to use the scheduled date. Partial payments wait for the balance
and full payment uses the latest actual payment date. An expired bundle
remains available for renewal without adding missed charges.

Run renewal_dates and renewal_forms on the website and packaged Android assets.
The isolated renewal_dates and renewal_notices SQL fixtures exercise the
old call format, Family assignment, payment and Cashbook retries, date
corrections, supplier reversals, reminders, forecasts, budget totals and
closure checks. Use the Development audit runs for the candidate SHA,
observed results and recovery evidence. Apply 110 and 111 together before
publishing the website. Check the hosted service worker and scripts after
deployment. Keep 1.3.34 as the public download until the signed upgrade
passes on Android. Retest when changing any payment writer or schedule.

### Android 1.3.35 manual download

The unsigned build passed the Android 15 clean-install check in GitHub
job 161965864181. The isolated inbox initially collided with a runner port.
The corrected test setup and both renewal suites passed on 932fb1b, including
the 64-table recovery exercise. The release file has the 1.3.34 certificate,
v2 and v3 signatures and the same 607 application files as the tested build.
Run the packaged renewal checks against the signed download and verify the
upgrade over 1.3.34 on the Android release branch. The Development audit
records the results and release commit. Retain earlier downloads and leave
the existing update notice unchanged.

## Payment deletion and reversal • 1.3.36

Engineering owns the release against 750770bf. Controls 10–24, 29–32,
36, 38–47, 51–52, 58–60, 65–73, 83–84, 90–92, 97, 113 and 119–123 cover
access, financial totals, evidence, recovery and platform delivery.

Deleting an active schedule preserves the original bill and all receipts.
Keep outstanding balance is the default. Cancel requires a reason. Kept
fixed installments include unpaid dates through the workspace day and
deposits against later dates. Expired prepaid services accrue no debt.
Restart creates a separate schedule with an explicit new date. Corrections
use the payment reversal path with linked Cashbook and statement safeguards.

The early isolated run caught an invalid intermediate calendar function.
The complete date filter now installs in one operation. Public Chrome checks
on e58a644 covered the new actions, access, reports and both phone and
desktop widths. The old APK rejected the changed draft controls as expected.
Rebuild and test the signed 1.3.36 package including unsaved drafts, the
Android 15 in-place upgrade and an offline launch. The Development audit
records the commit and results for every candidate and the main deployment.

Run archive_schedules, reverse_payment and archive_notices on fictional
accounts before shipping migrations 112–114 together. Recheck these and
the recovery drill when changing a posting, a payment schedule, a reminder
or a role. Check deployed files, release signatures and the download against
the tested commit. Keep earlier downloads and the current notice unchanged.

## Personal Reports trial • 1.3.37

Engineering owns the release against d92ee4a3. Controls 10–24, 29–32,
36, 38–40, 51–52, 58–60, 65–73, 83–84, 90–92, 97, 107–108, 113 and
119–123 cover entitlement, privacy, totals, recovery and platform delivery.

Migration 115 gives eligible existing Free Personal workspaces 720 hours
from rollout and new accounts 720 hours from signup. A paid term consumes
the trial. The final seven days show an in-app reminder. No renewal notice,
charge or change to Cashbook dates, shared roles or payment history is due.
Reports use the same underlying customer records as Payments. The server
verifies access for the new clients, and older clients need a manual update.

Local financial fixtures passed for monthly CSV, print and expiry. The
signed package retained the release certificate, alignment and all 607
application files. Run reports_access on isolated accounts and
reports_trial_browser on the website and packaged assets, including
failed access checks and direct links. The public Development audit records
the exact candidate and results, including the Android 15 upgrade, recovery
exercise and post-deployment comparison of website and download bytes.

## Email reminder prompt • private review on 1.3.37

Engineering owns this local candidate against 997b7575908279d1efd7f7ce393c0000bda03c1b.
Controls 10–24, 29–32, 51, 58–59, 72–76, 79–80, 104, 107–108 and 119–121
cover membership, verification, consent, recovery and access after a switch.
Treat a cross-account reminder change or an unsolicited email as a release blocker.

An eligible Personal or Family Dashboard checks its member's own status after
policy review. Opening Settings requests no code. Only choosing Remind me later
saves a 72-hour delay. An enabled preference overrides a delay. A pending code
leads to the existing confirmation screen. The supplier workflow is unchanged.

The first simulated display failed because the absence of a dialog was not a
boolean. The initial Settings route also reopened verification on refresh.
Both regressions passed after normalizing the dialog check and consuming the
link once. Guarding the browser listener fixed the headless Business fixture.
The offline route suite, seven prompt tests on each client, the staged Android
checks and simulated Personal and Family navigation passed. These use
fictional records and simulated time. No message was sent.

Before release, run tests/reminder_prompt_browser.cjs with Chrome, repeat the
Android overlay check with --browser and run tests/isolated-backend.sh for
migration 116, its access cases and recovery of the new delay table. Recheck
these paths after any membership, reminder, automatic refresh or policy change.
No public candidate, deployment or Android release was requested for this review.

## Email reminder release • 1.3.38

Engineering owns the public candidate against 997b7575. Apply the prompt
review controls above plus 36, 38–40, 41–49, 65–73, 78–82, 96, 106–116
and 119–123. The release includes migrations 116–118, the website and
the signed Android manual download. Retain all earlier downloads.

The old scheduler checked only every fifth minute. A preference after 23:55
could miss the local day entirely. The new minute job covers the gaps and
wakes delivery only for new eligible messages. The five-minute sweep retains
retry and recovery duties. The daily unique key, claim checks, Super Admin
exclusion and explicit opt-in remain in force. Test the last minute of the
day, repeated local times, payment, opt-out and duplicate calls on fixtures.

Cross-check the reminder selector against database civil time, including
fractional offsets, seasonal changes and saved aliases. All 489 regional
identifiers plus UTC were compared for December 2026, January and July 2027.
The server's Havana offset follows IANA 2026f, where older device data differs.
The missing offset regression passed after refreshing the server list on
every opening. The offline suite and both signed certificate checks passed.

The Development audit records each commit, browser results, isolated inbox,
recovery and Android 15 upgrade checks. Verify the deployed functions, both
schedules, site versions and exact download after a passing candidate.
Recheck after any sender, scheduling, time zone, role or policy changes.

### 1.3.39 · Reports charts and Settings navigation

Controls 5, 10–24, 31, 36, 38–40, 41–47, 51–52, 58–59, 61–63, 65–76, 79–80, 83–84, 90–92, 97, 99–105, 107–108, 112–113 and 119–123. The application maintainer owns the web and Android checks against the 1.3.38 baseline `30a4a429e6094a18fe97bb950ea0712ada73b5b3`. Use synthetic records only. A changed total or a disclosure blocks release.

Local findings before correction (medium, user interface) — the navigation regression found the duplicate account shortcut in the baseline. During chart development, a USD 39.75 and USD 10.25 split placed both percentage labels at the same coordinates. Check the two midpoints separately, including on a narrow display. Also verify the Settings actions, direct deletion route and the previous Android client.

Local recheck passed — `sh routes.sh` and `bash android-credentials/charts-139/verify.sh dist/downloads/Mushavo-Budget-1.3.39.apk --offline`. The duplicate entry is gone in all three workspaces and Settings retains its actions. The chart labels are on opposite sides of the pie. The chart tests reconcile paid dates, archived history, reversals, purchases, transfer fees, role and trial changes, original currencies and multiple payers with the same name. The signed APK verified against the preceding signing certificate, with 607 application files checked. SHA-256 `62f8a910bc228d167113120ee23c884a4238df88f48f0a7559ae568956997554`.

The release owner must recheck the candidate SHA on `audit/android-1339-report-charts` and its pull request. Require passing Chrome fixtures at 320 and 1200 pixels, the Android 15 in-place upgrade, the isolated backend and the existing release and preview checks. Confirm the merged tree, live website assets and matching signed manual download after deployment. No database change or update notice is involved. Retain 1.3.38 for comparison.

### 1.3.40 · Browser checkout for manual subscription payments

The release owner covers 1–5, 6–24, 29–32, 34–36, 38–47, 51–52, 55–63, 65–76, 79–84, 90–92, 97, 99–105, 107–108, 112–113 and 117–123. Baseline `3293da318d38a57f58957b854fde99fc827b50b4` opens payment submission in the direct Android client. The expected change moves it to an authenticated checkout in the browser. Incorrect access, duplicate invoices, unintended charges or changes to previous entitlements block release.

Local checks passed on the web and the signed 1.3.40 APK using `sh routes.sh` and the offline checkout-140 verification script. The package has 607 verified application entries and preserves the previous signing certificate. Tests check the owner, workspace, plan, period, currency, extra places, existing drafts, stale sessions, double taps and lost connectivity. Browser return fetches the current plan instead of treating navigation as evidence of payment. The existing manual review and history stay in place. No gateway, subscription charge or external email is part of this rehearsal.

Public release gate — run `tests/checkout_billing_browser.cjs`, `tests/checkout_route_browser.cjs`, the Android packaged controls, Android 15 upgrade and all isolated SQL and recovery tests on the candidate commit on `audit/android-1340-browser-checkout` and its pull request. Use only fictional accounts. Confirm migration 119 keeps the checkout table private and out of restored data. Check the owner-only RPCs and expiry cleanup before releasing the clients. Verify the checkout route, production files and manual download after deployment. Retain 1.3.39 and the prior manual APIs for compatibility.

Public recheck for `da096abd` — the Chrome fixture attempted to overwrite a constant before exercising the first payment. Correct the fixture to stub the underlying API function in the same way as the existing billing suite. Re-run both the web and Android cases on the next candidate. Production held.

The revised Chrome fixtures passed in the pull request. The isolated database check caught a separate problem in its new test. A nested call tried to read a new checkout in the SQL statement that created it. The stable read used the statement's earlier snapshot. Keep the production read stable and exercise creation and reading as separate statements, matching the two client requests. The new test must pass before migration.

The login and checkout assertions passed on `9132ce5c` but temporary Chrome profile removal hit ENOTEMPTY as the browser wrote its last files. Wait for the local server to close and use bounded asynchronous removal retries as in the other browser suites. No application or financial data is involved in test cleanup.
