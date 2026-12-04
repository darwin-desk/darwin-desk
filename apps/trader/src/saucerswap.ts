// SaucerSwap V2 testnet quote + swap executor built on S4 (scripts/spikes/saucerswap/README.md).
// Quotes are gas-free via Mirror Node; HBAR->SAUCE associates SAUCE if needed and uses
// payableAmount + multicall([exactInput, refundETH]); SAUCE->HBAR approves router HTS
// allowance and calls multicall([exactInput, unwrapWHBAR]).

import {
  AccountAllowanceApproveTransaction,
  AccountId,
  ContractExecuteTransaction,
  ContractId,
  Hbar,
  TokenAssociateTransaction,
  TokenId,
  type Client,
} from "@hiero-ledger/sdk";
import {
  decodeFunctionResult,
  encodeFunctionData,
  encodePacked,
  hexToBytes,
  parseAbi,
  type Address,
  type Hex,
} from "viem";

export const SAUCERSWAP_TESTNET = {
  quoterV2: "0.0.1390002",
  swapRouter: "0.0.1414040",
  whbarToken: "0.0.15058", // 8 decimals
  sauceToken: "0.0.1183558", // 6 decimals
  poolFee: 3000, // 0.30% WHBAR/SAUCE pool on testnet
} as const;

export type SwapDirection = "HBAR_TO_SAUCE" | "SAUCE_TO_HBAR";

const QUOTER_ABI = parseAbi([
  "function quoteExactInput(bytes path, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
]);

const ROUTER_ABI = parseAbi([
  "function exactInput((bytes path, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum) params) payable returns (uint256 amountOut)",
  "function refundETH() payable",
  "function unwrapWHBAR(uint256 amountMinimum, address recipient) payable",
  "function multicall(bytes[] data) payable returns (bytes[] results)",
]);

export function entityIdToEvm(id: string): Address {
  const num = BigInt(id.split(".")[2] ?? "0");
  return `0x${num.toString(16).padStart(40, "0")}`;
}

export function encodeSwapPath(direction: SwapDirection): Hex {
  const whbar = entityIdToEvm(SAUCERSWAP_TESTNET.whbarToken);
  const sauce = entityIdToEvm(SAUCERSWAP_TESTNET.sauceToken);
  return direction === "HBAR_TO_SAUCE"
    ? encodePacked(["address", "uint24", "address"], [whbar, SAUCERSWAP_TESTNET.poolFee, sauce])
    : encodePacked(["address", "uint24", "address"], [sauce, SAUCERSWAP_TESTNET.poolFee, whbar]);
}

export function hbarToTinybarBigInt(hbar: number): bigint {
  if (!Number.isFinite(hbar) || hbar <= 0) throw new Error(`invalid HBAR amount: ${hbar}`);
  return BigInt(Math.round(hbar * 1e8));
}

export interface SwapQuote {
  direction: SwapDirection;
  amountInRaw: bigint;
  expectedOutRaw: bigint;
  amountOutMinimumRaw: bigint;
  slippageBps: number;
  gasEstimate: bigint;
}

export async function quoteSwap(options: {
  mirrorUrl: string;
  direction: SwapDirection;
  amountInRaw: bigint;
  slippageBps: number;
  fetchImpl?: typeof fetch;
}): Promise<SwapQuote> {
  const base = options.mirrorUrl.replace(/\/+$/, "");
  const path = encodeSwapPath(options.direction);
  const calldata = encodeFunctionData({
    abi: QUOTER_ABI,
    functionName: "quoteExactInput",
    args: [path, options.amountInRaw],
  });

  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const res = await doFetch(`${base}/api/v1/contracts/call`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      to: entityIdToEvm(SAUCERSWAP_TESTNET.quoterV2),
      data: calldata,
      estimate: false,
    }),
  });
  const body = (await res.json()) as { result?: Hex; _status?: unknown };
  if (!res.ok || !body.result) {
    throw new Error(`SaucerSwap quote failed (${res.status}): ${JSON.stringify(body)}`);
  }

  const [expectedOutRaw, , , gasEstimate] = decodeFunctionResult({
    abi: QUOTER_ABI,
    functionName: "quoteExactInput",
    data: body.result,
  });
  const amountOutMinimumRaw = (expectedOutRaw * BigInt(10_000 - options.slippageBps)) / 10_000n;

  return {
    direction: options.direction,
    amountInRaw: options.amountInRaw,
    expectedOutRaw,
    amountOutMinimumRaw,
    slippageBps: options.slippageBps,
    gasEstimate,
  };
}

export interface SwapExecutionResult {
  txId: string;
  amountOutRaw: bigint | null;
  gasUsed: number | null;
}

export interface AccountSwapStatus {
  evmAddress: Address;
  hbarTinybars: bigint;
  sauceAssociated: boolean;
  sauceBalanceRaw: bigint;
}

