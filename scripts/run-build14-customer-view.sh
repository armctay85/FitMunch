#!/usr/bin/env bash
# Build 14 customer view: locked UI tests plus screens on 6.9in and 6.5in,
# and one recording of consent, deletion, and the paywall.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

OUT="${BUILD14_OUT:-$ROOT/artifacts/build14-customer-view}"
rm -rf "$OUT"
mkdir -p "$OUT/screens"

PRO_UDID="$(bash "$ROOT/scripts/boot-pinned-simulator.sh" "iPhone 17 Pro Max" "iPhone 16 Pro Max")"
SMALL_UDID="$(bash "$ROOT/scripts/boot-pinned-simulator.sh" "iPhone 11 Pro Max" "iPhone XS Max")"
echo "pro=$PRO_UDID small=$SMALL_UDID" | tee "$OUT/destinations.txt"

run_locked() {
  local slug="$1"
  local udid="$2"
  bash scripts/set-simulator-region-au.sh "$udid"
  bash scripts/warm-simulator-launch.sh "$udid"
  local bundle="$OUT/${slug}.xcresult"
  rm -rf "$bundle"
  set +e
  xcodebuild test \
    -project FitMunch.xcodeproj \
    -scheme FitMunchStoreKit \
    -destination "platform=iOS Simulator,id=$udid,arch=arm64" \
    -only-testing:FitMunchUITests/Build14Round0UITests \
    -only-testing:FitMunchTests/Build14Round0Tests \
    -testLanguage en \
    -testRegion AU \
    -parallel-testing-enabled NO \
    -resultBundlePath "$bundle" \
    CODE_SIGNING_ALLOWED=NO \
    CODE_SIGNING_REQUIRED=NO \
    CODE_SIGN_IDENTITY=- \
    | tee "$OUT/${slug}.log"
  local rc=${PIPESTATUS[0]}
  set -e
  local attach="$OUT/attachments-${slug}"
  rm -rf "$attach"
  mkdir -p "$attach"
  xcrun xcresulttool export attachments --path "$bundle" --output-path "$attach" \
    || xcrun xcresulttool export --type attachments --path "$bundle" --output-path "$attach" \
    || true
  find "$attach" -type f -name '*.png' -print | while read -r png; do
    cp "$png" "$OUT/screens/${slug}-$(basename "$png")"
  done
  xcrun simctl io "$udid" screenshot "$OUT/screens/${slug}-last.png" || true
  return "$rc"
}

record_flow() {
  local udid="$1"
  bash scripts/set-simulator-region-au.sh "$udid"
  bash scripts/warm-simulator-launch.sh "$udid"
  local video="$OUT/build14-consent-deletion-paywall.mp4"
  rm -f "$video"
  xcrun simctl io "$udid" recordVideo --codec=h264 "$video" &
  local rec_pid=$!
  sleep 1
  set +e
  xcodebuild test \
    -project FitMunch.xcodeproj \
    -scheme FitMunchStoreKit \
    -destination "platform=iOS Simulator,id=$udid,arch=arm64" \
    -only-testing:FitMunchUITests/Build14Round0UITests/testI1_ConsentSheetHasPrivacyLinkAndVersion \
    -only-testing:FitMunchUITests/Build14Round0UITests/testI3_DeleteDialogIsHonestAboutAppleBilling \
    -only-testing:FitMunchUITests/Build14Round0UITests/testI4_PaywallIsHonest \
    -testLanguage en \
    -testRegion AU \
    -parallel-testing-enabled NO \
    CODE_SIGNING_ALLOWED=NO \
    CODE_SIGNING_REQUIRED=NO \
    CODE_SIGN_IDENTITY=- \
    | tee "$OUT/recording.log"
  local rc=${PIPESTATUS[0]}
  set -e
  kill -INT "$rec_pid" >/dev/null 2>&1 || true
  wait "$rec_pid" >/dev/null 2>&1 || true
  test -f "$video"
  return "$rc"
}

set +e
run_locked "iphone-6.9" "$PRO_UDID"
PRO_RC=$?
run_locked "iphone-6.5" "$SMALL_UDID"
SMALL_RC=$?
record_flow "$PRO_UDID"
REC_RC=$?
set -e

echo "pro_exit=$PRO_RC small_exit=$SMALL_RC recording_exit=$REC_RC" | tee -a "$OUT/destinations.txt"
find "$OUT" -type f | sort | tee "$OUT/files.txt"
test "$PRO_RC" = "0"
test "$SMALL_RC" = "0"
test "$REC_RC" = "0"
test -f "$OUT/build14-consent-deletion-paywall.mp4"
