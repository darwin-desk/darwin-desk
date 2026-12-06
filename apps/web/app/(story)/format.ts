// One way to print HBAR across the site. `amount` keeps three decimals (ledger amounts are thousandths
// of an HBAR); `price` keeps up to four and drops trailing zeros, e.g. 0.0185.
export function formatHbar(
  n: number,
  kind: "amount" | "price" = "amount",
  { signed = false, unit = true }: { signed?: boolean; unit?: boolean } = {},
): string {
  const abs = Math.abs(n);
  const digits = kind === "price" ? String(Number(abs.toFixed(4))) : abs.toFixed(3);
  const sign = n < 0 ? "−" : signed && n > 0 ? "+" : "";
  return `${sign}${digits}${unit ? " HBAR" : ""}`;
}
