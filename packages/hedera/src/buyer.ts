// Reusable x402 buyer (SPEC.md §4.2): pays an x402 signal route from its own
// Hedera account. The trader, the SDK, the smoke script and the naive buyer
// CLI all go through here. Testnet only; the key never leaves this process.

import { PrivateKey } from "@hiero-ledger/sdk";
import { x402Client } from "@x402/core/client";
import { wrapFetchWithPayment, x402HTTPClient } from "@x402/fetch";
import { createClientHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";

const NETWORK = "hedera:testnet";
const HBAR = "0.0.0";

export interface BuyerKeys {
  accountId: string;
  /** ECDSA raw hex. Testnet only; never log, print or commit this value. */
  privateKey: string;
}

export interface BuyerOptions {
  /**
   * Per-payment spend cap as an integer tinybar string, e.g. "10000000" = 0.1 HBAR.
   * HBAR is not a default x402 asset: the buyer opts in with this cap.
   */
  maxTinybarPerPayment: string;
  /** Called once a signed payment exists, i.e. just before it is sent; after that it may settle. */
  onPaymentCreated?: () => void;
}

export interface Purchase<T = unknown> {
  status: number;
  /** x402 outcome from x402HTTPClient.processResponse, e.g. "settled". */
  paymentStatus: string | undefined;
  /** Settlement transaction from the decoded payment response header. */
  txId: string | undefined;
  /** The paying account, when the facilitator reports it. */
  payer: string | undefined;
  body: T;
}

export interface Buyer {
  /** init carries e.g. an AbortSignal; it applies to both the unpaid and the paid request. */
  buy<T = unknown>(url: string, init?: RequestInit): Promise<Purchase<T>>;
}

export function createBuyer(keys: BuyerKeys, options: BuyerOptions): Buyer {
  const client = x402Client.fromConfig({
    schemes: [
      {
        network: NETWORK,
        client: new ExactHederaScheme(
          createClientHederaSigner(keys.accountId, PrivateKey.fromStringECDSA(keys.privateKey), { network: NETWORK }),
        ),
      },
    ],
    spendControls: {
      allowedAssets: [{ network: NETWORK, asset: HBAR, maxAmountPerPayment: options.maxTinybarPerPayment }],
    },
  });
  if (options.onPaymentCreated) {
    const notify = options.onPaymentCreated;
    client.onAfterPaymentCreation(async () => notify());
  }
  const fetchWithPayment = wrapFetchWithPayment(fetch, client);
  const http = new x402HTTPClient(client);

  return {
    async buy<T>(url: string, init?: RequestInit): Promise<Purchase<T>> {
      const response = await fetchWithPayment(url, init);
      const result = await http.processResponse(response);
      // On a settled payment the header is the facilitator's SettleResponse;
      // a 402 carries the PaymentRequired declaration, which has no tx id.
      const settlement = result.header !== undefined && "transaction" in result.header ? result.header : undefined;
      return {
        status: result.status,
        paymentStatus: result.paymentStatus,
        txId: settlement?.transaction,
        payer: settlement?.payer,
        body: result.body as T,
      };
    },
  };
}
