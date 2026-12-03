// Mainnet HBAR/SAUCE price straight from the SaucerSwap V1 pool via the mainnet
// mirror node, so it works even when the SaucerSwap REST API is unreachable.

export const MAINNET_MIRROR = "https://mainnet.mirrornode.hedera.com";
// SaucerSwap V1 SAUCE/WHBAR pair; token0 is SAUCE (0.0.731861, 6 decimals), token1 WHBAR (0.0.1456986, 8 decimals).
export const SAUCE_WHBAR_POOL = "0.0.1461945";
const GET_RESERVES = "0x0902f1ac";
const SAUCE_DECIMALS = 6;
const HBAR_DECIMALS = 8;

export interface PricePoint {
  ts: string;
  block: number;
  saucePerHbar: number;
  hbarPerSauce: number;
}

export function longZeroAddress(entityId: string): string {
  const num = Number(entityId.split(".")[2]);
  return `0x${num.toString(16).padStart(40, "0")}`;
}

export function decodeReserves(resultHex: string): { sauce: bigint; whbar: bigint } {
  const hex = resultHex.startsWith("0x") ? resultHex.slice(2) : resultHex;
  if (hex.length < 128) throw new Error("getReserves result too short");
  return { sauce: BigInt(`0x${hex.slice(0, 64)}`), whbar: BigInt(`0x${hex.slice(64, 128)}`) };
}

export function priceFromReserves(sauce: bigint, whbar: bigint): { saucePerHbar: number; hbarPerSauce: number } {
  if (sauce === 0n || whbar === 0n) throw new Error("empty pool reserves");
  const sauceAmount = Number(sauce) / 10 ** SAUCE_DECIMALS;
  const hbarAmount = Number(whbar) / 10 ** HBAR_DECIMALS;
  return { saucePerHbar: sauceAmount / hbarAmount, hbarPerSauce: hbarAmount / sauceAmount };
}

async function mirrorJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`mirror ${url} -> HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function blockAt(mirrorUrl: string, unixSeconds: number): Promise<{ number: number; ts: string }> {
  const body = await mirrorJson<{ blocks: { number: number; timestamp: { from: string } }[] }>(
    `${mirrorUrl}/api/v1/blocks?timestamp=lte:${unixSeconds}&order=desc&limit=1`,
  );
  const block = body.blocks[0];
  if (!block) throw new Error(`no block at or before ${unixSeconds}`);
  return { number: block.number, ts: new Date(Number(block.timestamp.from.split(".")[0]) * 1000).toISOString() };
}

export async function getSaucePrice(mirrorUrl = MAINNET_MIRROR, at = new Date()): Promise<PricePoint> {
  const block = await blockAt(mirrorUrl, Math.floor(at.getTime() / 1000));
  const body = await mirrorJson<{ result: string }>(`${mirrorUrl}/api/v1/contracts/call`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ data: GET_RESERVES, to: longZeroAddress(SAUCE_WHBAR_POOL), block: String(block.number) }),
  });
  const { sauce, whbar } = decodeReserves(body.result);
  return { ts: block.ts, block: block.number, ...priceFromReserves(sauce, whbar) };
}

export async function getSaucePriceSeries(
  options: { hours?: number; stepMinutes?: number; mirrorUrl?: string; now?: Date } = {},
): Promise<PricePoint[]> {
  const { hours = 12, stepMinutes = 60, mirrorUrl = MAINNET_MIRROR, now = new Date() } = options;
  const points: PricePoint[] = [];
  for (let t = now.getTime() - hours * 3_600_000; t <= now.getTime(); t += stepMinutes * 60_000) {
    points.push(await getSaucePrice(mirrorUrl, new Date(t)));
  }
  return points;
}
