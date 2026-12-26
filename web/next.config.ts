import type { NextConfig } from "next";
import path from "node:path";

const config: NextConfig = {
  // Trace files from this folder only: the repo also holds foundry libs (a build once died tracing all of it).
  outputFileTracingRoot: path.join(__dirname),
  reactStrictMode: true,
  // tor-js loads its .wasm from beside its own file (lib/torServer.ts): leave it in node_modules, unbundled
  serverExternalPackages: ["tor-js"],
  // the commit this page was built from (/api/version says which one is live)
  env: { NEXT_PUBLIC_BUILD: process.env.VERCEL_GIT_COMMIT_SHA ?? "dev" },
  // Vercel sends `Access-Control-Allow-Origin: *` on static pages by default; only our own site may read us
  // (Coinbase Onramp's security requirements).
  async headers() {
    // Not on the routes that set their own (under `next start` these win over a route's): /api/safe/queue
    // (wedgie.dev/safe shares that queue), /api/ens/gw (any wallet asks it), and two that serve pictures, whose own
    // policy also says no frames. And what an AI reads (docs/AI.md): /api/ai, /mcp, /skill.md, /llms.txt, open to any site.
    return [
      { source: "/:path((?!api/safe/queue|api/ens/gw|api/ai/|mcp$|skill\\.md$|llms\\.txt$).*)", headers: [{ key: "Access-Control-Allow-Origin", value: "https://instantwallet.io" }] },
      // No site may put the wallet in a frame (audit 11-13): a page could frame /tx/<chain>/<safe>#<tx> with a
      // decoy over Sign, and one Face ID signed it. The wallet frames its apps; nothing frames the wallet.
      { source: "/:path((?!api/avatar|api/local/img).*)", headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }, { key: "X-Frame-Options", value: "DENY" }] },
    ];
  },
  // xdai.io's front page is its own route, so its links unfurl with its own share card (app/xdai-home). Only "/":
  // every other page is the same on both sites.
  async rewrites() {
    return { beforeFiles: [{ source: "/", has: [{ type: "host", value: "xdai.io" }], destination: "/xdai-home" }], afterFiles: [], fallback: [] };
  },
  // the Safe build moved from /safe to / (2026-10-06)
  async redirects() {
    return [
      { source: "/safe", destination: "/", permanent: false },
      // one page for the app and the extension; the other guesses land on it
      { source: "/app", destination: "/install", permanent: false },
      { source: "/get", destination: "/install", permanent: false },
      { source: "/download", destination: "/install", permanent: false },
      // the Android install file (github.com/clawdbotatg/instant-wallet-android), until the app is on Google Play
      { source: "/android", destination: "https://github.com/clawdbotatg/instant-wallet-android/releases/latest/download/instant-wallet.apk", permanent: false },
      { source: "/safe/paper", destination: "/paper", permanent: false },
      { source: "/safe/recover", destination: "/recover", permanent: false },
    ];
  },
};

export default config;
