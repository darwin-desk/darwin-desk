// S5 spike: mainnet HBAR/SAUCE price series from the SaucerSwap mainnet API (no API key needed).
const API = "https://api.saucerswap.finance";
const SAUCE = "0.0.731861";
const WHBAR = "0.0.1456986";
const TINYBARS_PER_HBAR = 1e8;

async function fetchCandles(tokenId, from, to, interval) {
  const url = `${API}/tokens/prices/${tokenId}?from=${from}&to=${to}&interval=${interval}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

// SaucerSwap quotes `close` in tinybars per whole token, so SAUCE per HBAR is 1e8 / close.
export async function fetchSeries({ hours = 12, interval = "HOUR" } = {}) {
  const to = Math.floor(Date.now() / 1000);
  const from = to - hours * 3600;
  const [sauce, hbar] = await Promise.all([
    fetchCandles(SAUCE, from, to, interval),
    fetchCandles(WHBAR, from, to, interval),
  ]);
  const hbarUsdAt = new Map(hbar.map((c) => [c.timestampSeconds, c.closeUsd]));
  return sauce.map((c) => ({
    ts: new Date(c.timestampSeconds * 1000).toISOString(),
    saucePerHbar: TINYBARS_PER_HBAR / c.close,
    sauceUsd: c.closeUsd,
    hbarUsd: hbarUsdAt.get(c.timestampSeconds) ?? null,
  }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(JSON.stringify(await fetchSeries(), null, 2));
}
