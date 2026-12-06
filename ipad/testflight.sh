#!/usr/bin/env bash
#
# Build pretty-markdown for the App Store and upload it to TestFlight.
#
#   APPLE_TEAM=<paid team id> ASC_KEY_ID=<key id> ASC_ISSUER_ID=<issuer id> ./ipad/testflight.sh
#
# Signs with your own (individual) Apple Developer Program team only, through an App Store
# Connect API key made in that team. The Apple ID signed in to Xcode is never used, so no
# other team it belongs to (a company team, TestFlight invitations) is involved.
#
# One-time setup (ipad/README.md, "TestFlight"):
#   - the API key's .p8 file in ~/.appstoreconnect/private_keys/AuthKey_<ASC_KEY_ID>.p8
#     (never in the repository);
#   - the app created in App Store Connect with the bundle ID com.prettymarkdown.app.
#
# Each run uploads a build numbered with the commit count, which only grows. Builds show
# in App Store Connect → TestFlight after Apple processes them (a few minutes).

set -euo pipefail

# Teams this script must never sign with: a company team that isn't this app's. (The
# personal team, 586YD7QY63, became the paid team on enrolment: same ID.)
REFUSED_TEAMS=("ZXZ74P52HT")

TEAM="${APPLE_TEAM:?Set APPLE_TEAM to your Apple Developer Program team ID (developer.apple.com/account → Membership details)}"
KEY_ID="${ASC_KEY_ID:?Set ASC_KEY_ID to the App Store Connect API key ID}"
ISSUER_ID="${ASC_ISSUER_ID:?Set ASC_ISSUER_ID to the App Store Connect API issuer ID}"
KEY_PATH="$HOME/.appstoreconnect/private_keys/AuthKey_${KEY_ID}.p8"

for refused in "${REFUSED_TEAMS[@]}"; do
  if [ "$TEAM" = "$refused" ]; then
    echo "Team $TEAM can't be used for App Store builds of this app." >&2
    exit 1
  fi
done
if ! [[ "$TEAM" =~ ^[A-Z0-9]{10}$ ]]; then
  echo "APPLE_TEAM should be a 10-character team ID, e.g. AB12CD34EF." >&2
  exit 1
fi
if [ ! -f "$KEY_PATH" ]; then
  echo "No API key at $KEY_PATH. Download it from App Store Connect and move it there." >&2
  exit 1
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PBXPROJ="$ROOT/src-tauri/gen/apple/pretty-markdown.xcodeproj/project.pbxproj"
INFO_PLIST="$ROOT/src-tauri/gen/apple/pretty-markdown_iOS/Info.plist"
IPA="$ROOT/src-tauri/gen/apple/build/arm64/pretty-markdown.ipa"
cd "$ROOT"

step() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }

# Tauri writes the team ID into the Xcode project and the build number into Info.plist
# during the build; keep both out of git (only if they had no other local changes).
restore=()
for file in "$PBXPROJ" "$INFO_PLIST"; do
  git diff --quiet -- "$file" && restore+=("$file")
done
WORK="$(mktemp -d)"
cleanup() {
  rm -rf "$WORK"
  if [ "${#restore[@]}" -gt 0 ]; then git checkout -q -- "${restore[@]}"; fi
}
trap cleanup EXIT

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "Note: uncommitted changes are included in this build." >&2
fi

# Each upload needs a higher build number than the last: the commit count only grows.
BUILD_NUMBER="$(git rev-list --count HEAD)"
VERSION="$(python3 -c 'import json; print(json.load(open("src-tauri/tauri.conf.json"))["version"])')"

step "Building $VERSION ($BUILD_NUMBER) for the App Store, signed with team $TEAM"
rm -f "$IPA"
APPLE_DEVELOPMENT_TEAM="$TEAM" \
APPLE_API_KEY="$KEY_ID" APPLE_API_ISSUER="$ISSUER_ID" APPLE_API_KEY_PATH="$KEY_PATH" \
  npx tauri ios build --target aarch64 --export-method app-store-connect --ci \
  --config "{\"bundle\":{\"iOS\":{\"bundleVersion\":\"$BUILD_NUMBER\"}}}"

step "Checking the signature"
unzip -q "$IPA" -d "$WORK"
APP="$(find "$WORK/Payload" -maxdepth 1 -name '*.app' | head -1)"
signed_team="$(codesign -dv "$APP" 2>&1 | sed -n 's/^TeamIdentifier=//p')"
authority="$(codesign -dvv "$APP" 2>&1 | sed -n 's/^Authority=//p' | head -1)"
built_number="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$APP/Info.plist")"
echo "Team: $signed_team · $authority · build $built_number"
if [ "$signed_team" != "$TEAM" ]; then
  echo "The app is signed by team $signed_team, not $TEAM. Not uploading." >&2
  exit 1
fi
case "$authority" in
  "Apple Distribution:"*|"iPhone Distribution:"*) ;;
  *) echo "Not signed for distribution ($authority). Not uploading." >&2; exit 1 ;;
esac

step "Uploading to App Store Connect"
read -r -p "Upload pretty-markdown $VERSION ($BUILD_NUMBER) to TestFlight for team $TEAM? [y/N] " answer
if [ "$answer" != "y" ] && [ "$answer" != "Y" ]; then
  echo "Not uploaded. The IPA is at $IPA."
  exit 0
fi
# altool finds the key in ~/.appstoreconnect/private_keys by its ID.
xcrun altool --upload-app --type ios --file "$IPA" --apiKey "$KEY_ID" --apiIssuer "$ISSUER_ID"

step "Uploaded. It shows in App Store Connect → TestFlight once Apple has processed it."
