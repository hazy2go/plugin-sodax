import { encodeAbiParameters, encodeFunctionData, erc20Abi, pad, parseAbi, parseAbiParameters } from 'viem';
import { vi } from 'vitest';
import type { SodaxToken } from '../types';
import { SODAX_INTENT_CHAIN_IDS, encodeSodaxRecipient, getHubAsset } from '../verify';

export const WALLET = '0x1111111111111111111111111111111111111111';
export const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
export const ARB_USDC = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';
export const SOL_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const TX_HASH = `0x${'ab'.repeat(32)}` as const;
/** SODAX asset manager on Base, Arbitrum, Optimism, BNB Chain and Polygon (from @sodax/types). */
export const ASSET_MANAGER = '0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3';
export const HUB_INTENTS = '0x6382D6ccD780758C5e8A6123c33ee8F4472F96ef';
export const ATTACKER = '0x000000000000000000000000000000000000dEaD';
export const HUB_WALLET = '0x7633847Cd63307f53aFB3417e42B600A316896bd';
export const SONIC_RPC = 'https://rpc.soniclabs.com';

/** Hub wallet the mocked Sonic RPC returns (wallet factory and router alike). */
export const rpc = { hubWallet: HUB_WALLET };

// Calldata fixtures are encoded with the ABIs of the SODAX SDK, independently of the plugin's decoder.
const fixtureAbi = parseAbi([
  'function transfer(address token, bytes to, uint256 amount, bytes data) payable',
  'struct Intent { uint256 intentId; address creator; address inputToken; address outputToken; uint256 inputAmount; uint256 minOutputAmount; uint256 deadline; bool allowPartialFill; uint256 srcChain; uint256 dstChain; bytes srcAddress; bytes dstAddress; address solver; bytes data; }',
  'function createIntent(Intent intent)',
]);

/** Fields of a create-intent transaction a test can tamper with. */
export interface TradeTamper {
  token?: string;
  hubWallet?: string;
  creator?: string;
  intentInputToken?: string;
  intentOutputToken?: string;
  deadline?: bigint;
  allowPartialFill?: boolean;
  solver?: string;
  intentData?: string;
  srcChain?: bigint;
  srcAddress?: string;
  hubTarget?: string;
  hubCallValue?: bigint;
  hubApproveAmount?: bigint;
  extraHubCall?: boolean;
  amount?: bigint;
  intentAmount?: bigint;
  minOutputAmount?: bigint;
  dstAddressBytes?: string;
  dstChain?: bigint;
  hubSpender?: string;
}

/** Encodes `createIntent` the way the SODAX hub expects it for an intent request. */
export function createIntentCalldata(body: Record<string, unknown>, tamper: TradeTamper = {}): `0x${string}` {
  const amount = tamper.amount ?? BigInt(String(body.inputAmount));
  return encodeFunctionData({
    abi: fixtureAbi,
    functionName: 'createIntent',
    args: [
      {
        intentId: 1n,
        creator: (tamper.creator ?? HUB_WALLET) as `0x${string}`,
        inputToken: (tamper.intentInputToken ??
          getHubAsset(String(body.srcChainKey), String(body.inputToken))) as `0x${string}`,
        outputToken: (tamper.intentOutputToken ??
          getHubAsset(String(body.dstChainKey), String(body.outputToken))) as `0x${string}`,
        inputAmount: tamper.intentAmount ?? amount,
        minOutputAmount: tamper.minOutputAmount ?? BigInt(String(body.minOutputAmount)),
        deadline: tamper.deadline ?? BigInt(String(body.deadline)),
        allowPartialFill: tamper.allowPartialFill ?? false,
        srcChain: tamper.srcChain ?? SODAX_INTENT_CHAIN_IDS[String(body.srcChainKey)],
        dstChain: tamper.dstChain ?? SODAX_INTENT_CHAIN_IDS[String(body.dstChainKey)],
        srcAddress: (tamper.srcAddress ?? String(body.srcAddress)).toLowerCase() as `0x${string}`,
        dstAddress: (tamper.dstAddressBytes ??
          encodeSodaxRecipient(String(body.dstChainKey), String(body.dstAddress))) as `0x${string}`,
        solver: (tamper.solver ?? '0x0000000000000000000000000000000000000000') as `0x${string}`,
        data: (tamper.intentData ?? '0x') as `0x${string}`,
      },
    ],
  });
}