export async function fetchAccountSwapStatus(
  mirrorUrl: string,
  accountId: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<AccountSwapStatus> {
  const base = mirrorUrl.replace(/\/+$/, "");
  const [accRes, tokRes] = await Promise.all([
    fetchImpl(`${base}/api/v1/accounts/${accountId}`),
    fetchImpl(`${base}/api/v1/accounts/${accountId}/tokens?token.id=${SAUCERSWAP_TESTNET.sauceToken}`),
  ]);
  if (!accRes.ok) throw new Error(`mirror account lookup failed (${accRes.status})`);
  const acc = (await accRes.json()) as { evm_address?: string; balance?: { balance?: number } };
  const tok = tokRes.ok ? ((await tokRes.json()) as { tokens?: { token_id: string; balance?: number }[] }) : { tokens: [] };
  const sauceEntry = (tok.tokens ?? []).find((t) => t.token_id === SAUCERSWAP_TESTNET.sauceToken);
  return {
    evmAddress: (acc.evm_address ?? entityIdToEvm(accountId)) as Address,
    hbarTinybars: BigInt(acc.balance?.balance ?? 0),
    sauceAssociated: sauceEntry !== undefined,
    sauceBalanceRaw: BigInt(sauceEntry?.balance ?? 0),
  };
}

export interface EnsureSauceAssociationResult {
  alreadyAssociated: boolean;
  txId: string | null;
}

export async function ensureSauceAssociated(options: {
  client: Client;
  mirrorUrl: string;
  accountId: string;
  fetchImpl?: typeof fetch;
}): Promise<EnsureSauceAssociationResult> {
  const status = await fetchAccountSwapStatus(options.mirrorUrl, options.accountId, options.fetchImpl);
  if (status.sauceAssociated) return { alreadyAssociated: true, txId: null };

  try {
    const assocTx = await new TokenAssociateTransaction()
      .setAccountId(AccountId.fromString(options.accountId))
      .setTokenIds([TokenId.fromString(SAUCERSWAP_TESTNET.sauceToken)])
      .execute(options.client);
    await assocTx.getReceipt(options.client);
    return { alreadyAssociated: false, txId: assocTx.transactionId.toString() };
  } catch (error) {
    // Mirror node can lag a few seconds behind consensus right after association.
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes("TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT")) {
      return { alreadyAssociated: true, txId: null };
    }
    throw error;
  }
}

export type QuoteForProposalResult =
  | { ok: true; quote: SwapQuote }
  | { ok: false; reason: "INSUFFICIENT_HBAR_BALANCE" | "INSUFFICIENT_SAUCE_BALANCE"; detail: string };

const DEFAULT_GAS_RESERVE_HBAR = 0.5;
const DEFAULT_SELL_GAS_RESERVE_HBAR = 2;

export async function quoteSwapForProposal(options: {
  mirrorUrl: string;
  direction: SwapDirection;
  amountHbar: number;
  slippageBps: number;
  accountStatus?: Pick<AccountSwapStatus, "hbarTinybars" | "sauceBalanceRaw">;
  gasReserveHbar?: number;
  fetchImpl?: typeof fetch;
}): Promise<QuoteForProposalResult> {
  const hbarAmountRaw = hbarToTinybarBigInt(options.amountHbar);
  const defaultReserve = options.direction === "SAUCE_TO_HBAR" ? DEFAULT_SELL_GAS_RESERVE_HBAR : DEFAULT_GAS_RESERVE_HBAR;
  const gasReserveTinybars = hbarToTinybarBigInt(options.gasReserveHbar ?? defaultReserve);

  if (options.direction === "HBAR_TO_SAUCE") {
    if (options.accountStatus && options.accountStatus.hbarTinybars < hbarAmountRaw + gasReserveTinybars) {
      return {
        ok: false,
        reason: "INSUFFICIENT_HBAR_BALANCE",
        detail: `HBAR balance ${(Number(options.accountStatus.hbarTinybars) / 1e8).toFixed(4)} HBAR is below swap ${options.amountHbar} + gas reserve`,
      };
    }
    const quote = await quoteSwap({
      mirrorUrl: options.mirrorUrl,
      direction: "HBAR_TO_SAUCE",
      amountInRaw: hbarAmountRaw,
      slippageBps: options.slippageBps,
      fetchImpl: options.fetchImpl,
    });
    return { ok: true, quote };
  }

  // SAUCE_TO_HBAR: input is SAUCE (6 decimals), sized from the target HBAR value and capped at held SAUCE.
  if (options.accountStatus && options.accountStatus.hbarTinybars < gasReserveTinybars) {
    return {
      ok: false,
      reason: "INSUFFICIENT_HBAR_BALANCE",
      detail: `HBAR balance ${(Number(options.accountStatus.hbarTinybars) / 1e8).toFixed(4)} HBAR is below gas reserve`,
    };
  }
  const availableSauce = options.accountStatus?.sauceBalanceRaw;
  if (availableSauce !== undefined && availableSauce <= 0n) {
    return {
      ok: false,
      reason: "INSUFFICIENT_SAUCE_BALANCE",
      detail: "Trader holds 0 SAUCE; cannot execute SAUCE_TO_HBAR swap",
    };
  }

  const refQuote = await quoteSwap({
    mirrorUrl: options.mirrorUrl,
    direction: "HBAR_TO_SAUCE",
    amountInRaw: hbarAmountRaw,
    slippageBps: options.slippageBps,
    fetchImpl: options.fetchImpl,
  });
  const desiredSauceRaw = refQuote.expectedOutRaw;
  const amountInRaw =
    availableSauce !== undefined && availableSauce < desiredSauceRaw ? availableSauce : desiredSauceRaw;
  if (amountInRaw <= 0n) {
    return {
      ok: false,
      reason: "INSUFFICIENT_SAUCE_BALANCE",
      detail: "Computed SAUCE input amount is zero",
    };
  }

  const quote = await quoteSwap({
    mirrorUrl: options.mirrorUrl,
    direction: "SAUCE_TO_HBAR",
    amountInRaw,
    slippageBps: options.slippageBps,
    fetchImpl: options.fetchImpl,
  });
  return { ok: true, quote };
}

