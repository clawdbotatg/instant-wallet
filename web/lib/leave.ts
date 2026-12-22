/**
 * Go to another site at the end of a tap that did some work first (a passkey, a request): Coinbase, Telegram.
 * This tab, not a new one: by then the browser no longer counts the tap, and Safari blocks the new tab. That block is
 * what a second "Continue to…" button worked around (EXPECTATIONS #9: a decision is made once). In the iOS app the
 * link opens in Safari and the wallet stays.
 */
export const leaveFor = (url: string) => window.location.assign(url);
