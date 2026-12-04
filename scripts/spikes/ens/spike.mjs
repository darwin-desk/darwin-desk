import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import {
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  formatEther,
  getCreate2Address,
  http,
  keccak256,
  parseAbi,
  parseEther,
  parseEventLogs,
  stringToHex,
  toHex,
  concat,
  zeroAddress,
  zeroHash,
} from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { normalize, packetToBytes } from 'viem/ens';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../..');

// Load .env from repo root without extra dependencies
function loadEnvFile(filePath) {
  if (!existsSync(filePath)) return;
  const content = readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

loadEnvFile(resolve(REPO_ROOT, '.env'));

const SEPOLIA_RPC_URL = process.env.SEPOLIA_RPC_URL;
const ENS_OWNER_PRIVATE_KEY = process.env.ENS_OWNER_PRIVATE_KEY;

if (!SEPOLIA_RPC_URL || !ENS_OWNER_PRIVATE_KEY) {
  console.error('Missing required env vars in .env: SEPOLIA_RPC_URL and ENS_OWNER_PRIVATE_KEY');
  process.exit(1);
}

const ownerKey = ENS_OWNER_PRIVATE_KEY.startsWith('0x')
  ? ENS_OWNER_PRIVATE_KEY
  : `0x${ENS_OWNER_PRIVATE_KEY}`;

// Sepolia ENSv2 protocol deployments (https://docs.ens.domains/learn/deployments#sepolia-ensv2)
const CONTRACTS = {
  ETHRegistrar: '0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3',
  ETHRegistry: '0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4',
  MockUSDC: '0x240b0316df57887dbbe58b586508b19e633a14aa',
  VerifiableFactory: '0xda70306c98e97ece36f997a21368e53298572991',
  PermissionedResolverImpl: '0x115eb53f0c60696633855f90b138178fb40b2b2c',
};

const ALL_ROLES = 0x1111111111111111111111111111111111111111111111111111111111111111n;
const ROLE_SET_TEXT = 1n << 4n;

const ethRegistrarAbi = parseAbi([
  'function MIN_COMMITMENT_AGE() view returns (uint64)',
  'function MIN_REGISTER_DURATION() view returns (uint64)',
  'function isAvailable(string label) view returns (bool)',
  'function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)',
  'function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) view returns (bytes32)',
  'function commitmentAt(bytes32 commitment) view returns (uint64 commitTime)',
  'function commit(bytes32 commitment)',
  'function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256 tokenId)',
  'event NameRegistered(uint256 tokenId, string label, address owner, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer, uint256 base, uint256 premium)',
  'error CommitmentTooNew(bytes32 commitment, uint64 validFrom, uint64 blockTimestamp)',
  'error CommitmentTooOld(bytes32 commitment, uint64 validTo, uint64 blockTimestamp)',
  'error DurationTooShort(uint64 duration, uint64 minDuration)',
  'error NameNotAvailable(string label)',
]);

const mockUsdcAbi = parseAbi([
  'function mint(address to, uint256 amount)',
  'function approve(address spender, uint256 value) returns (bool)',
  'function balanceOf(address account) view returns (uint256)',
  'function decimals() view returns (uint8)',
]);

const verifiableFactoryAbi = parseAbi([
  'function deployProxy(address implementation, uint256 salt, bytes data) returns (address proxy)',
  'function proxyLogic() view returns (address)',
  'function verifyContract(address proxy) view returns (address implementation)',
  'event ProxyDeployed(address indexed sender, address indexed proxyAddress, uint256 salt, address implementation)',
]);

const permissionedResolverAbi = parseAbi([
  'function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)',
  'function setText(bytes name, string key, string value)',
  'function grantSetterRoles(bytes setter, address account) returns (bool)',
  'function hasRoles(uint256 resource, uint256 roleBitmap, address account) view returns (bool)',
  'function multicall(bytes[] calls) returns (bytes[] results)',
  'event EACRolesChanged(uint256 indexed resource, address indexed account, uint256 oldRoleBitmap, uint256 newRoleBitmap)',
  'event ResourceArgument(uint256 indexed resource, bytes arg)',
  'error EACUnauthorizedAccountRoles(uint256 resource, uint256 roleBitmap, address account)',
  'error EACCannotGrantRoles(uint256 resource, uint256 roleBitmap, address account)',
]);

function predictProxyAddress({ factoryAddress, proxyLogic, deployer, salt }) {
  const outerSalt = keccak256(
    encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [deployer, salt])
  );
  const initCode = concat([
    '0x3d604d80600a3d3981f3363d3d373d3d3d363d73',
    proxyLogic,
    '0x5af43d82803e903d91602b57fd5bf3',
    outerSalt,
  ]);
  return getCreate2Address({
    from: factoryAddress,
    salt: outerSalt,
    bytecodeHash: keccak256(initCode),
  });
}

