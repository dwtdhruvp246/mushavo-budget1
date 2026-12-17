# Connected budgeting features

Personal and Family workspaces support changes to individual installments, verified bill reminders and set-aside targets. Cashbook statement imports and payday forecasts belong to the Personal owner. Business continues to use its ledger and approvals.

## Release

Apply migrations 030 through 037 in numerical order before serving the updated workspace assets. Migration 030 assigns historical Personal and Family payments to installments using the original bill ID and due date. The transaction preserves payment IDs, amounts, dates and receipt paths. A revised schedule requires a current client to submit a new payment. Keep an occurrence-aware reader available in a rollback.

Build the site with `sh routes.sh`. The isolated backend suite in `bash tests/isolated-backend.sh` verifies migrations, authorization, real financial commands and concurrent requests using fictional accounts. The release workflow also tests the five entry points in Chrome. Use the ordinary authenticated API for new financial writes. Customer clients have read policies and narrowly granted command functions.

## Personal bills and payment corrections

Apply migration 055 after 054 before publishing these controls. It adds two owner-only functions and keeps previous payment values in a private table. Include `mushavo_internal.personal_payment_edits` in backups with the payments and receipts.

In **Dashboard** or **Payments**, choose **Schedule a bill**. The Personal bill currency list uses the default and additional currencies from **Settings → My budgeting currencies**. A bill saved in a currency you later removed keeps that currency. Tap, focus or hover over the **i** beside recurrence, custom interval or reminder days for help.

In **Payments**, open a bill and select **Edit bill** to change its schedule details. When a payment is already recorded, the original amount, currency and dates stay fixed. Use the installment controls for changes to individual due dates.

To correct an entry, open it under **Payment history**, select **Edit payment** beside the amount and choose **Save changes**. The payment keeps its original identity, currency, payer and proof. Editing a payment updates the remaining balance for its installment. A one-time purchase also lets you correct its name and category.

If a payment is linked to Cashbook or included in an opening balance, the editor explains why the amount and date are fixed. You can still correct the payment method, reference and notes. Paused schedules and voided payments stay read-only.

## Switching between Admin and a budget

With both staff and workspace access on the same login, select **My workspace** at the top of the Admin navigation. This opens the last workspace used in that browser if it is still available, or the account's Personal workspace. Use the workspace picker to change budgets. **Management → Workspaces** remains the staff directory.

In Personal, Family or Business, select **Admin console** under the workspace picker to return to the Admin dashboard. On a phone, open **Menu** first. Complete staff verification if prompted. Staff access alone does not grant membership in any budget. These links respect existing workspace roles, plan limits and sign-in checks.

## Plan availability

Apply migration 048 after 047 before serving the new signup and pricing pages. It preserves all four switches and every price.

In **Admin → Management → Plans**, a Super Admin can turn Free, Personal, Family or Business on or off independently. Each switch saves immediately. Keep a paid plan off while preparing its prices. If it is already on, adding a matching active price makes that offer available to customers.

- A paid plan with no active price displays **Coming soon**. An enabled plan without a matching billing period or currency also displays **Coming soon**. A disabled plan with configured prices displays **Unavailable**.
- Turning Free off closes standalone Free signup. Customers choosing an available paid offer still receive the initial Free Personal workspace used for manual payment. A price selection grants no paid access. Finance approval is still required.
- Turning a plan off stops first purchases, including a Free customer's first upgrade to Personal. Existing customers retain access, renewals and eligible extra places. Staff can finish reviewing payments already submitted. Draft invoices remain visible.
- A stale switch is rejected if another operator already changed it. Refresh Plans to confirm any interrupted save.

## Business setup, approvals and receipts

For the update after 048, apply 049, 050 and 051 in order before serving the new assets. The plan switches, prices and existing balances stay unchanged. Keep the receipt-aware client available for rollback. Older open setup forms may ask the owner to refresh. Check Activity before re-entering an interrupted transaction.

