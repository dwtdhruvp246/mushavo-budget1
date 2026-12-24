# Mushavo Budget record retention and disposal

Review draft · 24 December 2026 · Candidate 1.3.26

This schedule covers Personal, Family and Business on Android and the website. It takes effect when the operator approves and publishes the corresponding policy. Apply it to existing and new records. Permission to view an item during service does not confer permission to inspect it after closure.

## What to retain and when to act

| Record | Retention rule | Responsible role |
| --- | --- | --- |
| Active account and workspace records | Keep only what is needed for the service. Review a correction or erasure request when received. Keep active shared payment history available only to authorised members. | Privacy lead |
| Former Family roster entry | Clear email, phone and colour on departure or removal. Screen contact-like display labels. The upgrade applies this rule to earlier former-member entries. Keep only the historical roster identity and role information needed by the Family. Invitations, payment evidence and earlier exports are separate records. | Application engineering |
| Account or workspace closure | The 15-day cancellation window starts on successful code confirmation. It is separate from record retention. Use the completion event, not the request, as the start of the review schedule. Restrict closed records immediately. Within 30 days review residual information and remove or anonymise what has no continuing purpose. | Privacy lead and operations |
| Sign-in and completion mail | Completed account deletion removes the active profile, sign-in and unlinked proof uploads. The completion email uses a temporary delivery address with a 24-hour delivery window. Verify clearance and investigate failed cleanup. | Operations |
| Support tickets and enquiries | Review closed cases for disposal 12 calendar months after closure. Verify the actual close date in the case record. If unavailable, resolve the date manually. Do not rely on the time of the last message. | Support lead |
| Restricted financial records, linked proof, corrections, Business audit history, closure events and policy receipts | Review for disposal 24 calendar months after account or workspace closure. Preserve evidence needed for an active shared workspace, a documented claim, a statutory obligation or an unresolved investigation. Minimise identity fields wherever possible. | Privacy and Finance leads |
| Mushavo’s own tax and accounting records | Finance must confirm applicability. For qualifying Zimbabwe income tax records, normally keep six years from the last entry. Where VAT obligations apply, check the relevant tax period too. Use the latest applicable minimum and retain only necessary evidence. Customer budgets do not automatically fall under Mushavo’s tax duties. | Finance lead |
| Routine operations | Unposted import drafts have a seven-day limit. Reminder and subscription email delivery history normally clears after 30 days. Completed routine Android delivery logs normally clear after 35 days. Announcements and stale device registrations normally clear after 90 days from scheduling or the last registration update respectively. These rules do not set the lifetime of invoices, underlying tasks or audit history. | Operations |
| Recovery copies | Keep recovery copies access-restricted. Record each backup’s location, encryption, owner and actual expiry in the private backup register. For operator-managed rolling backups use a 30-day rotation target, subject to verified capabilities and documented holds. Confirm provider rotation separately. A restored database must be reconciled against completed closures and contact removals before access resumes. | Operations |

Review dates are the latest checkpoints for assessing the stated purpose. They do not require keeping personal information that is no longer needed. They do not authorise erasing evidence that must be preserved.

## Operating procedure

1. Each week, an authorised database operator runs [the read-only review](../scripts/retention-review.sql) in a fresh, restricted database session. Resolve closures missing a date or direct workspace link. Check the private register for previously reviewed references. Review initial closures within 30 days. Escalate missing dates promptly. The report does not process deletion, schedule mail or grant access.
2. For each item, record a restricted reference, record class, verified date, purpose, decision, reviewer, decision date and next review or disposal date. Exclude message text, raw identifiers from public reports, payment details, passwords and attachment contents. Never put the register in source control.
3. Verify links to active records, shared history, claims, investigations, tax evidence and legal duties. Restrict every exception to the relevant records. Record the reason and responsible person. Reassess at least every 90 days and when the reason ends.
4. When a purpose expires, arrange approved deletion or irreversible anonymisation, including eligible linked files. A second reviewer checks the scope, any evidence to preserve and the recovery plan before an irreversible operation. Confirm that access and exports reflect the result. Record the outcome without copying deleted content. The review report alone must never trigger a purge.
5. Review incidents and restore procedures after any backup, storage, payment, identity or legal change. Reconcile provider delivery windows and investigate retained addresses and tokens outside their stated windows.

## References for legal review

- Zimbabwe [Cyber and Data Protection Act](https://www.potraz.gov.zw/wp-content/uploads/2025/02/Cyber-and-Data-Protection-Act-Chapter-1207.pdf), sections 13–16.
- Zimbabwe Revenue Authority [record keeping](https://www.zimra.co.zw/domestic-taxes/corporate/record-keeping-explained) and [VAT obligations](https://www.zimra.co.zw/domestic-taxes/vat/vat-registration).

The 30-day initial review, 12-month Support review, 24-month history review, 90-day exception review and recovery target are proposed operating choices. They are separate from legal minimums. Confirm the operator’s obligations and capacity before approval.
