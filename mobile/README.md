# Mushavo Budget • Android 1.3.16

This is the Android application for existing customer and staff accounts. Sign-in uses the same service as mushavobudget.com. Changes made while signed in affect the live business and workspace records. Use a dedicated test account for trials. The sign-in page opens offline. Account access, reading current records and saving changes require internet.

## Release 1.3.16

Version code 16 aligns the Workspace, Type and Plan columns in Super Admin under Workspaces and Analytics. On narrow screens the full directory puts the account email below the three columns. The Analytics preview still excludes email.

Controls 10–24, 44–47, 58–59, 65–73, 79–80, 101–105 and 119–123 apply. At baseline `195f5801` the phone preview kept a desktop width on the first field and the full list lacked column headings. Check both views with fictional workspaces at 320–768 px and verify navigation, search and access restrictions. Verify the signed upgrade over 1.3.15 before changing the public download. Preserve the saved update notice.

## Release 1.3.15

Version code 15 replaces the top-of-page review in 1.3.14 with a centered dialog in the customer workspace. If the current pair lacks a receipt, review both linked documents, check the agreement and choose Accept and continue, or sign out. Prior receipts, notification choices, pricing and signup are unchanged. No database change is needed.

Controls 5, 10–24, 31, 41–47, 51, 61–76, 79–80, 94, 98–105, 107–108, 112–113 and 119–123 apply. At baseline `d95b8a71` the review took up space above Settings and Later skipped it. Run the isolated screen checks for acceptance, sign-out, Back, narrow screens and repeat entry, then verify the signed upgrade over 1.3.14. Keep the prior APK and the separately managed update notice.

## Release 1.3.14

Version code 14 upgrades the signed 1.3.13 app. Publish migration 078 and the website disclosure before promoting the signed APK. Keep the existing Android update notice.

- The Create account button explains acceptance of the linked Terms of use and acknowledgment of the Privacy policy. Record only this action for a new verified customer. A later sign-in checks the current pair in the background. Earlier accounts without a receipt can choose Later or confirm after reviewing the two documents.
- Use Subscription to compare prices and features and choose an eligible plan. Business is annual only. Owners can request instructions, submit their payment details and proof for review and access invoice history. Existing manual payments and approval rules apply. Business workspace owners use Subscription & Billing for renewal and additional seats.
- The phone restricts a proof preview and receipt printout to the current owner and matching invoice. Never replay a purchase when refreshing. The tests use isolated checkouts with fictional proofs. Exercise retry after an interrupted reply, suspended and non-owner access, switching workspaces, an expired term, update prompts and offline restart.
- Controls 5–28, 31, 36, 41–52, 61–76, 83–84, 90–92, 94, 98–105, 107–113 and 119–123 apply. Release baseline `d4827e41`. Run the Android suite and verify the signed installation over 1.3.13 before advertising this release.

## Release 1.3.13

Android version code 13 uses the permanent application ID. Verify the signed upgrade over 1.3.12 before replacing the latest download. The current release notice remains independent.

- This installation remembers the signed-in account’s approved notification switches separately from the active delivery token. Signing out stops delivery, clears posted alerts and rotates the identifier. Signing back into the same account restores the choices after access and Android permission checks. Turning alerts off explicitly clears that account’s saved opt-in. Users who signed out before upgrading may need to enable alerts once.
- Under Settings → Privacy & Security, Allow screenshots is off by default. The choice applies only to this account’s unlocked customer workspace on this phone. Screen sharing can also expose financial details. Sign-in, account-link, staff and lock screens stay protected.
- The private test dialog listens for the matching local display confirmation. Provider acceptance alone does not establish delivery. Server migration 077 checks for due work between the normal minute runs and works independently of the APK.

Audit controls 10–24, 44–49, 58–59, 61–73, 78–82, 85–89, 96 and 101–116 apply. The release baseline is `04fd3420`. Local controller and biometric regressions passed with isolated accounts. Run the full Chrome suite and Android 15 workflow at this candidate commit. Recheck offline sign-out, identity isolation, explicit refusal, revoked permissions, cold and warm unlock, foreground transitions, the protected staff view and the signed upgrade before promoting the download.

## Release 1.3.12

Android version code 12 upgrades the signed 1.3.11 app. Account creation, password reset requests and confirmation resends run directly inside the app. New confirmation and reset emails can use verified Android links on mushavobudget.com. Browser fallback pages work without an installed app. Older callbacks and workspace invitations retain their existing destinations.

Verify the two exact App Links paths, the production release certificate and the hosted declaration. Check real in-place installation over 1.3.11, cold and warm link delivery with fictional markers, explicit confirmation, private password entry, expiry and retries. Update both version labels together with the signed download.

## Release 1.3.11

Version code 11 upgrades the signed 1.3.10 package. Use the existing signing certificate and verify installation over 1.3.10. Publish the website and service changes first, then promote the signed download and website version together. Preserve the configured notice.

