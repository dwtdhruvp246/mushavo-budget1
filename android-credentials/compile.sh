#!/usr/bin/env bash
# Build the native Password Manager integration on an isolated SDK runner.
# No signing material, device accounts, tokens or password data are needed.
set -euo pipefail
src="$PWD/android-credentials"
sdk="$ANDROID_HOME"
mkdir -p "$RUNNER_TEMP/password-classes"/{out,inputs,classes,api}
cd "$RUNNER_TEMP"/password-classes
fetch() {
  local group="$1" name="$2" version="$3"
  local url="https://dl.google.com/dl/android/maven2/$group/$name/$version/$name-$version"
  curl -fsSL --retry 3 "$url.aar" -o "$name.aar"
  grep -F "  $name.aar" "$src/dependencies.sha256" | sha256sum -c -
  unzip -p "$name.aar" classes.jar >"inputs/$name.jar"
  unzip -p "$name.aar" AndroidManifest.xml |grep -E '(android:name|<service|<activit|<provider|<meta-data)' || true
}
fetch androidx/credentials credentials 1.5.0
fetch androidx/credentials credentials-play-services-auth 1.5.0
fetch com/google/android/libraries/identity/googleid googleid 1.1.0
for item in auth:21.1.1 auth-base:18.0.10 auth-blockstore:16.4.0 identity-credentials:16.0.0-alpha02 fido:21.0.0; do
  fetch com/google/android/gms "play-services-${item%:*}" "${item#*:}"
done
# Compile against the signatures in the installed Capacitor 8 host. These
# declarations are not included in the DEX. The host provides all of them.
mkdir -p stubs/{com/getcapacitor/annotation,androidx/appcompat/app}
cat > stubs/androidx/appcompat/app/AppCompatActivity.java <<'JAVA'
package androidx.appcompat.app;
public abstract class AppCompatActivity extends android.app.Activity {}
JAVA
cat > stubs/com/getcapacitor/Plugin.java <<'JAVA'
package com.getcapacitor;
public class Plugin {
 public native androidx.appcompat.app.AppCompatActivity getActivity();
 public native Bridge getBridge();
 protected native void handleOnDestroy();
}
JAVA
echo 'package com.getcapacitor; public class Bridge {public native android.webkit.WebView getWebView();}' > stubs/com/getcapacitor/Bridge.java
echo 'package com.getcapacitor; public class PluginCall { public native void resolve(JSObject o); public native String getString(String key); }' > stubs/com/getcapacitor/PluginCall.java
echo 'package com.getcapacitor; public class JSObject { public native JSObject put(String key, String value); }' > stubs/com/getcapacitor/JSObject.java
echo 'package com.getcapacitor; @java.lang.annotation.Retention(java.lang.annotation.RetentionPolicy.RUNTIME) public @interface PluginMethod {}' > stubs/com/getcapacitor/PluginMethod.java
echo 'package com.getcapacitor.annotation; @java.lang.annotation.Retention(java.lang.annotation.RetentionPolicy.RUNTIME) public @interface CapacitorPlugin { String name(); }' > stubs/com/getcapacitor/annotation/CapacitorPlugin.java
# The bundle already contains the AndroidX core, activity, fragment, biometric,
# Kotlin, coroutines, Play Services base, basement and tasks runtime libraries.
# Framework icons keep provider metadata valid without renumbering host resources.
cat > R.java <<'JAVA'
package androidx.credentials;
public final class R {
 public static final class drawable {
  public static final int ic_password=android.R.drawable.ic_lock_lock;
  public static final int ic_passkey=android.R.drawable.ic_lock_lock;
  public static final int ic_other_sign_in=android.R.drawable.ic_lock_lock;
 }
 public static final class id {
  public static final int androidx_credential_pendingCredentialRequest=0x7fef0001;
 }
 public static final class string {
  public static final int android_credentials_TYPE_PASSWORD_CREDENTIAL=android.R.string.untitled;
  public static final int androidx_credentials_TYPE_PUBLIC_KEY_CREDENTIAL=android.R.string.untitled;
 }
}
JAVA
platform="$sdk/platforms/android-36/android.jar"
javac --release 8 -classpath "$platform" -d api $(find stubs -name '*.java' | sort)
javac --release 8 -Xlint:none -classpath "api:$platform:inputs/*" -d classes R.java "$src/MushavoPasswords.java"
jar cf plugin.jar -C classes .
"$sdk/build-tools/36.0.0/d8" --min-api 24 --release --lib "$platform" --classpath api --output out plugin.jar inputs/*.jar
test -s out/classes.dex
sha256sum out/classes.dex
