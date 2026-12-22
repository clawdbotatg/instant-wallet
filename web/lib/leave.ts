/**
 * Go to another site from this page. Only where the wallet stays anyway: a window opened for the errand (/buy), the iOS
 * app and a home-screen icon (the phone opens the site over the wallet). In a browser the wallet's own tab never leaves
 * (EXPECTATIONS #9).
 */
export const leaveFor = (url: string) => window.location.assign(url);
