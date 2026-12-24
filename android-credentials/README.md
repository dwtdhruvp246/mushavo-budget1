# Android password support

The signed app registers `com.mushavobudget.app.MushavoPasswords` in
`assets/capacitor.plugins.json`. The four files in `web/` are bundled under
`assets/public/`. The app requests passwords through AndroidX Credential
Manager. Android decides which enabled provider handles each request.
Manual entry works without a provider.

For the 1.3.24 Capacitor host, run `bash android-credentials/compile.sh` at
the repository root with Android SDK 36, Build Tools 36.0.0, a JDK and an
empty RUNNER_TEMP directory. The checked libraries and plugin produce
`$RUNNER_TEMP/password-classes/out/classes.dex`, packaged as classes3.dex.
The host API declarations are compile-only. For a source rebuild, use the
real Capacitor host, AndroidX credentials and credentials-play-services-auth
1.5.0, and the normal Android manifest merger instead of adding a second DEX
with duplicate dependencies.

For this host only, apply `association.patch(manifest, resources)` then
`association.add_provider(manifest)` once before signing. The resource
references the production association file. Only the website origin and
release certificate should be authorised. Keep signing outside this build.

The release suite checks the packaged bridge and associations, compares the
four assets with their source and exercises them with fictional credentials in
Chrome. The Android upgrade test opens the signed app offline with no accounts.
Separately check a spare phone with a disposable test account before relying on
cross-device suggestions. A chooser cannot be forced when a user has no saved
matches or their password provider is disabled.
