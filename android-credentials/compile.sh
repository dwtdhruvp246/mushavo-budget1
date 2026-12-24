#!/usr/bin/env bash
set -euo pipefail
sdk="$ANDROID_HOME"
pwd
ls "$sdk"/build-tools "$sdk"/platforms
mkdir -p "$RUNNER_TEMP"/password-classes/out
cd "$RUNNER_TEMP"/password-classes
for path in androidx/credentials/credentials/1.5.0 androidx/credentials/credentials-play-services-auth/1.5.0; do
  ver=${path##*/}; lib=${path%/*}; a=${lib##*/}
  url="https://dl.google.com/dl/android/maven2/$path/$a-$ver"
  curl -fsSL --retry 3 "$url.aar" -o "$a.aar"
  curl -fsSL --retry 3 "$url.pom" | grep -E '(artifactId|<version>)'
  sha256sum "$a.aar"
  unzip -p "$a.aar" AndroidManifest.xml |sed -n '/<manifest/,$p'
  unzip -p "$a.aar" classes.jar >"$a.jar"
  unzip -p "$a.aar" R.txt|head -10
done
javap -classpath credentials.jar androidx.credentials.CredentialManager |grep 'Async\|create('
cp credentials.jar out/