- In Company details, choose a time zone by region and city or choose UTC. Correct an invalid saved zone here to continue with the existing draft.
- Open a saved first record from Overview. All open copies share one posting ID. A changed or replaced draft must be reviewed again. Separate purchases can still have the same amount.
- Check the submitter before approving or declining an expense or spending request. Repeated titles include a short request number. New records keep the names shown at submission and review. For older records the upgrade uses available names in that company and preserves existing history. Missing historical information stays marked as unavailable.
- Select **Attach a receipt after saving** or open an existing record and choose **Attach receipt**. Save one JPG, PNG, WebP or PDF up to 10 MiB. Cover unrelated details first. Owners and Reviewers can attach supporting files to eligible records. A Member can attach proof to their own eligible request, expense or claim. People who can open the record can view its linked proof. Links last one minute. Linked files cannot be replaced through the app.
- If an upload fails, retry the receipt or check the original record. The transaction has already been saved. A request, its matched supplier invoice and each payment can have separate evidence. Preserve private file contents alongside the database backup. Restore missing linked Business files through the authorised backup operator and verify the checksums and access with customer roles.
- In Reports, **Overdue** includes the remaining amount on a partially paid obligation. Search a supplier invoice number to find its payments. Each payment retains its own reference. CSV adds **Invoice reference** after the existing columns.

## Business accounts

Apply migrations 044, 045 and 046 in order after 043, before deploying the updated workspace assets. Existing active accounts keep their balances and history. New companies start from a draft. Older screens cannot activate a company with a single account save. Keep an opening-aware client available for rollback. Business signup and prices are unchanged.

1. In **Business → Accounts → Add account**, the Owner chooses a common start date and enters each account name, company-defined type, enabled currency and optional department. Only the Owner sees the saved draft. Return through **Overview → Resume setup**. Saving a draft leaves the ledger unchanged.
2. For each account, use the balance at the start of the selected day. A blank balance can be saved for later. Verify even a zero balance and enter the source of the check, such as a statement date or till count. Never enter banking credentials.
3. Use **Review assignments** to match each active receipt and payment on or after that day to one account in its original currency. Earlier activity belongs in the opening amounts. Choose a later date if preferred. A date change clears assignments and requires fresh verification. Unpaid bills stay due.
4. Check the opening and projected balances by account and currency. **Review and activate** requires explicit confirmation. If a transaction or the saved draft changes, refresh and review it again. Activation links the original records once and fixes the start date. The ledger only records activity that happened outside Mushavo.

After activation, add further accounts individually. Each new receipt, payment or reimbursement needs an active account in its currency that is open on the transaction date. Payment method remains separate from the account. A claimant cannot approve, record or reverse their own reimbursement. Another Owner or Reviewer can approve it and record the payment. An ordinary company-paid expense remains separate from an employee claim.

Owners and reviewers can record same-currency transfers and check balances against a statement or cash count. A transfer changes two balances together. Only the fee counts toward spending. Owner contributions, drawings and loan principal affect balances separately from the operating budget. Reviewers can save draft checks. Owners sign off matched balances with an evidence reference, reopen with a reason, correct an unlocked opening and archive cleared accounts. The signed-off date and all earlier dates are locked.

## Business daily checks and reports

Apply migration 047 after 046 before serving the updated account forms. Existing account balances and signed checks are preserved. Older clients can still read their permitted history and must refresh before signing a new check.

- Open Overview to compare recorded cash with unpaid commitments in each currency. Expand a currency to see the accounts and amounts owed. Recurring obligations include past dates and the next 30 days. A missing account leaves cash unknown. This estimate does not reserve funds.
- Open Accounts, select an account and choose Reconcile. Compare every entry through the selected date with the statement or cash count. Untick entries that have not cleared, record a timing reference and enter the observed balance. An outstanding payment increases the expected statement balance. An outstanding deposit reduces it. The recorded cash balance stays unchanged.
- A Reviewer can save a draft and explain an unexplained difference. The Owner can sign off only when the difference is zero and the required references are present. Outstanding items return on each subsequent check until cleared. Reopen an affected signed period before correcting an older entry. Clear every item before archiving, even when outstanding amounts offset.
- In Reports, apply the date and account, department, currency, category or other filters before exporting. Payment dates determine operating cash flow. Budget allocations keep the due date. Ageing uses the current outstanding amounts, grouped by employee or supplier and currency. An account selection excludes unpaid obligations without an account. Statements show actual money in and out, including transfers, and appear only when the filters allow complete balances.
- Active Owners and Reviewers can print or export the full applied selection. Store exports privately. Members and Viewers keep their limited views. Expired subscriptions keep role-appropriate read-only history.

## Zoho Mail

