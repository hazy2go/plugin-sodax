import { vi } from 'vitest';
import type { SodaxToken } from '../types';

export const WALLET = '0x1111111111111111111111111111111111111111';
export const ROUTER = '0x2222222222222222222222222222222222222222';
export const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
export const ARB_USDC = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';
export const SOL_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const TX_HASH = `0x${'ab'.repeat(32)}` as const;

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

type Route = (call: Call) => { status?: number; body: unknown } | undefined;

/** Stubs global fetch with a router over the SODAX API paths and records every call. */
export function mockSodaxApi(overrides: Route = () => undefined) {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = url.replace('https://api.sodax.com/v1/swaps', '');
    const call: Call = {
      method: init.method ?? 'GET',
      path,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      headers: (init.headers ?? {}) as Record<string, string>,
    };
    calls.push(call);
    const reply = overrides(call) ?? defaultRoute(call);
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

function defaultRoute(call: Call): { status?: number; body: unknown } {
  const route = call.path.split('?')[0];
  if (route === '/tokens') return { body: TOKENS };
  if (route.startsWith('/tokens/')) {
    return { body: TOKENS[decodeURIComponent(route.slice('/tokens/'.length))] ?? [] };
  }
  if (route === '/quote') return { body: { quotedAmount: '9993557' } };
  if (route === '/deadline') return { body: { deadline: '1764500000' } };
  if (route === '/intents') {
    const native = call.body?.inputToken === '0x0000000000000000000000000000000000000000';
    return {
      body: {
        tx: { from: WALLET, to: ROUTER, value: native ? String(call.body?.inputAmount) : '0', data: '0xdeadbeef' },
        intent: { ...call.body, intentId: '1', creator: WALLET },
        relayData: { payload: '0xpayload' },
      },
    };
  }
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
