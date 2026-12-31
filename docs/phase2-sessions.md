# Website account sessions

The website enables dualAccounts and businessOnboarding together in the production configuration. The database requires migrations 120 through 123 in order and a separate, guarded call to mushavo_internal.activate_account_separation(). Deployments must preserve the current activation state. Never repeat activation to resolve an account issue. Existing mixed accounts keep their original login, workspaces and history. The Android package is unchanged.

## Historical Phase 2 development notes

This pilot is off by default. In a disposable HTTPS test build with migration 120 installed and Web Locks available, set `MUSHAVO_CONFIG.dualAccounts` to the boolean `true` before loading `runtime.js`. No production configuration, customer data or Android package was changed. An existing login remains one identity. Enabling the pilot never splits a workspace or moves ownership.

## Client contract

The pilot exposes `window.mushavoAccounts`. The profile menu and company selector are later work.

| Operation | Expected result |
| --- | --- |
| `list()` | Only an ID, account type and active flag per saved identity |
| `add({email,password})` | Validate a second identity and stay in the current account. Use this from an idle screen |
| `switchTo(id)` | Validate access again, clear the old view and load the selected account in this tab |
| `signOut()` | Remove the selected identity locally. The other remains available for explicit selection |
| `signOut({all:true})` | Remove both saved logins from this browser and request local revocation for each. A false `revoked` result means the server did not confirm every revocation |

The server supplies `user_id` and `account_type` through `account_context()`. The client checks those against the login and `app_access()`. It accepts Personal plus Business or two different Business identities. Legacy and platform staff sign-ins remain standalone. A Business login can open without a Personal workspace. A company still requires its own current permissions.

Each identity uses a separate browser storage entry. Session storage holds the selected ID for the tab. Unbound tabs with two saved identities do not choose one automatically. A switch preserves no payment draft, approval or company selection from the source account. Finish pending work first. A checkout switch keeps its opaque handoff, rechecks the destination owner and reloads billing. Server permissions remain essential because both credentials share the same web origin. No additional encryption or phone lock is provided by this pilot.

## Client audit evidence

Engineering and QA reviewed the isolated changes on 31 December 2026 against commit `2be9c6c3553a017419e69ee8bd3c9dee9a477db8`. All accounts and API replies were fictional.

| Controls and severity | Expected protection and observed result |
| --- | --- |
| 10–24, 58–59, 79–80, 119 · High | Initial fixtures exposed no paired-session support, a direct setter that could admit a third account in an empty tab and a retry after staff promotion. The final checks reject these cases, mismatched subjects, competing admissions and stale responses. |
| 36, 38–40, 51–52, 60, 83–84, 90–92, 97, 113 · High | The wrong owner could not open checkout. Switching rechecked the correct owner and sign-out cleared the other tab. Existing billing fixtures passed for drafts, repeat clicks and review status. |
| 1–5, 41–47, 55–57, 65–76, 98–105, 121–123 · Release | The default single-login path and existing workspace fixtures passed. Device, recovery, deployment and live delivery checks remain outside this client test. |

Run `node --test tests/phase2_sessions.cjs` for 19 Node VM tests. Set `CHROME_BIN` to a working Chromium executable and install Playwright to include the twentieth test. The real two-tab test uses the runtime, policy review and checkout scripts. It intercepts all requests and supplies a mock billing renderer. The run passed on Node 24.24.0, Playwright 1.62.1 and Chromium 158.0.8127.0 from `@sparticuz/chromium` 158.0.1.

The five edited scripts passed `node --check`. The following existing tests also passed when run individually with Node from the pinned repository root with these changes applied. They need the original `dist` scripts, styles, checkout HTML, headers, icons, font and policy content, plus `config/production.json` for the site origin and migration 041 for the currency fixture.

- `tests/signin.cjs`, `tests/workspace_day.cjs` and `tests/workspace_visits.cjs` (11 visit cases)
- `tests/checkout_route.cjs` and `tests/checkout_billing.cjs`
- `tests/checkout_route_browser.cjs` with a loopback fixture and the actual billing form
- `tests/checkout_billing_browser.cjs` at 320 and 1200 pixels. The headless shell timed out on the CLI DOM dump. A Playwright launcher loaded the same local fixture, waited for its result and returned the DOM to the unchanged assertions. Use a full Chrome executable supporting `--dump-dom` to rerun directly.

Before a release candidate, QA should repeat these checks against disposable Auth and database services, test a signed Android upgrade, lock and background return, and verify notification routing and recovery. Keep the pilot disabled until those gates pass. Before reverting a pilot device, sign out of both test accounts. Turning off the flag stops reading the pilot keys and does not revoke saved sign-ins.
