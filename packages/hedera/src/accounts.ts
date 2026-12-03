import {
  AccountBalanceQuery,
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

export async function getBalanceHbar(client: Client, accountId: string): Promise<number> {
  const balance = await new AccountBalanceQuery().setAccountId(accountId).execute(client);
  return balance.hbars.toBigNumber().toNumber();
}
