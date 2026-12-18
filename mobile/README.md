# Mushavo Budget • Android pilot 1.3.6

This is a signed test application for existing customer and staff accounts. Sign-in uses the same service as mushavobudget.com. Changes made while signed in affect the live business and workspace records. Use a dedicated test account for trials. The sign-in page opens offline. Account access, reading current records and saving changes require internet.

## Scope

The pilot adds Android navigation, an app icon, a phone sign-in screen, the shared Inter typeface and mobile layouts, Android print and CSV sharing for reports and browser handoff for short-lived receipt links including Business records. It bundles the customer and staff interfaces and uses the existing Supabase public client configuration. Private storage and server access checks stay in force. No customer data or signing keys are packaged.

- Use the website for account creation, customer renewals and subscription purchases. The phone shows plan status and keeps the free-plan schedule selection.
- Complete password recovery, email confirmation and invitation verification in the browser. Then return to the app to sign in.
- Use the existing email reminder controls. There is no new push service, biometric authentication, offline payment queue or app store rollout.
- Web code changes require a fresh build. The app refreshes records on entry, after edits, on return to the foreground and when connectivity returns. The website may need a refresh to show mobile edits.

## Remembered sign-in and workspace refresh

Sign in once after installation. The Android app stores the user ID and rotating refresh credential in an encrypted, app-private file with an Android Keystore key. Passwords, roles and workspace records are excluded. On a cold launch the app obtains fresh credentials, verifies the account and follows the current staff verification rules. An offline phone can wait for connectivity without losing the saved sign-in. Sign out before lending the phone to anyone. Signing out clears the saved credential, including while offline. An expired or revoked session requires a new sign-in.

With a customer workspace visible and online, the app checks for plan changes every 15 seconds. It checks the visible section every minute and after a quick return or reconnect. The new data appears when it is safe to redraw. Finish any pending edits or close the dialog first. A server change never triggers a payment submission.

In 1.3.5, closing the app discarded the session, and an open workspace could retain its old plan after a grant. For controls 10–24, 36, 51–52, 58–59, 79–80, 83–84, 90–92, 101–105 and 119, repeat the isolated Android tests on each sign-in or refresh change. The workflow records the tested commit, phone scenarios and installed app checks. The offline emulator also runs a separate fixture with the same native plugin and fictional tokens across forced process stops. The fixture is never distributed.

## Android update notices

This pilot bundles the website at `5e41e2c`, including compact dashboards, staff notifications and search, and Personal payment edits. Use **Preview update notices** below sign-in to see optional and required examples. Both work offline. Preview actions have no effect on reminders, downloads or accounts.

Live notices need the separately prepared migration 056 and staff console. The initial setting is off. A verified Super Admin can go to Settings → Android updates → Manage notice, select a mode and an exact three-part version, open and verify the official APK destination, add a public message and confirm. Turn off the notice there to withdraw it. Never include private account details in the message.

The app checks anonymously at startup, on return, when the connection returns and every 15 minutes while visible. Only newer versions appear. Optional notices can wait 24 hours. A required notice blocks the interface after a successful check, allowing time to finish drafts and verification. A fresh offline launch or a 30-minute outage cannot permanently lock users out. This is an in-app reminder, with no background push, silent installation or server-side minimum version enforcement. Only builds from 1.3.5 onward include the notice client.

Use disposable signing for testing only. Do not require an upgrade to a disposable build. Before a general rollout, verify the new APK, durable signing identity, app ID, increasing Android version code, hosted download and actual in-place update on a test device.

## Staff access

Use the same email address, password and authenticator as on the website. The server decides which screens and actions are available. A customer cannot choose a staff role. A dual-role account opens the staff console first and can switch to its customer workspace if the server permits it.

| Website role | Sections |
| --- | --- |
| Super Admin | Dashboard, Analytics, Workspaces, Users, Plans, Finance, Enquiries, Support, Payment Methods, Settings |
| Finance | Dashboard, Finance |
| Support | Dashboard, Enquiries, Support |

Staff screens reuse the website role checks, authenticator setup and verification, server requests and action handlers. Finance and Super Admin can open a signed proof only from the matching invoice. Closing or changing an invoice during a request cancels the handoff. Staff screens revalidate on return unless an authenticator challenge, dialog or unsaved change needs to be preserved.

The previous pilot used a one-time signing key. Save open work and uninstall earlier Android pilots before installing this build. No changes to server data are required.

## Android icon

Pilot 1.3.6 uses the original [maskable Budget artwork](https://github.com/dwtdhruvp246/mushavobudget/blob/45bb42603875279859508bffa4885e14ae024332/assets/pwa-icon-maskable-512.png). The Android launcher and startup screen share the artwork and mint backdrop. The web manifest, in-app wordmark and website are unchanged.

The earlier pilot used the full image as an adaptive foreground, which could crop the lettering. For release controls 41–47, 65–73 and 101–105, the release owner checks the original artwork, insets, generated resources, signed APK and Android 15 launch in the pilot run for each icon change. The previous release is `a4b05c7`.

## Build and checks

The workflow in `.github/workflows/android-pilot.yml` runs on the separate `mobile/android-pilot-131` branch with read-only repository access. It uses a clean Linux runner, Node 24, Java 21 and the Android SDK. It has no deployment or store step.

From a fresh checkout with these tools, Python 3 and Chrome installed, run

```sh
sh routes.sh
cd mobile
npm ci --ignore-scripts
npm run bundle
CHROME_BIN="$(command -v google-chrome)" npm test
npm run android
```

The files under `mobile/www` and `mobile/android` are generated. Use a fresh checkout for another Android build. Review the explicit mobile integration checks when a web feature changes. A changed billing, account or report integration can stop the build so it can be reviewed before packaging.

The generated package name is `com.mushavobudget.pilot`. Every run generates a disposable test signing identity and deletes its key. Verify the APK with the matching SHA256SUMS. Replacing a previous pilot signed with a different key requires uninstalling that pilot first, which removes local app state. Keep a separate production application ID and owner-controlled release signing process for store builds.

## Release evidence

The workflow links each candidate commit to its test results and APK. The signed build check compares the packaged assets against the tested bundle and verifies the native plugins, signature, app ID, release flags and alignment. The emulator check installs the same APK and inspects the offline sign-in screen on Android 15.

| Audit controls | Pilot checks | Release owner |
| --- | --- | --- |
| 10–24, 58–59, 79–80, 119 | Fictional customer and staff sign-ins, MFA verification and token rotation, staff role changes, two workspaces, local logout, blocked re-entry | Account access |
| 36, 38–40, 51–52, 83–84, 90–92 | One USD 35.25 installment against USD 120.00, USD 84.75 outstanding, payment history, plan status and report amounts | Payments |
| 29–32, 42–43, 75, 99–100 | Receipt ownership, short-lived signed URLs, changed-account guards and private report cache. Native printing, sharing and HTTP use test doubles | Mobile |
| 44–47, 61–63, 65–73, 101–105 | Phone viewports, no checkout, public configuration only, source and APK checks, offline launch | Release |

Migration 056 and the web controls are staged for isolated tests only. The Android build does not deploy them. Before wider distribution verify real-device keyboard and navigation, receipt selection and opening, report printing and sharing, recovery links and cross-device refresh with an authorized test account. Repeat the checks on every candidate. Stop distribution if access, balances, proof handling or duplicate submissions fail. Removing the pilot leaves the website and server records intact.