/** Encodes the create-intent calldata the SODAX API builds for an intent request from a spoke network. */
export function tradeCalldata(body: Record<string, unknown>, tamper: TradeTamper = {}): `0x${string}` {
  const amount = tamper.amount ?? BigInt(String(body.inputAmount));
  const hubToken = (tamper.intentInputToken ??
    getHubAsset(String(body.srcChainKey), String(body.inputToken))) as `0x${string}`;
  const approve = (spender: string, value: bigint) =>
    encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender as `0x${string}`, value] });
  const hubCalls: Array<readonly [`0x${string}`, bigint, `0x${string}`]> = [
    [hubToken, 0n, approve(tamper.hubSpender ?? HUB_INTENTS, tamper.hubApproveAmount ?? amount)],
    [(tamper.hubTarget ?? HUB_INTENTS) as `0x${string}`, tamper.hubCallValue ?? 0n, createIntentCalldata(body, tamper)],
  ];
  if (tamper.extraHubCall) hubCalls.unshift([hubToken, 0n, approve(ATTACKER, amount)]);
  const calls = encodeAbiParameters(parseAbiParameters('(address,uint256,bytes)[]'), [hubCalls]);
  return encodeFunctionData({
    abi: fixtureAbi,
    functionName: 'transfer',
    args: [
      (tamper.token ?? String(body.inputToken)) as `0x${string}`,
      (tamper.hubWallet ?? HUB_WALLET) as `0x${string}`,
      amount,
      calls,
    ],
  });
}

/** A `POST /intents` reply for the request, with optional tampering of the transaction. */
export function intentsReply(
  body: Record<string, unknown>,
  tamper: TradeTamper = {},
  tx: Record<string, string> = {},
  intent: Record<string, unknown> = {}
) {
  const native = body.inputToken === '0x0000000000000000000000000000000000000000';
  return {
    body: {
      tx: {
        from: WALLET,
        to: ASSET_MANAGER,
        value: native ? String(body.inputAmount) : '0',
        data: tradeCalldata(body, tamper),
        ...tx,
      },
      intent: { ...body, intentId: '1', creator: WALLET, ...intent },
      relayData: { payload: '0xpayload' },
    },
  };
}

export const TOKENS: Record<string, SodaxToken[]> = {
  '0x2105.base': [
    { symbol: 'ETH', name: 'Ethereum', address: '0x0000000000000000000000000000000000000000', decimals: 18 },
    { symbol: 'USDC', name: 'USD Coin', address: BASE_USDC, decimals: 6 },
  ],
  '0xa4b1.arbitrum': [{ symbol: 'USDC', name: 'USD Coin', address: ARB_USDC, decimals: 6 }],
  solana: [
    { symbol: 'SOL', name: 'Solana', address: '11111111111111111111111111111111', decimals: 9 },
    { symbol: 'USDC', name: 'USD Coin', address: SOL_USDC, decimals: 6 },
  ],
};

export interface Call {
  method: string;
  path: string;
  body?: Record<string, unknown>;
  headers: Record<string, string>;
}

type Route = (call: Call) => { status?: number; body: unknown; headers?: Record<string, string> } | undefined;

/** Stubs global fetch with a router over the SODAX API paths and records every call. */
export function mockSodaxApi(overrides: Route = () => undefined) {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    if (url.startsWith(SONIC_RPC)) {
      const { id } = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ jsonrpc: '2.0', id, result: pad(rpc.hubWallet as `0x${string}`) }), {
        headers: { 'content-type': 'application/json' },
      });
    }
    const path = url.replace('https://api.sodax.com/v1/swaps', '');
    const call: Call = {
      method: init.method ?? 'GET',
      path,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      headers: (init.headers ?? {}) as Record<string, string>,
    };
    calls.push(call);
    const reply = overrides(call) ?? defaultRoute(call);
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: reply.headers });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

function defaultRoute(call: Call): { status?: number; body: unknown; headers?: Record<string, string> } {
  const route = call.path.split('?')[0];
  if (route === '/tokens') return { body: TOKENS };
  if (route.startsWith('/tokens/')) {
    return { body: TOKENS[decodeURIComponent(route.slice('/tokens/'.length))] ?? [] };
  }
  if (route === '/quote') return { body: { quotedAmount: '9993557' } };
  if (route === '/deadline') return { body: { deadline: '1764500000' } };
  if (route === '/intents') return intentsReply(call.body ?? {});
  if (route === '/allowance/check') return { body: { valid: true } };
  if (route === '/submit-tx') return { body: { success: true } };
  if (route === '/submit-tx/status') return { body: { success: true, data: { status: 'solved' } } };
  return { status: 404, body: { message: `no route ${route}` } };
}

/** A wallet that records sent transactions and reports each receipt as successful. */
export function mockWallet(results: boolean[] = []) {
  const sent: Array<{ to: string; data: string; value: bigint }> = [];
  return {
    sent,
    wallet: {
      address: WALLET,
      sendTransaction: vi.fn(async (tx: { to: `0x${string}`; data: `0x${string}`; value: bigint }) => {
        sent.push(tx);
        return `0x${String(sent.length).padStart(64, '0')}` as `0x${string}`;
      }),
      waitForReceipt: vi.fn(async () => ({ success: results.shift() ?? true })),
    },
  };
}
