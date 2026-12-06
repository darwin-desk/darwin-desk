import { formatHbar } from "./format";

// A formatted HBAR figure that keeps the exact value in its tooltip.
export function Hbar({ value, kind, signed, unit }: { value: number; kind?: "amount" | "price"; signed?: boolean; unit?: boolean }) {
  return <span title={`${value} HBAR`}>{formatHbar(value, kind, { signed, unit })}</span>;
}
