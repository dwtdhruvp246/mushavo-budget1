# Audit checks during development

For each change, use the original control numbers from the Mushavo Budget 2 audit. Keep the detailed 123-control register private. The person making the change owns its checks until a named reviewer takes over.

| When the change touches | Evidence to collect before shipping the affected feature |
| --- | --- |
| Workspace membership, permissions, Auth or staff | Exercise the permitted role with two fictional workspaces on an isolated backend. Check effective database permissions. For staff MFA changes, verify enrolment and recovery before enforcement. |
| Amounts, schedules, payments or entitlements | Reconcile Dashboard, Budgets, Reports, CSV and print by currency and due month. For writes, cover retries, concurrency and the previous client on existing history. |
| Receipts and recovery | Verify the linked payment, private object access and the file checksum on restore. Check expiry and removal when the permission changes. |
| Public forms and release configuration | Check server validation, published configuration, user-visible errors and destination from the built preview. |
| New delivery channels or providers | Activate the original conditional controls when their trigger first appears. |
| Every release | Record release SHA and environment, check the affected features, verify ordinary public navigation after deployment and retain the last known working release. |

Run `sh routes.sh` from the repository root to build the site and run the offline checks. With Docker, PostgreSQL client tools, Node and the Supabase CLI installed, `bash tests/isolated-backend.sh` runs both SQL suites and the receipt recovery exercise in a disposable local project. Run backend checks before releasing database, authorization or Storage changes. Use only fictional accounts and receipts.

Cloudflare production uses the `main` branch. A preview without a test backend can display the public pages. To exercise account and data flows, configure both `MUSHAVO_PREVIEW_SUPABASE_URL` and `MUSHAVO_PREVIEW_PUBLISHABLE_KEY` for a separate test project in the Pages preview environment.

For each applicable control, record its ID, scope, severity, responsible role, commit and environment, expected and observed result, evidence, next action and recheck date or named trigger. Use the audit’s five statuses. Record a failed case before fixing it, then rerun the same case on the release candidate. Hold the affected release when workspace data is exposed, a staff action is unauthorised, a transaction repeats, a total is wrong or records cannot be recovered. Keep private findings, recovery details, customer records, credentials and signed links out of public issues and logs.