export async function executeSwap(options: {
  client: Client;
  mirrorUrl: string;
  operatorId: string;
  quote: SwapQuote;
  gasLimit?: number;
  deadlineSeconds?: number;
}): Promise<SwapExecutionResult> {
  const { client, mirrorUrl, operatorId, quote } = options;
  const { evmAddress, sauceAssociated } = await fetchAccountSwapStatus(mirrorUrl, operatorId);
  const path = encodeSwapPath(quote.direction);
  const deadline = BigInt(Math.floor(Date.now() / 1000) + (options.deadlineSeconds ?? 300));

  let multicallData: Hex;
  let payableTinybars = 0n;

  if (quote.direction === "HBAR_TO_SAUCE") {
    if (!sauceAssociated) {
      await ensureSauceAssociated({ client, mirrorUrl, accountId: operatorId });
    }
    const exactInputData = encodeFunctionData({
      abi: ROUTER_ABI,
      functionName: "exactInput",
      args: [
        {
          path,
          recipient: evmAddress,
          deadline,
          amountIn: quote.amountInRaw,
          amountOutMinimum: quote.amountOutMinimumRaw,
        },
      ],
    });
    const refundEthData = encodeFunctionData({ abi: ROUTER_ABI, functionName: "refundETH" });
    multicallData = encodeFunctionData({ abi: ROUTER_ABI, functionName: "multicall", args: [[exactInputData, refundEthData]] });
    payableTinybars = quote.amountInRaw;
  } else {
    // HTS input (SAUCE -> HBAR) requires router allowance before exactInput + unwrapWHBAR.
    const approveTx = await new AccountAllowanceApproveTransaction()
      .approveTokenAllowance(
        TokenId.fromString(SAUCERSWAP_TESTNET.sauceToken),
        AccountId.fromString(operatorId),
        AccountId.fromString(SAUCERSWAP_TESTNET.swapRouter),
        Number(quote.amountInRaw),
      )
      .execute(client);
    await approveTx.getReceipt(client);

    const exactInputData = encodeFunctionData({
      abi: ROUTER_ABI,
      functionName: "exactInput",
      args: [
        {
          path,
          recipient: entityIdToEvm(SAUCERSWAP_TESTNET.swapRouter),
          deadline,
          amountIn: quote.amountInRaw,
          amountOutMinimum: quote.amountOutMinimumRaw,
        },
      ],
    });
    const unwrapData = encodeFunctionData({
      abi: ROUTER_ABI,
      functionName: "unwrapWHBAR",
      args: [quote.amountOutMinimumRaw, evmAddress],
    });
    multicallData = encodeFunctionData({ abi: ROUTER_ABI, functionName: "multicall", args: [[exactInputData, unwrapData]] });
  }

  // SAUCE -> HBAR runs an HTS approve precompile inside unwrapWHBAR (~750k+ gas on Hedera).
  const defaultGasLimit = quote.direction === "SAUCE_TO_HBAR" ? 1_500_000 : 400_000;
  let txBuilder = new ContractExecuteTransaction()
    .setContractId(ContractId.fromString(SAUCERSWAP_TESTNET.swapRouter))
    .setGas(options.gasLimit ?? defaultGasLimit)
    .setFunctionParameters(hexToBytes(multicallData));

  if (payableTinybars > 0n) {
    txBuilder = txBuilder.setPayableAmount(Hbar.fromTinybars(Number(payableTinybars)));
  }

  const response = await txBuilder.execute(client);
  const record = await response.getRecord(client);
  const rawBytes = record.contractFunctionResult?.asBytes();
  let amountOutRaw: bigint | null = null;
  if (rawBytes && rawBytes.length > 0) {
    const multicallResults = decodeFunctionResult({
      abi: ROUTER_ABI,
      functionName: "multicall",
      data: `0x${Buffer.from(rawBytes).toString("hex")}`,
    });
    const first = multicallResults[0];
    if (first) {
      amountOutRaw = decodeFunctionResult({ abi: ROUTER_ABI, functionName: "exactInput", data: first });
    }
  }

  return {
    txId: response.transactionId.toString(),
    amountOutRaw,
    gasUsed: record.contractFunctionResult ? Number(record.contractFunctionResult.gasUsed.toString()) : null,
  };
}
