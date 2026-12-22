// Dollars under a cent (lib/format usd): four places, then the zeros counted in a small low number. npx tsx tools/usd-check.mts
import { usd } from "../lib/format";
const want: [number, string][] = [
  [0, "$0.00"], [2.81, "$2.81"], [1234.5, "$1,234.50"], [0.25, "$0.25"], [0.0046, "$0.0046"], [0.00123, "$0.0012"],
  [0.00095, "$0.001"], [0.000123, "$0.000123"], [0.0000999, "$0.0000999".replace("0000", "0₄")], [0.00009999, "$0.0001"],
  [0.00000294, "$0.0₅294"], [0.000003, "$0.0₅3"], [1.5e-12, "$0.0₁₁15"], [3.2e-7, "$0.0₆32"],
];
let bad = 0;
for (const [v, w] of want) if (usd(v) !== w) { bad++; console.log(`FAIL usd(${v}) = ${usd(v)}, want ${w}`); }
console.log(bad ? `${bad} failed` : `ok: ${want.length} amounts`);
process.exit(bad ? 1 : 0);
