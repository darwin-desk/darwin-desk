// 3-line client (SPEC.md §3, §4.2 for the simple case): discover the agent's
// endpoint via ENS, quote, refuse above maxPrice, pay through x402, return the
// validated signal. Testnet only; the private key never leaves the process.

import { createPublicClient, http } from "viem";
import { getEnsText, normalize } from "viem/ens";
import { sepolia } from "viem/chains";
import { createBuyer, type Buyer } from "@darwin/hedera";
import { ENS_KEYS, Quote, Signal } from "@darwin/shared";

export interface DarwinOptions {
  accountId: string;
  /** ECDSA raw hex, testnet; never logged. */
  privateKey: string;
  /** Returns the agent's base URL; default: ensResolver(...). */
  resolve?: (agent: string) => Promise<string>;
  /** For the quote call; default globalThis.fetch (tests inject). */
  fetch?: typeof fetch;
  /** Default createBuyer(...) from @darwin/hedera (tests inject). */
  buyer?: Buyer;
}

export interface BuyOptions {
  /** HBAR. */
  maxPrice: number;
}

export interface BuyResult {
  signal: Signal;
  commitment: string;
  txId: string | undefined;
  price: number;
  endpoint: string;
}

export class PriceAboveMax extends Error {
  readonly quoted: number;
  readonly maxPrice: number;

  constructor(quoted: number, maxPrice: number) {
    super(`quoted ${quoted} HBAR is above maxPrice ${maxPrice} HBAR`);
    this.name = "PriceAboveMax";
    this.quoted = quoted;
    this.maxPrice = maxPrice;
  }
}

export function ensResolver(options: { rpcUrl: string; parentName: string }): (agent: string) => Promise<string> {
  const client = createPublicClient({ chain: sepolia, transport: http(options.rpcUrl) });
  return async (agent) => {
    const name = normalize(`${agent}.${options.parentName}`);
    const endpoint = await client.getEnsText({ name, key: ENS_KEYS.endpoint });
    if (endpoint === null || endpoint === "") throw new Error(`no ${ENS_KEYS.endpoint} record for ${name}`);
    return endpoint.replace(/\/$/, "");
  };
}

// ENS discovery is the default; resolve() overrides it (local runs, tests).
function defaultResolve(agent: string): Promise<string> {
  const rpcUrl = process.env.SEPOLIA_RPC_URL;
  const parentName = process.env.ENS_PARENT_NAME;
  if (rpcUrl === undefined || rpcUrl === "") {
    throw new Error("SEPOLIA_RPC_URL is not set; set it or pass resolve() in createDarwin options");
  }
  if (parentName === undefined || parentName === "") {
    throw new Error("ENS_PARENT_NAME is not set; set it or pass resolve() in createDarwin options");
  }
  return ensResolver({ rpcUrl, parentName })(agent);
}

export function createDarwin(options: DarwinOptions): { buy(agent: string, options: BuyOptions): Promise<BuyResult> } {
  const fetchQuote = options.fetch ?? globalThis.fetch;
  const resolve = options.resolve ?? defaultResolve;
  const injected = options.buyer;
  // One buyer per distinct maxPrice, nothing else cached: the x402 spend cap
  // equals maxPrice, so a price raised between quote and payment is still
  // refused by the client.
  const buyers = new Map<number, Buyer>();

  const buyerFor = (maxPrice: number): Buyer => {
    const existing = buyers.get(maxPrice);
    if (existing !== undefined) return existing;
    const buyer = createBuyer(
      { accountId: options.accountId, privateKey: options.privateKey },
      { maxTinybarPerPayment: String(Math.round(maxPrice * 1e8)) },
    );
    buyers.set(maxPrice, buyer);
    return buyer;
  };

  return {
    async buy(agent: string, options: BuyOptions): Promise<BuyResult> {
      const { maxPrice } = options;
      if (!(maxPrice > 0)) throw new Error("maxPrice must be greater than 0");
      const endpoint = await resolve(agent);
      const response = await fetchQuote(`${endpoint}/v1/agents/${agent}/quote`, { method: "POST" });
      if (!response.ok) throw new Error(`quote for ${agent} failed: HTTP ${response.status}`);
      const quote = Quote.parse(await response.json());
      if (quote.price > maxPrice) throw new PriceAboveMax(quote.price, maxPrice);
      if (Date.parse(quote.expiresAt) < Date.now()) throw new Error(`quote for ${agent} expired at ${quote.expiresAt}`);
      const purchase = await (injected ?? buyerFor(maxPrice)).buy<{ signal: unknown; commitment: string }>(
        `${endpoint}/v1/agents/${agent}/signal`,
      );
      if (purchase.status !== 200) {
        throw new Error(`signal purchase failed: HTTP ${purchase.status}, payment ${purchase.paymentStatus ?? "none"}`);
      }
      return {
        signal: Signal.parse(purchase.body.signal),
        commitment: purchase.body.commitment,
        txId: purchase.txId,
        price: quote.price,
        endpoint,
      };
    },
  };
}
