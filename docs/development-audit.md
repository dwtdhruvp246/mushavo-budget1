# Audit checks during development

For each change, use the original control numbers from the Mushavo Budget 2 audit. Keep the detailed 123-control register private. The person making the change owns its checks until a named reviewer takes over.

| When the change touches | Audit IDs to start with | Evidence to collect before shipping the affected feature |
| --- | --- | --- |
| Workspace membership, permissions, Auth or staff | 10–24, 58–59, 79–80, 119 | Exercise the permitted role with two fictional workspaces on an isolated backend. Check effective database permissions. For staff MFA changes, verify enrolment and recovery before enforcement. |
| Amounts, schedules, payments or entitlements | 36, 38–40, 51–52, 60, 83–84, 90–92, 97, 113 | Reconcile Dashboard, Budgets, Reports, CSV and print by currency and due month. For writes, cover retries, concurrency and the previous client on existing history. |
| Receipts and recovery | 29–32, 42–43, 75, 99–100, 104, 112, 120–121 | Verify the linked payment, private object access and the file checksum on restore. Check expiry and removal when the permission changes. |
| Public forms and release configuration | 6–9, 23–28, 34–35, 44–47, 61–63, 117–118 | Check server validation, published configuration, user-visible errors and destination from the built preview. |
| New delivery channels or providers | 48–49, 78, 81–82, 85–89, 96, 106–116 | Activate the original conditional controls when their trigger first appears. |
| Every release | 1–5, 41–47, 55–57, 65–73, 101–105, 121–123 | Record release SHA and environment, check the affected features, verify ordinary public navigation after deployment and retain the last known working release. |

Run `sh routes.sh` from the repository root to build the site and run the offline checks. With Docker, Node and the Supabase CLI installed, `bash tests/isolated-backend.sh` runs both SQL suites and the receipt recovery exercise in a disposable local project. Run backend checks before releasing database, authorization or Storage changes. Use only fictional accounts and receipts.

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
