import {
  AccountCreateTransaction,
  Hbar,
  PrivateKey,
  Status,
  TransferTransaction,
  type Client,
} from "@hiero-ledger/sdk";

export interface AgentKeys {
  accountId: string;
  /** ECDSA raw hex. Testnet only; never log, print or commit this value. */
  privateKey: string;
  evmAddress: string;
}

export async function createAgentAccount(client: Client, initialHbar: number): Promise<AgentKeys> {
  const key = PrivateKey.generateECDSA();
  const created = await new AccountCreateTransaction()
    .setECDSAKeyWithAlias(key)
    .setInitialBalance(new Hbar(initialHbar))
    .execute(client);
  const receipt = await created.getReceipt(client);
  if (receipt.status !== Status.Success || !receipt.accountId) {
    throw new Error(`account creation failed: ${receipt.status.toString()}`);
  }
  return {
    accountId: receipt.accountId.toString(),
    privateKey: key.toStringRaw(),
    evmAddress: `0x${key.publicKey.toEvmAddress()}`,
  };
}

export async function createAccountPool(client: Client, count: number, initialHbar: number): Promise<AgentKeys[]> {
  const pool: AgentKeys[] = [];
  for (let i = 0; i < count; i += 1) pool.push(await createAgentAccount(client, initialHbar));
  return pool;
}

export async function transferHbar(client: Client, to: string, amountHbar: number, from?: AgentKeys): Promise<string> {
  const payer = from?.accountId ?? client.operatorAccountId?.toString();
  if (!payer) throw new Error("transferHbar needs a payer: pass `from` or use a client with an operator");
  const transfer = new TransferTransaction()
    .addHbarTransfer(payer, new Hbar(-amountHbar))
    .addHbarTransfer(to, new Hbar(amountHbar));
  if (from) {
    // The debit leg needs the paying account's signature on top of the operator's fee payment.
    transfer.freezeWith(client);
    await transfer.sign(PrivateKey.fromStringECDSA(from.privateKey));
  }
  const submitted = await transfer.execute(client);
  const receipt = await submitted.getReceipt(client);
  if (receipt.status !== Status.Success) throw new Error(`transfer failed: ${receipt.status.toString()}`);
  return submitted.transactionId.toString();
}

// From the mirror node: the SDK's AccountBalanceQuery is no longer served by the network.
export async function getBalanceHbar(mirrorUrl: string, accountId: string): Promise<number> {
  const res = await fetch(`${mirrorUrl}/api/v1/balances?account.id=${accountId}`);
  if (!res.ok) throw new Error(`mirror balance query for ${accountId} failed: HTTP ${res.status}`);
  const body = (await res.json()) as { balances?: { account?: unknown; balance?: unknown }[] };
  const entry = (body.balances ?? []).find((candidate) => String(candidate.account) === accountId);
  if (!entry) throw new Error(`mirror returned no balance for ${accountId}`);
  return Number(entry.balance ?? 0) / 1e8;
}