- App lock is optional. Android handles strong fingerprint or face recognition on supported phones. Anyone enrolled on the phone can unlock it. Cancelling keeps the screen covered. Sign out and use password clears the remembered account. Staff verification and server permissions still apply.
- Choose Device default, Light or Dark in Appearance. This preference is stored on the device.
- Use Savings goals in Personal or Family for manual progress. Entries leave the Cashbook and bills unchanged.
- Reports compare spending by payment date. Paid Personal and Family workspaces can share filtered transaction CSVs. Existing monthly exports and Business settlement reports remain available.
- Super Admin can open Subscription history under Workspaces to review who applied grants or approved purchases. Unknown historical details remain unavailable.

## Release 1.3.10

Version code 10 updates the signed 1.3.9 app in place. Publish the tested website and service changes first. Verify installation over 1.3.9, keeping the existing Android notice intact.

- Create a free account, compare plans and continue with the selected workspace on the website. Return to Plan status to refresh.
- On the Family dashboard, select Family only or Family + my bills.
- Open Notification inbox to review your payment decisions and announcements. Enable Subscription changes separately for grants. Push notifications shows the current connection and lets you send a private test to the signed-in phone. Only a local match confirms receipt.
- Super Admin can choose an existing workspace or explicitly create one. Review the current and proposed access, record a private reason, then confirm. Older builds must use the updated website for grants.

## Release 1.3.9

Version code 9 keeps the existing package and signing certificate. Use the same key as 1.3.8 for an in-place upgrade. Deploy web and database changes before publishing the new APK. Opening the app must still respect the saved optional or required update notice. A new download does not change that notice.

Check local paid dates around midnight, the active month after resume, confirmation of estimated payments, Cashbook starting balances, monthly dashboard totals under each status filter, first Personal upgrades in staff Finance and cancellation of a draft dismissal. Run the Android suite after bundling the reviewed web files. Repeat the signed upgrade test from 1.3.8 before making the download available.

## Scope

The app adds Android navigation, an app icon, a phone sign-in screen, the shared Inter typeface and mobile layouts, Android print and CSV sharing for reports and browser handoff for short-lived receipt links including Business records. It bundles the customer and staff interfaces and uses the existing Supabase public client configuration. Private storage and server access checks stay in force. No customer data or signing keys are packaged.

- Read the public notices using the links at signup. Customers manage subscriptions, renewals and Free schedule selection in the app.
- Complete new account emails in the app or on the website. Workspace invitation verification still uses the browser.
- Choose phone alerts separately from email reminders and the in-app bell. Offline payment submissions and app store distribution remain out of scope.
- Web code changes require a fresh build. The app refreshes records on entry, after edits, on return to the foreground and when connectivity returns. The website may need a refresh to show mobile edits.

## Remembered sign-in and workspace refresh

Sign in once after installation. The Android app stores the user ID and rotating refresh credential in an encrypted, app-private file with an Android Keystore key. Passwords, roles and workspace records are excluded. On a cold launch the app obtains fresh credentials, verifies the account and follows the current staff verification rules. An offline phone can wait for connectivity without losing the saved sign-in. Sign out before lending the phone to anyone. Signing out clears the saved credential, including while offline. An expired or revoked session requires a new sign-in.

With a customer workspace visible and online, the app checks for plan changes every 15 seconds. It checks the visible section every minute and after a quick return or reconnect. The new data appears when it is safe to redraw. Finish any pending edits or close the dialog first. A server change never triggers a payment submission.

In 1.3.5, closing the app discarded the session, and an open workspace could retain its old plan after a grant. For controls 10–24, 36, 51–52, 58–59, 79–80, 83–84, 90–92, 101–105 and 119, repeat the isolated Android tests on each sign-in or refresh change. The workflow records the tested commit, phone scenarios and installed app checks. The offline emulator also runs a separate fixture with the same native plugin and fictional tokens across forced process stops. The fixture is never distributed.

## Push notifications

Version 1.3.8 (code 8) updates the permanent 1.3.7 installation. On a supported Android phone with Google Play services, sign in and select **Push notifications** in the menu. Review the categories, save your choices and grant Android permission when requested. Promotions and announcements are opt-in. Settings apply to the signed-in account on that phone. Existing email reminders and staff bell preferences still apply independently. An in-app update requirement remains effective even with push disabled.

The native plugin requests an FCM registration only after consent. Each device binding has a random identifier. Disabling notifications or signing out clears posted alerts and invalidates the identifier even without internet. Android may delay delivery while offline or power-restricted. Opening an alert uses a one-time local ticket and the existing authenticated screens. Server acceptance does not establish receipt or opening. Never put personal, transaction or customer details in an announcement.

Migrations 063–065 configure private device registrations, client preferences, automatic events, Super Admin announcements and dispatch. Enabling delivery also requires the confidential server configuration and sender deployment. Keep the server credentials in the private backend. Only the public Android app ID, project ID, sender ID and mobile client API key belong in `firebase-client.json`. The build converts these four values to Android resources. Never put a server key in that file. The receiving service expects HTTP v1 data-only messages for the registered device with the event ID, kind, route, reference and public-safe text. A Firebase console display message would bypass local account checks. Use the authenticated sender.

