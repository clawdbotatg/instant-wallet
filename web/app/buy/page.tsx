import { BuyWindow } from "@/components/safe/BuyWindow";

export const metadata = { title: "Buy · Instant Wallet", robots: { index: false } };

/** The window the wallet's Buy opens on its way to Coinbase (lib/buy.ts). */
export default function BuyPage() {
  return <BuyWindow />;
}
