# Connected budgeting features

Personal and Family workspaces support changes to individual installments, verified bill reminders and set-aside targets. Cashbook statement imports and payday forecasts belong to the Personal owner. Business continues to use its ledger and approvals.

## Release

Apply migrations 030 through 037 in numerical order before serving the updated workspace assets. Migration 030 assigns historical Personal and Family payments to installments using the original bill ID and due date. The transaction preserves payment IDs, amounts, dates and receipt paths. A revised schedule requires a current client to submit a new payment. Keep an occurrence-aware reader available in a rollback.

Build the site with `sh routes.sh`. The isolated backend suite in `bash tests/isolated-backend.sh` verifies migrations, authorization, real financial commands and concurrent requests using fictional accounts. The release workflow also tests the five entry points in Chrome. Use the ordinary authenticated API for new financial writes. Customer clients have read policies and narrowly granted command functions.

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
