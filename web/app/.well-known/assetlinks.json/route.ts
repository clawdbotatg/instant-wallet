// Names the Android app (github.com/clawdbotatg/instant-wallet-android) to Google: the app is this site in a
// Trusted Web Activity, and this file is what lets it run full screen with no URL bar and open site links.
// Fingerprints are public (SHA-256 of the signing certificates), not secrets.
const PACKAGE = "io.instantwallet";
const FINGERPRINTS = [
  // upload key: builds installed straight from a computer
  "DE:7E:C7:EC:E1:1C:D6:B8:B2:62:55:04:A4:B5:4F:5E:85:4D:D9:60:5A:94:CB:82:12:96:B5:3A:4A:73:97:D7",
  // TODO: Play's app signing key (Play Console → Test and release → App integrity), once the app exists there
];

export function GET() {
  return Response.json([
    {
      // use_as_origin: the app may message the page through the browser's channel (the wedgie bridge, Android)
      relation: ["delegate_permission/common.handle_all_urls", "delegate_permission/common.use_as_origin"],
      target: { namespace: "android_app", package_name: PACKAGE, sha256_cert_fingerprints: FINGERPRINTS },
    },
  ]);
}
