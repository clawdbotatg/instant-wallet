import { Install } from "@/components/Install";

/** Every way to get Instant Wallet: the iPhone app, the browser extension, a copy on your own computer. */
export const metadata = {
  title: "Install · Instant Wallet",
  description: "Get Instant Wallet: the iPhone app on the App Store, the Chrome extension, or run it on your own computer.",
  alternates: { canonical: "/install" },
};

export default function Page() {
  return <Install />;
}
