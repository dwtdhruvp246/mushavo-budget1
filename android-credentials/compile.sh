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
  sha256sum "$name.aar"
  unzip -p "$name.aar" classes.jar >"inputs/$name.jar"
  curl -fsSL --retry 3 "$url.pom" | grep -E '(artifactId|<version>)' |sed -E 's/<[^>]+>//g'|xargs
  unzip -p "$name.aar" AndroidManifest.xml |grep -E '(android:name|<service|<activit|<provider|<meta-data)' || true
}
fetch androidx/credentials credentials 1.5.0
fetch androidx/credentials credentials-play-services-auth 1.5.0
fetch com/google/android/libraries/identity/googleid googleid 1.1.0
for item in auth:21.1.1 auth-base:18.0.10 auth-blockstore:16.4.0 identity-credentials:16.0.0-alpha02 fido:21.0.0; do
  fetch com/google/android/gms "play-services-${item%:*}" "${item#*:}"
done
for item in auth auth-base; do unzip -p "play-services-$item.aar" R.txt |head -10 || true; done
cp inputs/* out