## Android update notices

Version 1.3.7 includes the latest website Finance reports, closed support conversations, Cashbook payment links, trial access and reversals in Entry details. It is the first release in the permanent `com.mushavobudget.app` application. Earlier pilots were signed for testing and installed under a different identity. Sign in once in the new app and remove the old pilot after confirming your workspace is available.

With migration 062, a Super Admin can open Settings → Android updates → Manage notice. The notice is off by default. To announce a newer APK, choose the version, open and verify the exact download and enter a public message. Keep Allow “Remind me later” on to offer a choice. Turn it off to require installation and confirm the warning. The old pilots use their original layout. Never include customer information in a notice.

The app checks anonymously when opened, resumed, reconnected and every 15 minutes in the foreground. Only older versions are prompted. Optional postponement lasts for the current app session. A verified required notice has only an Update now button and persists during a network outage until the user updates or the next successful check confirms the restriction was changed or withdrawn. Drafts and staff verification can finish first. A first launch without connectivity cannot receive new instructions. This is an interface restriction. It cannot silently install packages or enforce an API version across other clients.

## Staff access

Use the same email address, password and authenticator as on the website. The server decides which screens and actions are available. A customer cannot choose a staff role. A dual-role account opens the staff console first and can switch to its customer workspace if the server permits it.

| Website role | Sections |
| --- | --- |
| Super Admin | Dashboard, Analytics, Workspaces, Users, Plans, Finance, Enquiries, Support, Payment Methods, Settings |
| Finance | Dashboard, Finance |
| Support | Dashboard, Enquiries, Support |

Staff screens reuse the website role checks, authenticator setup and verification, server requests and action handlers. Finance and Super Admin can open a signed proof only from the matching invoice. Closing or changing an invoice during a request cancels the handoff. Staff screens revalidate on return unless an authenticator challenge, dialog or unsaved change needs to be preserved.

Access checks follow the live website. The Android update settings are independent of plan grants and workspace records.

## Android icon

Version 1.3.9 retains the original [maskable Budget artwork](https://github.com/dwtdhruvp246/mushavobudget/blob/45bb42603875279859508bffa4885e14ae024332/assets/pwa-icon-maskable-512.png). The Android launcher and startup screen share the artwork and mint backdrop. The web manifest, in-app wordmark and website are unchanged.

The earlier pilot used the full image as an adaptive foreground, which could crop the lettering. For release controls 41–47, 65–73 and 101–105, the release owner checks the original artwork, insets, generated resources, signed APK and Android 15 launch in the pilot run for each icon change. The previous pilot is `70b6936`.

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

The public build uses a one-time emulator certificate for installation checks and exports only an aligned unsigned file. Sign that file offline using the owner’s existing PKCS12 signing key. Never send its contents or the password to a repository, build runner or log. The release certificate SHA-256 is `4ea63542203231165e3b7c4f3c5f85b47ffa9ef4ea33bb00232a8f1b20cb76fd`. Preserve the package name and increase the Android version code above 8 for the next build. Verify the release certificate, package contents, installation and final download checksum before advertising any version.

## Release evidence

The workflow links each candidate commit to its test results and APK. The signed build check compares the packaged assets against the tested bundle and verifies the native plugins, signature, app ID, release flags and alignment. The emulator check installs the same APK and inspects the offline sign-in screen on Android 15.

| Audit controls | Pilot checks | Release owner |
| --- | --- | --- |
| 10–24, 58–59, 79–80, 119 | Fictional customer and staff sign-ins, MFA verification and token rotation, staff role changes, two workspaces, local logout, blocked re-entry | Account access |
| 36, 38–40, 51–52, 83–84, 90–92 | One USD 35.25 installment against USD 120.00, USD 84.75 outstanding, payment history, plan status and report amounts | Payments |
| 29–32, 42–43, 75, 99–100 | Receipt ownership, short-lived signed URLs, changed-account guards and private report cache. Native printing, sharing and HTTP use test doubles | Mobile |
| 48–49, 78, 81–82, 85–89, 96, 106–116 | Offline Android bridge consent and isolated instrumentation tests for display, private lock-screen text, duplication, stale account rejection, sign-out and one-use taps. Check delivery separately with an opted-in test device and an approved test message. | Mobile and release |
| 44–47, 61–63, 65–73, 101–105 | Phone viewports, isolated checkout, public configuration only, source and APK checks, offline launch | Release |

Migration 062 activates the configuration API with no published notice. Publish only the privately signed APK under its immutable versioned name. Recheck upgrades from the prior permanently signed version on future releases, including staff access, drafts, plan refresh, sign-out, printing and shared reports. Verify that withdrawal unblocks an older connected device. The Android build never deploys server changes itself.