Deploy `supabase/functions/bill-reminders` to the Mushavo Budget 2 project. Its scheduled POST uses a private, database-generated token and explicit worker authorization. Set these Edge Function secrets for the Zoho mailbox that may send as **notifications@mushavobudget.com**.

| Secret | Value |
|---|---|
| `ZOHO_MAIL_ACCOUNT_ID` | Numeric Zoho Mail account identifier |
| `ZOHO_CLIENT_ID` | Client ID for the sender's OAuth application |
| `ZOHO_CLIENT_SECRET` | OAuth application secret |
| `ZOHO_REFRESH_TOKEN` | Refresh token with the `ZohoMail.messages.CREATE` scope |
| `ZOHO_REGION` | Zoho data center code. US is the default. EU, IN, AU, CA, JP and SA are supported. |

Set Supabase Vault secret `mushavo_reminder_endpoint` to this project's deployed HTTPS function URL. Each environment has its own endpoint and scheduler token. The database probes sender readiness even when the queue is empty. After setting credentials, run `select mushavo_internal.reminder_tick()` following a reset of `probed_at` on the single internal transport row, or allow the next scheduled probe. Settings enables opt-in after Zoho accepts sender authorization. Use a controlled, opted-in test mailbox for a delivery check.

Users verify their email for each workspace with a six-digit code. Each code can be used once and expires after 30 minutes. Delivery checks current membership, assignment, subscription status, email address and installment balance. Unsubscribe works while signed out and requires an explicit confirmation. A timeout after a send is recorded as an unknown outcome. Inspect that delivery with the provider before any manual retry. Monitor counts by state and last successful sender probe. Diagnostics expire after thirty days.

Verification emails link to the code form for their workspace. Due emails identify the original installment so the app can find its current due date after a schedule change. Both links carry their destination through sign-in and recheck workspace access. The isolated release tests deliver the worker’s messages to a local inbox and exercise both links in a browser. When changing email links, publish the compatible workspace client before the sender.

