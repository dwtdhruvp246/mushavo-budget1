# Mushavo Budget 1.3.23

Buildless web client with Supabase Auth, Postgres and private receipt storage. The public trial bill is fictional. Account data is stored in the separately provisioned Mushavo Budget 2 project.

## Setup

Serve dist/ over HTTPS. For local development, use Node.js and run `sh routes.sh`, then `python3 -m http.server 8080 --directory dist`. The public site is https://mushavobudget.com. The route build renders Home, About, Pricing, Contact, Privacy and Terms into HTML from `dist/public-content.js`. Their interactive behaviour lives in `dist/public-ui.js`. Apply migrations/ in numeric order to an empty Supabase project. Set its URL and publishable key in config/production.json. New account emails use https://mushavobudget.com/confirm-email/ for signup and resend. Password recovery and invitation verification from the branded site use https://mushavobudget.com/account-link/. Enable both trailing-slash URLs in Supabase Auth before deploying this configuration. Keep the previous pages.dev confirmation and account-link destinations, including the invitation return with its intent parameter, enabled for outstanding links. A valid older invitation can still pass its single-use code to the branded site where the original browser holds the verifier. Use Supabase’s verification link ({{ .ConfirmationURL }}) in the signup email template. Set up the approved sender and email delivery in Supabase Auth. Set email confirmation according to your sign-in policy. Configure the Custom Access Token Auth Hook to run public.mushavo_access_token_hook and apply the migrations through 012 for self-service signup. Set the first staff account's Auth UID and role in public.staff using a database administrator account. Publish actual prices in Admin → Plans before selling paid subscriptions. An authorized Super Admin can grant eligible shared workspaces to verified users.

## Routes, records and checks

| Entry | Action and inputs | Gate and downstream check |
| --- | --- | --- |
| / | Step through the sample electricity bill | Public. Explore a USD 120 bill recorded in USD 50 and USD 70 installments. |
| /about | Read the payment model and workspace options | Public. Follow the plans link. |
| /pricing | Choose cycle, currency and available plan | Published prices. Signup and Subscription carry purchase intent. |
| /contact | Send a reply email and message, with a country for availability questions | Rate-limited public intake. Accepted messages enter Admin Enquiries. |
| /privacy, /terms | Read file visibility, data request and subscription information | Public. Also reachable from the signup and Settings screens. |
| /sign-in, /app.html | Submit credentials | Staff open the staff console. Customers open their workspace. |
| /create-account, /signup.html | Submit name, email, currency and password | Signup creates a Personal workspace. When email confirmation is enabled, follow the confirmation link to sign in. |
| /forgot-password, /resend, /account-link | Request and consume Auth email links | Verified session for recovery and account access. |
| /workspace, /v1 | Select accessible workspace and navigation tab | Refresh and switch requery the selected records. |
| Dashboard, Payments | Schedule a bill, record an installment or purchase, open its payment history and view proof | Workspace membership. Due date and bill link records to History and Reports. |
| Cashbook | Open account, cash in, link payment, transfer, reverse | Personal owner. Balances exclude reversed movements. |
| Family & Members, Team | Invite a registered family member, accept or decline, inspect roster | Active shared workspace, owner and seat checks. |
| Reports | Select a month and original currency, view a converted estimate, and export | The estimate uses dated exchange rates and the account default. CSV exports keep the original amounts. |
| Subscription | Quote configured price, submit payer name and payment reference, staff review | Invoice snapshot. Approval creates receipt identifier and entitlement. |
| Requests & Approvals, Budgets | Request spend, review another member's request, set monthly amount | Business. Approved request links one bill to settlement and budget totals. |
| Settings, Support | Request recovery, open a ticket, read and reply in thread | Authenticated workspace. Staff queue retains conversation. |
| /admin | Review directory, prices, entitlements, finance, enquiries and tickets | Super Admin can open workspace and customer records. Finance and Super Admin can inspect subscription invoices, payer information and proof. |

See [Budgeting currencies](docs/currencies.md) for the worldwide catalogue, workspace preferences, billing currencies and transfer behavior.

## Customer and staff access

Creating a customer account automatically provisions one Personal workspace with the selected currencies. With email confirmation off, signup opens that workspace immediately. With confirmation on, Supabase requires email verification before issuing the customer session. Migration 012 also provisions customers who were waiting for staff approval.

Staff console access requires a separate assignment in `public.staff` with the role `Super Admin`, `Finance` or `Support`. To create a staff-only identity, set `app_metadata.staff_only` to `true` through the Auth Admin API when creating it, then assign its staff role. Staff assignments take priority at sign-in. Removing a customer’s access preserves their workspace records.

## Tests

The [development audit](docs/development-audit.md) applies to each feature change. GitHub Actions builds the site and exercises the SQL, Cashbook retry and receipt recovery checks in disposable Supabase projects. Cloudflare runs the offline checks before publishing.

Run tests/financial_flow.sql and tests/shared_cashbook.sql separately in an isolated Supabase test project after applying migrations. Both create fictional users inside transactions and roll back all data. Tests assert account isolation, payment retry, leap-month installment attribution, request approval and settlement, linked cash out, paired transfer and reversal. Run node tests/ui.cjs to check public rendering, recurrence calculations and the workspace shell with synthetic records.

## Coverage and configuration

This release covers the workflows listed above. The full rebuild brief additionally specifies multi-family ownership and seat proration, company setup drafts, supplier and reimbursement workflows, advanced report conversion, account deletion and staff audit authority, push reminders and live cross-device updates. These remain incomplete. End-to-end delivery to a real inbox, real payment instructions and device delivery require separate verification. Public prices are intentionally empty until published by staff. The original Mushavo logos are in the repository root. The browser uses smaller, pre-generated logos and app icons in `dist/assets`. Cloudflare Pages builds main with sh routes.sh and publishes dist/.
