/** Where Instant Wallet is installed from: the one list, for /install and every link to a store. */
export const APP_STORE = "https://apps.apple.com/app/id6820719211";
export const CHROME_STORE = "https://chromewebstore.google.com/detail/instant-wallet/pbdhealfpnimcjjipgfhdplmecogkhdg";
export const RUN_LOCAL = "https://github.com/clawdbotatg/instant-wallet#run-it-fully-local-if-instantwalletio-is-gone";

/** Inside the iPhone app (a web view on this site): nothing left to install. */
export const inApp = () => typeof window !== "undefined" && !!(window as any).webkit?.messageHandlers?.ready;
