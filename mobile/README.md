# Mushavo Budget • Android pilot 1.3.1

This is a signed test application for existing customer accounts. Sign-in uses the same service as mushavobudget.com. Changes made while signed in affect the real workspace and its members. Use a dedicated test account for trials. The sign-in page opens offline. Account access, reading current records and saving changes require internet.

## Scope

The pilot adds Android navigation, an app icon, a phone sign-in screen, device sharing for CSV reports and browser handoff for short-lived receipt links. It bundles the current customer interface and uses the existing Supabase public client configuration. Private storage and server access checks stay in force. No customer data or signing keys are packaged.

- Use the website for account creation, staff access, renewal, subscription payments and new purchases. The phone shows plan status and keeps the free-plan schedule selection.
- Complete password recovery, email confirmation and invitation verification in the browser. Then return to the app to sign in.
- Use the existing email reminder controls. There is no new push service, biometric authentication, offline payment queue or app store rollout.
- Web code changes require a fresh build. The app refreshes records on entry, after edits, and on return after 30 seconds when online and no form is being edited. The website may need a refresh to show mobile edits.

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
| 10–24, 58–59, 79–80, 119 | Fictional customer login, staff and MFA exclusion, two workspaces, local logout, blocked re-entry | Account access |
| 36, 38–40, 51–52, 83–84, 90–92 | One USD 35.25 installment against USD 120.00, USD 84.75 outstanding, payment history, plan status and report amounts | Payments |
| 29–32, 42–43, 75, 99–100 | Receipt ownership, short-lived signed URLs, changed-account guards and private report cache. Native sharing and HTTP use test doubles | Mobile |
| 44–47, 61–63, 65–73, 101–105 | Phone viewports, no checkout, public configuration only, source and APK checks, offline launch | Release |

No database, authorization policy, production web or messaging changes ship in this branch. Before wider distribution verify real-device keyboard and navigation, receipt selection and opening, report sharing, recovery links and cross-device refresh with an authorized test account. Repeat the checks on every candidate. Stop distribution if access, balances, proof handling or duplicate submissions fail. Removing the pilot leaves the website and server records intact.
