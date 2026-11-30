import type { IAgentRuntime, Memory } from '@elizaos/core';
import { createPublicClient, createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { SodaxClient } from './client';
import { DEFAULT_SLIPPAGE_BPS, DEFAULT_SOURCE_CHAIN, MAX_CHAT_SLIPPAGE_BPS, SODAX_SOURCE_CHAINS } from './constants';
import type { SodaxWallet } from './types';
import { parseSlippageBps, resolveChainKey } from './validation';

function setting(runtime: IAgentRuntime, key: string): string | undefined {
  const value = runtime.getSetting(key);
  if (value === null || value === undefined) return undefined;
  const text = String(value).trim();
  return text === '' ? undefined : text;
}

/** SODAX API client configured from `SODAX_API_URL` and `SODAX_API_KEY`. */
export function getSodaxClient(runtime: IAgentRuntime): SodaxClient {
  return new SodaxClient({
    baseUrl: setting(runtime, 'SODAX_API_URL'),
    apiKey: setting(runtime, 'SODAX_API_KEY'),
  });
}

/** Network trades start from when the message names none: `SODAX_SOURCE_CHAIN`, or Base. */
export function getDefaultSourceChain(runtime: IAgentRuntime): string {
  return resolveChainKey(setting(runtime, 'SODAX_SOURCE_CHAIN')) ?? DEFAULT_SOURCE_CHAIN;
}

/** Sonic RPC used to read the wallet's SODAX hub wallet: `SODAX_RPC_URL_SONIC`, else the public Sonic RPC. */
export function getSonicRpcUrl(runtime: IAgentRuntime): string | undefined {
  return setting(runtime, 'SODAX_RPC_URL_SONIC');
}

/** Maximum slippage from `SODAX_SLIPPAGE_BPS`, 100 (1%) by default. */
export function getDefaultSlippageBps(runtime: IAgentRuntime): number {
  return parseSlippageBps(setting(runtime, 'SODAX_SLIPPAGE_BPS'), DEFAULT_SLIPPAGE_BPS);
}

/** The agent's EVM private key: `SODAX_EVM_PRIVATE_KEY`, falling back to `EVM_PRIVATE_KEY`. */
export function getPrivateKey(runtime: IAgentRuntime): `0x${string}` | undefined {
  const key = setting(runtime, 'SODAX_EVM_PRIVATE_KEY') ?? setting(runtime, 'EVM_PRIVATE_KEY');
  return key && /^0x[a-fA-F0-9]{64}$/.test(key) ? (key as `0x${string}`) : undefined;
}

/** Highest slippage a chat message may ask for: 5%, or the configured default if higher. */
export function getMaxChatSlippageBps(runtime: IAgentRuntime): number {
  return Math.max(MAX_CHAT_SLIPPAGE_BPS, getDefaultSlippageBps(runtime));
}

/**
 * Whether the sender of the message may trade. Trading is denied by default: a valid private key
 * must be configured, and either `SODAX_TRADE_ALLOWED_ENTITIES` lists the sender's entity ID or
 * `SODAX_TRADE_ALLOW_ANYONE` is `true`.
 */
export function canTrade(runtime: IAgentRuntime, message: Memory): boolean {
  if (getPrivateKey(runtime) === undefined) return false;
  const allowed = setting(runtime, 'SODAX_TRADE_ALLOWED_ENTITIES');
  if (allowed) {
    return allowed
      .split(',')
      .map((id) => id.trim())
      .filter((id) => id !== '')
      .includes(String(message.entityId));
  }
  return setting(runtime, 'SODAX_TRADE_ALLOW_ANYONE')?.toLowerCase() === 'true';
}

/**
 * The agent wallet on a source network, signing with viem. The RPC is
 * `SODAX_RPC_URL_<CHAIN>` (e.g. `SODAX_RPC_URL_BASE`), else the network's public RPC.
 */
export function createSodaxWallet(runtime: IAgentRuntime, chainKey: string): SodaxWallet {
  const privateKey = getPrivateKey(runtime);
  if (!privateKey) {
    throw new Error('Set SODAX_EVM_PRIVATE_KEY (or EVM_PRIVATE_KEY) to a 0x-prefixed private key to trade');
  }
  const chain = SODAX_SOURCE_CHAINS[chainKey];

  const suffix = chainKey.split('.').pop()!.toUpperCase();
  const transport = http(setting(runtime, `SODAX_RPC_URL_${suffix}`));
  const account = privateKeyToAccount(privateKey);
  const walletClient = createWalletClient({ account, chain, transport });
  const publicClient = createPublicClient({ chain, transport });

  return {
    address: account.address,
    sendTransaction: (tx) => walletClient.sendTransaction({ ...tx, account, chain }),
    waitForReceipt: async (hash) => {
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      return { success: receipt.status === 'success' };
    },
  };
}
