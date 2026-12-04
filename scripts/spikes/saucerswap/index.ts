import {
  AccountId,
  Client,
  ContractExecuteTransaction,
  ContractId,
  Hbar,
  PrivateKey,
  TokenAssociateTransaction,
  TokenId,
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

const operatorId = process.env.HEDERA_OPERATOR_ID;
const operatorKey = process.env.HEDERA_OPERATOR_KEY;
const mirror = (process.env.HEDERA_MIRROR_TESTNET ?? "https://testnet.mirrornode.hedera.com").replace(/\/+$/, "");
if (!operatorId || !operatorKey) throw new Error("Set HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY in .env");

// Canonical SaucerSwap V2 Hedera Testnet deployments (https://docs.saucerswap.finance/developers/contracts)
const CONTRACTS = {
  quoterV2: "0.0.1390002",
  swapRouter: "0.0.1414040",
  whbarToken: "0.0.15058", // 8 decimals
  sauceToken: "0.0.1183558", // 6 decimals
} as const;

const POOL_FEE = 3000; // 0.30% WHBAR/SAUCE pool on testnet
const AMOUNT_IN_TINYBAR = 100_000_000n; // 1 HBAR
const SLIPPAGE_BPS = 200n; // 2%
const SWAP_GAS_LIMIT = 400_000;

const quoterAbi = parseAbi([
  "function quoteExactInput(bytes path, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
]);

const routerAbi = parseAbi([
  "function exactInput((bytes path, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum) params) payable returns (uint256 amountOut)",
  "function refundETH() payable",
  "function multicall(bytes[] data) payable returns (bytes[] results)",
]);

function entityIdToEvm(id: string): Address {
  const num = BigInt(id.split(".")[2] ?? "0");
  return `0x${num.toString(16).padStart(40, "0")}`;
}

function toMirrorTxId(txId: string): string {
  return txId.replace("@", "-").replace(/\.(\d+)$/, "-$1");
}

type AccountInfo = {
  evm_address?: string;
  balance?: { balance?: number; tokens?: { token_id: string; balance: number }[] };
};

async function fetchAccount(id: string): Promise<AccountInfo> {
  const res = await fetch(`${mirror}/api/v1/accounts/${id}`);
  if (!res.ok) throw new Error(`Mirror account lookup failed (${res.status})`);
  return (await res.json()) as AccountInfo;
}

async function fetchTokenBalance(accountId: string, tokenId: string): Promise<bigint | null> {
  const res = await fetch(`${mirror}/api/v1/accounts/${accountId}/tokens?token.id=${tokenId}`);
  if (!res.ok) throw new Error(`Mirror token lookup failed (${res.status})`);
  const body = (await res.json()) as { tokens?: { token_id: string; balance: number }[] };
  const entry = body.tokens?.find((t) => t.token_id === tokenId);
  return entry ? BigInt(entry.balance) : null;
}

const client = Client.forTestnet().setOperator(
  AccountId.fromString(operatorId),
  PrivateKey.fromStringECDSA(operatorKey),
);

try {
  // 1. Inspect operator account and SAUCE association
  const account = await fetchAccount(operatorId);
  const recipientEvm = (account.evm_address ?? entityIdToEvm(operatorId)) as Address;
  const hbarBefore = Number(account.balance?.balance ?? 0) / 1e8;
  const sauceBefore = await fetchTokenBalance(operatorId, CONTRACTS.sauceToken);
  console.log("operator", operatorId, "evm", recipientEvm, "hbar", hbarBefore);
  console.log("sauce associated before", sauceBefore !== null, "balance", sauceBefore?.toString() ?? "none");

  // 2. Quote HBAR -> SAUCE via SaucerSwapV2QuoterV2 on Mirror Node (gas-free)
  const path = encodePacked(
    ["address", "uint24", "address"],
    [entityIdToEvm(CONTRACTS.whbarToken), POOL_FEE, entityIdToEvm(CONTRACTS.sauceToken)],
  );

  const quoteCalldata = encodeFunctionData({
    abi: quoterAbi,
    functionName: "quoteExactInput",
    args: [path, AMOUNT_IN_TINYBAR],
  });

  const quoteRes = await fetch(`${mirror}/api/v1/contracts/call`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      to: entityIdToEvm(CONTRACTS.quoterV2),
      data: quoteCalldata,
      estimate: false,
    }),
  });
  const quoteBody = (await quoteRes.json()) as { result?: Hex; _status?: unknown };
  if (!quoteRes.ok || !quoteBody.result) {
    throw new Error(`Quote failed (${quoteRes.status}): ${JSON.stringify(quoteBody)}`);
  }

  const [quotedOut, , , gasEstimate] = decodeFunctionResult({
    abi: quoterAbi,
    functionName: "quoteExactInput",
    data: quoteBody.result,
  });
  const amountOutMinimum = (quotedOut * (10_000n - SLIPPAGE_BPS)) / 10_000n;
  console.log(
    "quote",
    `${Number(AMOUNT_IN_TINYBAR) / 1e8} HBAR -> ${Number(quotedOut) / 1e6} SAUCE (raw ${quotedOut})`,
    "minOut",
    amountOutMinimum.toString(),
    "gasEstimate",
    gasEstimate.toString(),
  );

  // 3. Associate SAUCE token if not yet associated (required for HTS outputs)
  if (sauceBefore === null) {
    const assocTx = await new TokenAssociateTransaction()
      .setAccountId(AccountId.fromString(operatorId))
      .setTokenIds([TokenId.fromString(CONTRACTS.sauceToken)])
      .execute(client);
    const assocReceipt = await assocTx.getReceipt(client);
    const assocTxId = assocTx.transactionId.toString();
    console.log(
      "associate SAUCE",
      assocReceipt.status.toString(),
      assocTxId,
      `https://hashscan.io/testnet/transaction/${assocTxId}`,
    );
  }

  // 4. Execute HBAR -> SAUCE swap via SaucerSwapV2SwapRouter multicall([exactInput, refundETH])
  // Native HBAR is wrapped by the router via payableAmount, so no HTS allowance is needed for HBAR input.
  // (Selling an HTS token like SAUCE -> HBAR requires AccountAllowanceApproveTransaction to the router.)
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 300);
  const exactInputData = encodeFunctionData({
    abi: routerAbi,
    functionName: "exactInput",
    args: [
      {
        path,
        recipient: recipientEvm,
        deadline,
        amountIn: AMOUNT_IN_TINYBAR,
        amountOutMinimum,
      },
    ],
  });
  const refundEthData = encodeFunctionData({
    abi: routerAbi,
    functionName: "refundETH",
  });
  const multicallData = encodeFunctionData({
    abi: routerAbi,
    functionName: "multicall",
    args: [[exactInputData, refundEthData]],
  });

  const swapTx = await new ContractExecuteTransaction()
    .setContractId(ContractId.fromString(CONTRACTS.swapRouter))
    .setGas(SWAP_GAS_LIMIT)
    .setPayableAmount(Hbar.fromTinybars(Number(AMOUNT_IN_TINYBAR)))
    .setFunctionParameters(hexToBytes(multicallData))
    .execute(client);

  const swapRecord = await swapTx.getRecord(client);
  const swapTxId = swapTx.transactionId.toString();
  const swapMirrorTxId = toMirrorTxId(swapTxId);

  const rawResult = swapRecord.contractFunctionResult?.asBytes();
  let actualOut: bigint | undefined;
  if (rawResult && rawResult.length > 0) {
    const multicallResults = decodeFunctionResult({
      abi: routerAbi,
      functionName: "multicall",
      data: `0x${Buffer.from(rawResult).toString("hex")}`,
    });
    const exactInputReturn = multicallResults[0];
    if (exactInputReturn) {
      actualOut = decodeFunctionResult({
        abi: routerAbi,
        functionName: "exactInput",
        data: exactInputReturn,
      });
    }
  }

  console.log("swap status", swapRecord.receipt.status.toString());
  console.log("swap tx", swapTxId, `https://hashscan.io/testnet/transaction/${swapTxId}`);
  console.log(
    "swap output",
    actualOut !== undefined ? `${Number(actualOut) / 1e6} SAUCE (raw ${actualOut})` : "not decoded",
    "gasUsed",
    swapRecord.contractFunctionResult?.gasUsed.toString() ?? "unknown",
  );

  // 5. Verify SAUCE balance delta and fee on Mirror Node
  const expectedMinBalance = (sauceBefore ?? 0n) + amountOutMinimum;
  const startedAt = Date.now();
  let sauceAfter: bigint | null = null;
  while (Date.now() - startedAt < 30_000) {
    sauceAfter = await fetchTokenBalance(operatorId, CONTRACTS.sauceToken);
    if (sauceAfter !== null && sauceAfter >= expectedMinBalance) break;
    await new Promise((r) => setTimeout(r, 1500));
  }
  const delta = sauceAfter !== null ? sauceAfter - (sauceBefore ?? 0n) : null;
  console.log("mirror SAUCE after", sauceAfter?.toString() ?? "none", "delta", delta?.toString() ?? "unknown");

  const txInfoRes = await fetch(`${mirror}/api/v1/transactions/${swapMirrorTxId}`);
  if (txInfoRes.ok) {
    const txInfo = (await txInfoRes.json()) as { transactions?: { charged_tx_fee?: number }[] };
    const fee = txInfo.transactions?.[0]?.charged_tx_fee;
    console.log("swap fee", fee !== undefined ? `${fee} tinybar (${fee / 1e8} HBAR)` : "unknown");
  }
} finally {
  client.close();
}