[Zoho Mail send API](https://www.zoho.com/mail/help/api/post-send-an-email.html)

## Financial checks

- Move a January installment into February and compare Dashboard, Payment History, Reports and CSV. Record a partial payment. Adjust the total with a reason and confirm a second payment cannot exceed the remaining amount.
- Import a CSV from the selected account. Replaying a confirmed batch must preserve movement counts. Include two equal legitimate purchases, a separate wallet fee, a paired own-account transfer and a payment already recorded in Cashbook.
- Reserve cash against a bill. The ledger balance stays constant while available cash falls. Confirm payment from the earmarked account, reverse its debit, and check the reserve is restored once. A Family target exposes reported amounts only.
- Check the lowest available balance for every account on every day before payday. Compare the closing balance to the intraday low when money arrives later. Review unmatched payments, unassigned bills and spending assumptions before displaying a covered result.

## Subscription renewal emails

The workspace owner receives three reminders and one payment receipt for a paid term. Renewal still requires a manual payment and staff approval. These transactional messages use the confirmed account address independently of the owner's bill reminder opt-in. They never read a member's email or use the payer name as a delivery address.

| Event | Delivery rule |
| --- | --- |
| Three days left | On the third calendar day before expiry, at 09:00 or the expiry clock time if earlier. |
| One day left | On the previous calendar day at the same scheduled time. |
| Expiry | On the first five-minute check at or after the paid-through timestamp. Expiry notices lapse after 24 hours. |
| Renewal approved | On the next check after approval. Includes the amount paid, receipt ID, new paid-through date and an owner-only link to print or save the receipt. |

The clock uses the owner's saved time zone for that workspace, then their Personal workspace setting, then UTC. The sender checks the plan, owner, eligibility, invoice status and date again when it claims a message. Pending review pauses notices. A decline permits any notice whose window remains open. A successful renewal changes the term immediately, including when extra seats only take effect later. Old reminders cannot open a new quote for a different term. An initial upgrade to Personal, a new shared workspace and a seat purchase do not trigger renewal receipts.

The displayed renewal amount uses the active price for the current plan, term, currency and seat count. Owners confirm the latest quote in Subscription before paying. Missing prices lead to instructions to check the quote or contact support. No bank details, payment references or proof files are embedded in emails.

### Release and checks

1. Run `sh routes.sh`, the browser billing checks and `bash tests/isolated-backend.sh` against disposable data. The latter sends only to the local inbox. Review the approved email subjects and check the sign-in links for Personal, Family and Business.
2. After approval for production, publish the compatible client and verify the deployed assets against the tested commit. Apply migration 038 to the project used by that client. A new installation has a null activation time. Keep it disabled until both client and sender are ready.
3. Deploy the existing `bill-reminders` function with its complete directory, including `subscription-mail.mjs`. Preserve the existing scheduler token check, Zoho sender configuration and five-minute job. Confirm both subscription RPCs are service-only, the existing job is active, and the queue is empty before first activation.
4. Activate by running `update mushavo_internal.subscription_mail_config set enabled_at=now() where singleton and enabled_at is null returning enabled_at;` as the database operator. The initial timestamp excludes earlier expiries and approvals. Inspect the next scheduled run and queue counts without printing addresses or tokens.
5. For rollback, set `enabled_at=null` on the singleton before reverting the sender or client. In-flight handoffs can still finish. Reconcile any intervening approvals before reactivation. Recovery environments must start with no sender endpoint, no subscription delivery rows and no activation timestamp.

Only a matching lease can complete a delivery. Explicit rate or authorization refusals allow up to four attempts. An uncertain handoff, a lost acknowledgement or a timed-out lease requires checking the provider before any retry. Queue records expire after thirty days. Review failures and unknown outcomes by state. A provider acknowledgement alone cannot confirm inbox placement.

## Payment methods and decisions

In **Admin → Configuration → Payment Methods**, select the country the customer pays from. The Super Admin starts on Zimbabwe and can configure Bank transfer, EcoCash, InnBucks, Cash and Other. Every other country has its own Bank transfer, Cash and Other settings. Use Other for an additional local arrangement. Each starts off. No country inherits another country’s details. Save a draft, verify the receiving details independently and enable each approved option. Enter only the details a paying owner needs. Never enter banking passwords, PINs or verification codes. The change history records the administrator, date, revision and enabled state without copying past account numbers.

Under Subscription, the owner chooses **Paying from** on a positive quote. This is a self-declared payment country. The website does not infer or verify residence from currency, time zone or IP address. It shows enabled instructions only for the selected country on a USD quote. The choice does not change the price, currency or subscription. A new selection clears the previously displayed payment details. The invoice retains the chosen country and excludes the receiving account details.

When the country has no enabled methods or the quote uses another currency, choose **Request instructions from Finance**. The account holder can also submit a reference for a previously arranged payment. The website confirms the request separately from any payment submission. It combines repeat requests for the same open item and limits each owner to four new requests in an hour.

In **Admin → Finance**, Finance or Super Admin staff see up to 50 open requests, oldest first. Reply manually using the customer’s confirmed email, verify the applicable arrangement for the country and currency, then choose **Mark answered**. This button closes the request without sending a message. Public contact enquiries remain separate. Payments take place outside the website. Changes to the receiving details require the owner to check a fresh quote. On an older installed app, use the current website if the selected method is missing. Finance should check an existing payment against the original arrangement before asking anyone to pay again.

Every five minutes, the existing sender checks for payments awaiting review and emails eligible Finance and Super Admin staff. The signed-in reviewer can open the invoice from the alert. An owner receives a private link after a decline and a receipt after approval of a new paid plan or paid extra places. The existing renewal sender handles genuine renewals. A no-charge change has no payment receipt. Staff alerts and decision emails omit account numbers, proof files, references and review notes.

### Deployment and recovery

1. Run the offline, browser and isolated backend checks. Check every price, including inactive prices, for existing instructions before applying migration 039. If any exist, pause for a review of those destinations. Keep the previous client and sender for rollback.
2. With migration 038 in place, apply 039 through 042 in order. For an upgrade from 040, apply 041 and 042 together before serving the new website. Existing destinations and revisions are assigned to Zimbabwe. Verify all five Zimbabwe settings, an empty international configuration and restricted access. Publish the compatible website and verify the served build. The country update leaves an active sender unchanged. For a first installation, deploy the complete bill-reminders function with its existing authentication and delivery settings. Verify the empty new queue, scheduler and sender before activation.
3. Activate the new notifications once with `update mushavo_internal.payment_mail_config set enabled_at=now() where singleton and enabled_at is null returning enabled_at;`. Keep the separate subscription mail schedule active. Review queue counts and reconcile uncertain deliveries with the provider before retrying.
4. To roll back, clear the payment activation timestamp before reverting the sender. Disable methods in the admin panel before reverting the website. Retain the private tables, invoices and audit history. Review pending invoices and intervening decisions before reactivation.
5. Protect backups of the private payment methods, change history and payment instruction requests together with the billing records. Restore into an isolated environment without sender endpoints, queue rows, review markers or mail activation timestamps. Verify receiving details before accepting payments. Re-enable sending only after the recovery checks.

## Business records

Apply migration 043 before deploying the updated Business screens. To enter an invoice for an approved spending request, choose **Match approved spending** on the supplier bill. The amount and currency must agree. The invoice completes the existing bill. If a payment already exists, keep the original due date.

Use distinct references for separate, equal instalments on the same bill and date. Owners and Reviewers can open a payment in Activity and select **Reverse payment record** with a reason. This corrects the recorded balance and preserves the original entry. It does not move money. Claim details distinguish the employee, reviewer and payment recorder.

A budget is identified by the month in which its company reporting period starts. The warning includes payments and unpaid amounts by due date. After expiry members keep read-only access to the records allowed by their role. Owners can renew through Subscription & Billing. New Business subscriptions remain closed.

## Platform Admin notifications

Select the bell beside **Sign out**. The badge counts your unread items. Open the panel for the latest list, or select Refresh. The visible console also checks once a minute and on return to the tab. On a phone, close the panel with the X to return to your work.

| Staff role | What goes into the bell |
| --- | --- |
| Finance | Payments and renewals awaiting review, extra seats awaiting approval and open payment instruction requests |
| Support | Open tickets, customer replies, enquiries and verified account deletion requests |
| Super Admin | All Finance and Support items, plus optional staff access, plan, price and payment method changes, grouped email delivery problems and daily summaries |

**Needs action** includes work you have read. Verified deletion requests come first, followed by work waiting at least 24 hours. Open an item to go to its record or select the check mark to mark it read without opening it. **Mark all as read** affects your own visible categories across pages. Other staff keep their own unread counts. Continue using the existing review or response screen to act on the request. When a request leaves the queue it moves to **Resolved**. A new customer reply brings the ticket back as unread.

Super Admin can use the settings icon in the panel or **Settings → Notification preferences**. Each choice applies to the signed-in staff member. Work requiring action stays on. Daily totals cover completed UTC days from activation and show paid approvals by original currency. Empty summaries are skipped. Failed and unconfirmed deliveries are grouped by service and UTC day. Check the sender's delivery logs before considering a resend. These settings leave email delivery and plan availability unchanged.

Apply migrations 052 then 053 before deploying the staff client. The first adds existing open work. The second schedules the private digest check at five minutes past the hour. A restore that bypasses triggers must run `select mushavo_internal.seed_staff_alerts()` as the database owner after restoring the source rows. Running it again preserves existing read status. The budget-only recovery fixture rebuilds work from its restored records and excludes historical notifications and personal read receipts.

## Searching Platform Admin

Enter any part of a search term and choose **Search** or press Enter. Changing a filter also applies the current search. Use **Clear** to reset the list. Results respect the signed-in staff role and include records beyond the first 50. The search is case-insensitive and treats punctuation literally.

| Section | Searchable information | Filters |
| --- | --- | --- |
| Workspaces | Workspace name or ID, owner name or email | Workspace type and plan |
| Users | Customer name, email or user ID | Email confirmation |
| Finance | Invoice ID, reference, workspace name, reported payer, account email, amount, currency, status or plan | Invoice status or open payment requests, plus plan |
| Enquiries | Name, email, country, topic, message or ID | New, Open or Closed |
| Support | Subject, opening message or ticket ID | Open, Waiting for customer or Closed |

For open payment instructions choose **Payment requests** under **Status** in Finance. Search by customer email, country code, currency, billing cycle, plan or request ID. Invoice statuses sit on the right of each invoice row. Open the invoice to review the full record. Searching and filtering do not approve or decline payments.

Opening a record and using its Back link restores the current search and page. Search terms are kept in memory in the current tab and excluded from the address bar. Reloading the website clears the search. Apply migration 054 before serving this client. The original navigation calls remain available for older clients.
