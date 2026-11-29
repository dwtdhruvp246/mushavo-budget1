#!/bin/sh
set -eu
for route in about pricing contact sign-in create-account forgot-password resend account-link workspace v1 admin; do
  mkdir -p "dist/$route"
  cp dist/index.html "dist/$route/index.html"
done
cp dist/index.html dist/app.html
cp dist/index.html dist/signup.html