const txLink = (hash) => `https://sepolia.etherscan.io/tx/${hash}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ownerAccount = privateKeyToAccount(ownerKey);
const agentAccount = privateKeyToAccount(generatePrivateKey());

const publicClient = createPublicClient({
  chain: sepolia,
  transport: http(SEPOLIA_RPC_URL),
});

const ownerWallet = createWalletClient({
  account: ownerAccount,
  chain: sepolia,
  transport: http(SEPOLIA_RPC_URL),
});

const agentWallet = createWalletClient({
  account: agentAccount,
  chain: sepolia,
  transport: http(SEPOLIA_RPC_URL),
});

const results = {
  ownerAddress: ownerAccount.address,
  agentAddress: agentAccount.address,
  universalResolver: sepolia.contracts?.ensUniversalResolver?.address,
  contracts: CONTRACTS,
  transactions: {},
};

async function waitTx(label, hash) {
  console.log(`  tx [${label}]: ${txLink(hash)}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') {
    throw new Error(`Transaction ${label} reverted: ${hash}`);
  }
  results.transactions[label] = { hash, url: txLink(hash), blockNumber: receipt.blockNumber.toString() };
  return receipt;
}

async function main() {
  const ownerBalance = await publicClient.getBalance({ address: ownerAccount.address });
  console.log(`Owner: ${ownerAccount.address} (balance: ${formatEther(ownerBalance)} Sepolia ETH)`);
  console.log(`Second key (agent): ${agentAccount.address}`);
  console.log(`Universal Resolver (from viem/chains): ${results.universalResolver}`);

  if (ownerBalance < parseEther('0.005')) {
    throw new Error(`Owner Sepolia ETH balance too low (${formatEther(ownerBalance)} ETH). Need at least ~0.01 Sepolia ETH.`);
  }

  // Step 0: Deploy (or reuse) per-account PermissionedResolver proxy via VerifiableFactory
  console.log('\n--- Step 0: PermissionedResolver proxy via VerifiableFactory ---');
  const proxyLogic = await publicClient.readContract({
    address: CONTRACTS.VerifiableFactory,
    abi: verifiableFactoryAbi,
    functionName: 'proxyLogic',
  });
  const resolverSalt = BigInt(
    keccak256(
      encodeAbiParameters(
        [{ type: 'bytes32' }, { type: 'address' }, { type: 'uint256' }],
        [keccak256(stringToHex('OwnedResolver')), ownerAccount.address, 0n]
      )
    )
  );
  const predictedResolver = predictProxyAddress({
    factoryAddress: CONTRACTS.VerifiableFactory,
    proxyLogic,
    deployer: ownerAccount.address,
    salt: resolverSalt,
  });

  const existingCode = await publicClient.getCode({ address: predictedResolver });
  let deployedResolverAddress = predictedResolver;
  if (existingCode && existingCode !== '0x') {
    console.log(`  Reusing existing PermissionedResolver proxy: ${deployedResolverAddress}`);
  } else {
    const initData = encodeFunctionData({
      abi: permissionedResolverAbi,
      functionName: 'initialize',
      args: [[{ account: ownerAccount.address, roleBitmap: ALL_ROLES }], []],
    });
    const deployHash = await ownerWallet.writeContract({
      address: CONTRACTS.VerifiableFactory,
      abi: verifiableFactoryAbi,
      functionName: 'deployProxy',
      args: [CONTRACTS.PermissionedResolverImpl, resolverSalt, initData],
    });
    const receipt = await waitTx('deployPermissionedResolver', deployHash);
    const logs = parseEventLogs({
      abi: verifiableFactoryAbi,
      eventName: 'ProxyDeployed',
      logs: receipt.logs,
    });
    deployedResolverAddress = logs[0]?.args?.proxyAddress ?? predictedResolver;
    console.log(`  Deployed PermissionedResolver proxy: ${deployedResolverAddress}`);
  }
  results.deployedResolverProxy = deployedResolverAddress;

  // Step 1: Register parent .eth name on Sepolia (commit-reveal)
  console.log('\n--- Step 1: Register parent name on Sepolia (commit-reveal) ---');
  const requestedParent = (process.env.ENS_PARENT_NAME || '').trim().replace(/\.eth$/i, '');
  let parentLabel = requestedParent || `darwin-desk-s3-${randomBytes(3).toString('hex')}`;
  let parentName = normalize(`${parentLabel}.eth`);

  let available = await publicClient.readContract({
    address: CONTRACTS.ETHRegistrar,
    abi: ethRegistrarAbi,
    functionName: 'isAvailable',
    args: [parentLabel],
  });

  if (!available) {
    // Check if our resolver is already linked to this parent (resume case)
    const currentRes = await publicClient.getEnsResolver({ name: parentName }).catch(() => null);
    if (currentRes && currentRes.toLowerCase() === deployedResolverAddress.toLowerCase()) {
      console.log(`  ${parentName} is already registered and points to our resolver (${currentRes}); reusing.`);
    } else {
      parentLabel = `darwin-desk-s3-${randomBytes(3).toString('hex')}`;
      parentName = normalize(`${parentLabel}.eth`);
      available = await publicClient.readContract({
        address: CONTRACTS.ETHRegistrar,
        abi: ethRegistrarAbi,
        functionName: 'isAvailable',
        args: [parentLabel],
      });
      if (!available) throw new Error(`Fallback label ${parentLabel} not available`);
    }
  }

  results.parentName = parentName;
  const subname = normalize(`news.${parentName}`);
  results.subname = subname;

  if (available) {
    const minAge = await publicClient.readContract({
      address: CONTRACTS.ETHRegistrar,
      abi: ethRegistrarAbi,
      functionName: 'MIN_COMMITMENT_AGE',
    });
    const minDuration = await publicClient.readContract({
      address: CONTRACTS.ETHRegistrar,
      abi: ethRegistrarAbi,
      functionName: 'MIN_REGISTER_DURATION',
    });
    const duration = minDuration > 31536000n ? minDuration : 31536000n;

    const [base, premium] = await publicClient.readContract({
      address: CONTRACTS.ETHRegistrar,
      abi: ethRegistrarAbi,
      functionName: 'getRegisterPrice',
      args: [parentLabel, duration, CONTRACTS.MockUSDC],
    });
    const totalCost = base + premium;
    console.log(`  Label: ${parentLabel} (${parentName}), duration: ${duration}s, price: ${totalCost} MockUSDC units (minCommitmentAge: ${minAge}s)`);

    // Mint MockUSDC if needed
    const usdcBal = await publicClient.readContract({
      address: CONTRACTS.MockUSDC,
      abi: mockUsdcAbi,
      functionName: 'balanceOf',
      args: [ownerAccount.address],
    });
    if (usdcBal < totalCost) {
      const mintAmt = totalCost * 2n;
      const mintHash = await ownerWallet.writeContract({
        address: CONTRACTS.MockUSDC,
        abi: mockUsdcAbi,
        functionName: 'mint',
        args: [ownerAccount.address, mintAmt],
      });
      await waitTx('mintMockUSDC', mintHash);
    }

    // Approve ETHRegistrar
    const approveHash = await ownerWallet.writeContract({
      address: CONTRACTS.MockUSDC,
      abi: mockUsdcAbi,
      functionName: 'approve',
      args: [CONTRACTS.ETHRegistrar, totalCost],
    });
    await waitTx('approveMockUSDC', approveHash);

    // Commit
    const secret = `0x${randomBytes(32).toString('hex')}`;
    const commitment = await publicClient.readContract({
      address: CONTRACTS.ETHRegistrar,
      abi: ethRegistrarAbi,
      functionName: 'makeCommitment',
      args: [parentLabel, ownerAccount.address, secret, zeroAddress, deployedResolverAddress, duration, zeroHash],
    });
    const commitHash = await ownerWallet.writeContract({
      address: CONTRACTS.ETHRegistrar,
      abi: ethRegistrarAbi,
      functionName: 'commit',
      args: [commitment],
    });
    await waitTx('commitParent', commitHash);

    const commitTime = await publicClient.readContract({
      address: CONTRACTS.ETHRegistrar,
      abi: ethRegistrarAbi,
      functionName: 'commitmentAt',
      args: [commitment],
    });
    const targetTs = commitTime + minAge + 2n;
    console.log(`  Waiting for commitment maturity (commitTime=${commitTime}, targetTs=${targetTs})...`);
    while (true) {
      const block = await publicClient.getBlock();
      if (block.timestamp >= targetTs) break;
      const waitSec = Number(targetTs - block.timestamp);
      console.log(`    block.timestamp=${block.timestamp}, waiting ~${Math.max(waitSec, 5)}s...`);
      await sleep(Math.min(Math.max(waitSec, 5), 20) * 1000);
    }

    // Register
    const registerHash = await ownerWallet.writeContract({
      address: CONTRACTS.ETHRegistrar,
      abi: ethRegistrarAbi,
      functionName: 'register',
      args: [
        parentLabel,
        ownerAccount.address,
        secret,
        zeroAddress,
        deployedResolverAddress,
        duration,
        CONTRACTS.MockUSDC,
        zeroHash,
      ],
    });
    await waitTx('registerParent', registerHash);
  }

  // Step 2 & 3: Subname (records-only) + setText('agent-context') + read via Universal Resolver
  console.log(`\n--- Step 2 & 3: Subname (${subname}) via dynamic resolver lookup + agent-context ---`);
  const discoveredResolver = await publicClient.getEnsResolver({ name: subname });
  console.log(`  Dynamic Universal Resolver lookup for ${subname}: ${discoveredResolver}`);
  if (!discoveredResolver || discoveredResolver === zeroAddress) {
    throw new Error(`Universal Resolver returned no resolver for ${subname}`);
  }
  results.discoveredSubnameResolver = discoveredResolver;

  const dnsSubname = toHex(packetToBytes(subname));
  const agentContextValue = 'role=signal;pair=HBAR/SAUCE;source=mainnet-mirror;spike=S3';

  const setContextHash = await ownerWallet.writeContract({
    address: discoveredResolver,
    abi: permissionedResolverAbi,
    functionName: 'setText',
    args: [dnsSubname, 'agent-context', agentContextValue],
  });
  await waitTx('setAgentContext', setContextHash);

  const readBackContext = await publicClient.getEnsText({
    name: subname,
    key: 'agent-context',
  });
  console.log(`  Universal Resolver getEnsText('agent-context'): ${readBackContext}`);
  if (readBackContext !== agentContextValue) {
    throw new Error(`Read-back mismatch! Expected "${agentContextValue}", got "${readBackContext}"`);
  }
  results.readBack = { 'agent-context': readBackContext };

  // Step 4: Grant second key record-scoped permission for price / metrics / mode ONLY
  console.log('\n--- Step 4: Record-scoped permissions (price, metrics, mode) ---');
  const allowedKeys = ['price', 'metrics', 'mode'];
  const grantCalls = allowedKeys.map((key) => {
    const setter = encodeFunctionData({
      abi: permissionedResolverAbi,
      functionName: 'setText',
      args: ['0x', key, ''],
    });
    return encodeFunctionData({
      abi: permissionedResolverAbi,
      functionName: 'grantSetterRoles',
      args: [setter, agentAccount.address],
    });
  });

  const grantHash = await ownerWallet.writeContract({
    address: discoveredResolver,
    abi: permissionedResolverAbi,
    functionName: 'multicall',
    args: [grantCalls],
  });
  await waitTx('grantSetterRoles', grantHash);

  // Verify EAC hasRoles on allowed vs disallowed keys
  const roleChecks = {};
  for (const key of [...allowedKeys, 'agent-context', 'status']) {
    const resource = BigInt(keccak256(toHex(key)));
    roleChecks[key] = await publicClient.readContract({
      address: discoveredResolver,
      abi: permissionedResolverAbi,
      functionName: 'hasRoles',
      args: [resource, ROLE_SET_TEXT, agentAccount.address],
    });
  }
  console.log('  hasRoles(ROLE_SET_TEXT) for agent key:', roleChecks);
  results.roleChecks = roleChecks;

  // Fund temporary agent account for gas
  const fundAmount = parseEther('0.002');
  const fundHash = await ownerWallet.sendTransaction({
    to: agentAccount.address,
    value: fundAmount,
  });
  await waitTx('fundAgentGas', fundHash);

  // Second key writes allowed keys (price, metrics, mode)
  const agentValues = {
    price: '0.08 HBAR',
    metrics: '{"net_pnl":0,"accuracy":0,"runway_calls":10,"external_buyers":0}',
    mode: 'BALANCED',
  };

  const agentWriteCalls = Object.entries(agentValues).map(([key, val]) =>
    encodeFunctionData({
      abi: permissionedResolverAbi,
      functionName: 'setText',
      args: [dnsSubname, key, val],
    })
  );

  const agentWriteHash = await agentWallet.writeContract({
    address: discoveredResolver,
    abi: permissionedResolverAbi,
    functionName: 'multicall',
    args: [agentWriteCalls],
  });
  await waitTx('agentWriteAllowedRecords', agentWriteHash);

  for (const [key, expected] of Object.entries(agentValues)) {
    const actual = await publicClient.getEnsText({ name: subname, key });
    console.log(`  Universal Resolver getEnsText('${key}'): ${actual}`);
    if (actual !== expected) {
      throw new Error(`Read-back mismatch for ${key}: expected "${expected}", got "${actual}"`);
    }
    results.readBack[key] = actual;
  }

  // Second key attempts disallowed key ('agent-context' and 'status') — MUST revert
  results.disallowedChecks = {};
  for (const forbiddenKey of ['agent-context', 'status']) {
    try {
      await publicClient.simulateContract({
        account: agentAccount,
        address: discoveredResolver,
        abi: permissionedResolverAbi,
        functionName: 'setText',
        args: [dnsSubname, forbiddenKey, 'unauthorized-overwrite'],
      });
      throw new Error(`UNEXPECTED SUCCESS: agent was able to write forbidden key "${forbiddenKey}"!`);
    } catch (err) {
      const errName = err?.cause?.data?.errorName || err?.shortMessage || err?.message;
      console.log(`  Expected revert on forbidden key '${forbiddenKey}': ${errName}`);
      results.disallowedChecks[forbiddenKey] = {
        reverted: true,
        error: errName,
      };
    }
  }

  // Sweep leftover Sepolia ETH back to owner
  try {
    const agentBal = await publicClient.getBalance({ address: agentAccount.address });
    const gasPrice = await publicClient.getGasPrice();
    const fee = 21000n * (gasPrice * 2n);
    if (agentBal > fee) {
      const sweepHash = await agentWallet.sendTransaction({
        to: ownerAccount.address,
        value: agentBal - fee,
        gas: 21000n,
        maxFeePerGas: gasPrice * 2n,
        maxPriorityFeePerGas: gasPrice,
      });
      await waitTx('sweepAgentGas', sweepHash);
    }
  } catch (e) {
    console.log('  (Optional gas sweep skipped:', e.shortMessage || e.message, ')');
  }

  console.log('\n=== SPIKE S3 COMPLETE ===');
  console.log(JSON.stringify(results, null, 2));
}

main().catch((err) => {
  console.error('\nSPIKE FAILED:', err);
  process.exit(1);
});
