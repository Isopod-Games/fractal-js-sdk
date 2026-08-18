#!/bin/bash
# Asserts every version-carrying file in the JavaScript SDK agrees.
#
#   VERSION            the source of truth
#   package.json       "version"
#   src/version.js     SDK_VERSION
#   CHANGELOG.md       newest "## X.Y.Z" heading, with real notes
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

fail() { echo "check_version_sync: $1" >&2; exit 1; }

[ -f VERSION ] || fail "VERSION file missing"
VERSION="$(tr -d '[:space:]' < VERSION)"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "VERSION '$VERSION' is not valid semver"

PKG="$(sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([0-9][0-9.]*\)".*/\1/p' package.json | head -1)"
[ -n "$PKG" ] || fail "package.json has no version field"
[ "$PKG" = "$VERSION" ] || fail "package.json ($PKG) != VERSION ($VERSION)"

SRC="$(sed -n "s/^export const SDK_VERSION = '\([0-9][0-9.]*\)'.*/\1/p" src/version.js | head -1)"
[ -n "$SRC" ] || fail "src/version.js has no SDK_VERSION"
[ "$SRC" = "$VERSION" ] || fail "src/version.js ($SRC) != VERSION ($VERSION)"

CHANGELOG="$(sed -n 's/^## \([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\).*/\1/p' CHANGELOG.md | head -1)"
[ -n "$CHANGELOG" ] || fail "CHANGELOG.md has no '## X.Y.Z' heading"
[ "$CHANGELOG" = "$VERSION" ] || fail "CHANGELOG.md newest heading ($CHANGELOG) != VERSION ($VERSION)"

BODY="$(awk '/^## /{n++} n==1 && !/^## /' CHANGELOG.md | sed '/^[[:space:]]*$/d')"
[ "$BODY" != "_Release notes pending._" ] \
  || fail "CHANGELOG.md newest entry ($VERSION) still has the pending stub — write real notes"

echo "check_version_sync: OK (VERSION=$VERSION)"
