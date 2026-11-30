import { encodeFunctionData, erc20Abi } from 'viem';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SodaxClient } from '../client';
import { listTokens, quote, trade, tradeStatus } from '../sodax';
import {
  ARB_USDC,
  ASSET_MANAGER,
  ATTACKER,
  BASE_USDC,
  SOL_USDC,
  TX_HASH,
  WALLET,
  HUB_INTENTS,
  HUB_WALLET,
  SONIC_RPC,
  createIntentCalldata,
  intentsReply,
  rpc,
  mockSodaxApi,
  mockWallet,
  tradeCalldata,
  type TradeTamper,
} from './helpers';

const client = () => new SodaxClient({ retryDelayMs: 0 });
const approval = (amount: bigint, spender = ASSET_MANAGER) => ({
  from: WALLET,
  to: BASE_USDC,
  value: '0',
  data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender as `0x${string}`, amount] }),
});
const usdcToArbitrum = {
  sourceChainKey: '0x2105.base',
  destinationChainKey: '0xa4b1.arbitrum',
  inputToken: 'USDC',
  outputToken: 'USDC',
  amount: '10',
};

afterEach(() => {
  vi.unstubAllGlobals();
  rpc.hubWallet = HUB_WALLET;
});

describe('SodaxClient', () => {
  it('sends the API key header when configured and none otherwise', async () => {
    const { calls } = mockSodaxApi();
    await new SodaxClient({ apiKey: 'k' }).getTokens('solana');
    await client().getTokens('solana');
    expect(calls[0].headers['x-api-key']).toBe('k');
    expect(calls[1].headers['x-api-key']).toBeUndefined();
  });

  it('surfaces API errors with the route and message', async () => {
    mockSodaxApi(() => ({ status: 400, body: { message: 'bad amount' } }));
    await expect(client().getQuote({} as never)).rejects.toThrow('SODAX API /quote returned 400: bad amount');
  });

  it('rejects a quote without an amount', async () => {
    mockSodaxApi((call) => (call.path === '/quote' ? { body: {} } : undefined));
    await expect(client().getQuote({} as never)).rejects.toThrow(/no quoted amount/);
  });
});

describe('listTokens', () => {
  it('lists one network', async () => {
    mockSodaxApi();
    const result = await listTokens(client(), 'solana');
    expect(result.text).toContain('SODAX supports 2 tokens on solana');
    expect(result.text).toContain(SOL_USDC);
  });

  it('lists every network with all', async () => {
    mockSodaxApi();
    const result = await listTokens(client(), 'all');
    expect(result.data.chains).toEqual(['0x2105.base', '0xa4b1.arbitrum', 'solana']);
  });

  it('rejects an unknown network', async () => {
    mockSodaxApi();
    await expect(listTokens(client(), 'nowhere')).rejects.toThrow(/no tokens on nowhere/);
  });
});

describe('quote', () => {
  it('quotes a cross-network trade in whole units', async () => {
    const { calls } = mockSodaxApi();
    const result = await quote(client(), usdcToArbitrum);
    expect(calls.find((call) => call.path === '/quote')?.body).toEqual({
      tokenSrc: BASE_USDC,
      tokenSrcChainKey: '0x2105.base',
      tokenDst: ARB_USDC,
      tokenDstChainKey: '0xa4b1.arbitrum',
      amount: '10000000',
      quoteType: 'exact_input',
    });
    expect(result.text).toContain('10 USDC on 0x2105.base -> 9.993557 USDC on 0xa4b1.arbitrum');
    expect(calls.some((call) => call.path === '/intents')).toBe(false);
  });

  it('refuses to start from a non-EVM network', async () => {
    mockSodaxApi();
    await expect(quote(client(), { ...usdcToArbitrum, sourceChainKey: 'solana' })).rejects.toThrow(
      /can only start from/
    );
  });
});

describe('trade', () => {
  it('runs the full flow when the allowance is already enough', async () => {
    const { calls } = mockSodaxApi();
    const { wallet, sent } = mockWallet();
    const result = await trade(client(), wallet, { ...usdcToArbitrum, slippageBps: 100 });

    const intent = calls.find((call) => call.path === '/intents')?.body;
    expect(intent).toMatchObject({
      inputAmount: '10000000',
      minOutputAmount: '9893621',
      deadline: '1764500000',
      srcAddress: WALLET,
      dstAddress: WALLET,
      allowPartialFill: false,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({ to: ASSET_MANAGER, data: tradeCalldata(intent!), value: 0n });
    expect(calls.find((call) => call.path === '/submit-tx')?.body).toEqual({
      txHash: `0x${'1'.padStart(64, '0')}`,
      srcChainKey: '0x2105.base',
      walletAddress: WALLET,
      intent: expect.objectContaining({ intentId: '1', inputAmount: '10000000' }),
      relayData: '0xpayload',
    });
    expect(result.text).toContain('minimum 9.893621');
  });

  it('sends a checked reset and approval before the trade when the allowance is too low', async () => {
    mockSodaxApi((call) => {
      if (call.path === '/allowance/check') return { body: { valid: false } };
      if (call.path === '/approve') return { body: { resetTx: approval(0n), tx: approval(10_000_000n) } };
      return undefined;
    });
    const { wallet, sent } = mockWallet();
    await trade(client(), wallet, { ...usdcToArbitrum, slippageBps: 100 });
    expect(sent.map((tx) => tx.to)).toEqual([BASE_USDC, BASE_USDC, ASSET_MANAGER]);
  });

  it('refuses an approval to an unexpected spender and sends nothing', async () => {
    mockSodaxApi((call) => {
      if (call.path === '/allowance/check') return { body: { valid: false } };
      if (call.path === '/approve') return { body: { tx: approval(10_000_000n, WALLET) } };
      return undefined;
    });
    const { wallet, sent } = mockWallet();
    await expect(trade(client(), wallet, { ...usdcToArbitrum, slippageBps: 100 })).rejects.toThrow(/spender/);
    expect(sent).toHaveLength(0);
  });

  it('sends the native amount as value for a native input', async () => {
    mockSodaxApi();
    const { wallet, sent } = mockWallet();
    await trade(client(), wallet, {
      ...usdcToArbitrum,
      destinationChainKey: 'solana',
      inputToken: 'ETH',
      outputToken: 'SOL',
      amount: '0.01',
      destinationAddress: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM',
      slippageBps: 100,
    });
    expect(sent[0].value).toBe(10_000_000_000_000_000n);
  });

  it('refuses a trade transaction whose value does not match the input', async () => {
    mockSodaxApi((call) =>
      call.path === '/intents'
        ? {
            body: {
              tx: { from: WALLET, to: ASSET_MANAGER, value: '1', data: '0x1' },
              intent: {},
              relayData: { payload: '0x' },
            },
          }
        : undefined
    );
    const { wallet, sent } = mockWallet();
    await expect(trade(client(), wallet, { ...usdcToArbitrum, slippageBps: 100 })).rejects.toThrow(/does not match/);
    expect(sent).toHaveLength(0);
  });

  it('requires a recipient for non-EVM destinations', async () => {
    mockSodaxApi();
    const { wallet } = mockWallet();
    await expect(
      trade(client(), wallet, { ...usdcToArbitrum, destinationChainKey: 'solana', slippageBps: 100 })
    ).rejects.toThrow(/recipient address is required/);
  });

  it('stops and does not submit when the trade transaction reverts', async () => {
    const { calls } = mockSodaxApi();
    const { wallet } = mockWallet([false]);
    await expect(trade(client(), wallet, { ...usdcToArbitrum, slippageBps: 100 })).rejects.toThrow(/reverted/);
    expect(calls.some((call) => call.path === '/submit-tx')).toBe(false);
  });
});

describe('trade safety', () => {
  const params = { ...usdcToArbitrum, slippageBps: 100 };

  it('refuses an intent that does not match the request and sends nothing', async () => {
    mockSodaxApi((call) =>
      call.path === '/intents'
        ? {
            body: {
              tx: { from: WALLET, to: ASSET_MANAGER, value: '0', data: '0x1' },
              intent: { ...call.body, minOutputAmount: '1' },
              relayData: { payload: '0x' },
            },
          }
        : undefined
    );
    const { wallet, sent } = mockWallet();
    await expect(trade(client(), wallet, params)).rejects.toThrow(/minOutputAmount does not match/);
    expect(sent).toHaveLength(0);
  });

  it('refuses an intent with a different EVM recipient', async () => {
    mockSodaxApi((call) =>
      call.path === '/intents'
        ? {
            body: {
              tx: { from: WALLET, to: ASSET_MANAGER, value: '0', data: '0x1' },
              intent: { ...call.body, dstAddress: ATTACKER },
              relayData: { payload: '0x' },
            },
          }
        : undefined
    );
    const { wallet, sent } = mockWallet();
    await expect(trade(client(), wallet, params)).rejects.toThrow(/dstAddress does not match/);
    expect(sent).toHaveLength(0);
  });

  it('refuses malformed recipients before calling the API for an intent', async () => {
    const { calls } = mockSodaxApi();
    const { wallet } = mockWallet();
    await expect(trade(client(), wallet, { ...params, destinationAddress: '0x1234' })).rejects.toThrow(
      /not a valid recipient address on 0xa4b1.arbitrum/
    );
    await expect(
      trade(client(), wallet, { ...params, destinationChainKey: 'solana', destinationAddress: '0xabc' })
    ).rejects.toThrow(/not a valid recipient address on solana/);
    expect(calls).toHaveLength(0);
  });

  it('retries POST /submit-tx on 429 and 5xx', async () => {
    let failures = 2;
    const { calls } = mockSodaxApi((call) =>
      call.path === '/submit-tx' && failures-- > 0 ? { status: failures ? 429 : 503, body: {} } : undefined
    );
    const { wallet } = mockWallet();
    await trade(client(), wallet, params);
    expect(calls.filter((call) => call.path === '/submit-tx')).toHaveLength(3);
  });

  it('refuses an intent with a different solver', async () => {
    mockSodaxApi((call) =>
      call.path === '/intents'
        ? {
            body: {
              tx: { from: WALLET, to: ASSET_MANAGER, value: '0', data: '0x1' },
              intent: { ...call.body, solver: ATTACKER },
              relayData: { payload: '0x' },
            },
          }
        : undefined
    );
    const { wallet, sent } = mockWallet();
    await expect(trade(client(), wallet, params)).rejects.toThrow(/solver does not match/);
    expect(sent).toHaveLength(0);
  });

  it('waits for Retry-After on 429', async () => {
    let first = true;
    const { fetchMock } = mockSodaxApi();
    const route = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/submit-tx') && first) {
        first = false;
        return new Response('{}', { status: 429, headers: { 'retry-after': '0' } });
      }
      return route(url, init);
    });
    const { wallet } = mockWallet();
    // A 60 s backoff would time the test out; Retry-After: 0 must win.
    await expect(trade(new SodaxClient({ retryDelayMs: 60_000 }), wallet, params)).resolves.toMatchObject({
      values: { sodaxSourceChain: '0x2105.base', sodaxTradeStatus: 'submitted' },
    });
  });

  it('returns sent_not_relayed with the hash and body when the hand-off fails after broadcast, without retrying a 400', async () => {
    const { calls } = mockSodaxApi((call) =>
      call.path === '/submit-tx' ? { status: 400, body: { message: 'bad relay data' } } : undefined
    );
    const { wallet } = mockWallet();
    const result = await trade(client(), wallet, params);
    const hash = `0x${'1'.padStart(64, '0')}`;
    expect(result.success).toBe(false);
    expect(result.data).toMatchObject({ status: 'sent_not_relayed', txHash: hash });
    expect(result.data.submission).toMatchObject({ txHash: hash, relayData: '0xpayload' });
    expect(result.values).toMatchObject({ sodaxTradeStatus: 'sent_not_relayed', sodaxTxHash: hash });
    expect(result.text).toContain(`The SODAX trade transaction ${hash} was sent on 0x2105.base`);
    expect(result.text).toContain('bad relay data');
    expect(result.text).toContain('Do NOT call SODAX_TRADE again');
    expect(calls.filter((call) => call.path === '/submit-tx')).toHaveLength(1);
  });

  it('returns sent_not_relayed when the receipt cannot be read', async () => {
    const { calls } = mockSodaxApi();
    const { wallet } = mockWallet();
    wallet.waitForReceipt.mockRejectedValueOnce(new Error('timeout'));
    const result = await trade(client(), wallet, params);
    expect(result.data).toMatchObject({ status: 'sent_not_relayed', error: 'timeout' });
    expect(result.text).toContain('Do NOT call SODAX_TRADE again');
    expect(calls.some((call) => call.path === '/submit-tx')).toBe(false);
  });

  it('treats a 200 hand-off answer with success false as a failure and does not retry it', async () => {
    const { calls } = mockSodaxApi((call) =>
      call.path === '/submit-tx' ? { body: { success: false, message: 'rejected' } } : undefined
    );
    const { wallet } = mockWallet();
    const result = await trade(client(), wallet, params);
    expect(result.data).toMatchObject({ status: 'sent_not_relayed' });
    expect(result.text).toContain('rejected');
    expect(calls.filter((call) => call.path === '/submit-tx')).toHaveLength(1);
  });

  it('refuses a trade transaction to a contract that is not the SODAX asset manager', async () => {
    const { calls } = mockSodaxApi((call) =>
      call.path === '/intents' ? intentsReply(call.body ?? {}, {}, { to: ATTACKER }) : undefined
    );
    const { wallet, sent } = mockWallet();
    await expect(trade(client(), wallet, params)).rejects.toThrow(/not the SODAX contract/);
    expect(sent).toHaveLength(0);
    expect(calls.some((call) => call.path === '/approve')).toBe(false);
  });

  it('refuses an approval whose spender is not the allowlisted contract', async () => {
    mockSodaxApi((call) => {
      if (call.path === '/allowance/check') return { body: { valid: false } };
      if (call.path === '/approve') return { body: { tx: approval(10_000_000n, ATTACKER) } };
      return undefined;
    });
    const { wallet, sent } = mockWallet();
    await expect(trade(client(), wallet, params)).rejects.toThrow(/does not match the trade contract/);
    expect(sent).toHaveLength(0);
  });

  const tampered: Array<[string, TradeTamper, RegExp]> = [
    ['input amount', { amount: 1n, intentAmount: 10_000_000n }, /input amount/],
    ['intent input amount', { intentAmount: 1n }, /intent input amount/],
    ['recipient', { dstAddressBytes: ATTACKER.toLowerCase() }, /recipient/],
    ['input token', { token: ARB_USDC }, /input token/],
    ['minimum output', { minOutputAmount: 1n }, /minimum output amount/],
    ['destination network', { dstChain: 1n }, /destination network/],
    ['hub approval spender', { hubSpender: ATTACKER }, /hub approval/],
    ['hub wallet in the transfer', { hubWallet: ATTACKER }, /hub wallet/],
    ['hub wallet and intent creator together', { hubWallet: ATTACKER, creator: ATTACKER }, /hub wallet/],
    ['intent creator', { creator: ATTACKER }, /intent creator/],
    ['intent input token', { intentInputToken: ATTACKER }, /intent input token/],
    ['intent output token', { intentOutputToken: ATTACKER }, /intent output token/],
    ['deadline', { deadline: 1n }, /deadline/],
    ['partial fill flag', { allowPartialFill: true }, /partial fill/],
    ['solver', { solver: ATTACKER }, /solver/],
    ['intent data', { intentData: '0x1234' }, /intent data/],
    ['source network', { srcChain: 1n }, /source network/],
    ['sender', { srcAddress: ATTACKER }, /sender/],
    ['hub call target', { hubTarget: ATTACKER }, /hub intents call/],
    ['hub call value', { hubCallValue: 1n }, /hub intents call/],
    ['hub approval amount', { hubApproveAmount: 2n ** 255n }, /hub approval/],
    ['number of hub calls', { extraHubCall: true }, /hub calls/],
  ];
  for (const [name, tamper, error] of tampered) {
    it(`refuses trade calldata with a tampered ${name}`, async () => {
      mockSodaxApi((call) => (call.path === '/intents' ? intentsReply(call.body ?? {}, tamper) : undefined));
      const { wallet, sent } = mockWallet();
      await expect(trade(client(), wallet, params)).rejects.toThrow(error);
      expect(sent).toHaveLength(0);
    });
  }

  it('refuses a trade when the hub wallet read on Sonic differs from the calldata', async () => {
    mockSodaxApi();
    rpc.hubWallet = ATTACKER;
    const { wallet, sent } = mockWallet();
    await expect(trade(client(), wallet, params)).rejects.toThrow(/hub wallet/);
    expect(sent).toHaveLength(0);
  });

  it('reads the hub wallet from the Sonic wallet factory, or a configured Sonic RPC', async () => {
    const { fetchMock } = mockSodaxApi();
    const { wallet, sent } = mockWallet();
    await trade(client(), wallet, params);
    sent.length = 0;
    const call = fetchMock.mock.calls.find(([url]) => String(url).startsWith(SONIC_RPC));
    expect(JSON.parse(String(call?.[1]?.body)).params[0].to.toLowerCase()).toBe(
      '0xa0ed3047d358648f2c0583b415cffca571fdb544'
    );
    await expect(trade(client(), wallet, { ...params, sonicRpcUrl: 'https://sonic.example' })).rejects.toThrow();
    expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('https://sonic.example'))).toBe(true);
    expect(sent).toHaveLength(0);
  });

  it('trades from Sonic, where the transaction calls the hub intents contract with the router hub wallet', async () => {
    const SONIC_USDC = '0x29219dd400f2Bf60E5a23d13Be72B486D4038894';
    const ROUTER_WALLET = '0x421Cc9466f8FcbED49eC5865ae99dBee2EcA2CB2';
    rpc.hubWallet = ROUTER_WALLET;
    const { fetchMock } = mockSodaxApi((call) => {
      if (call.path === '/tokens/sonic') return { body: [{ symbol: 'USDC', decimals: 6, address: SONIC_USDC }] };
      if (call.path === '/intents') {
        const reply = intentsReply(call.body ?? {}, {}, { to: HUB_INTENTS });
        reply.body.tx.data = createIntentCalldata(call.body ?? {}, { creator: ROUTER_WALLET });
        return reply;
      }
      return undefined;
    });
    const { wallet, sent } = mockWallet();
    const result = await trade(client(), wallet, { ...params, sourceChainKey: 'sonic' });
    expect(result.data).toMatchObject({ status: 'submitted' });
    expect(sent[0].to).toBe(HUB_INTENTS);
    const call = fetchMock.mock.calls.find(([url]) => String(url).startsWith(SONIC_RPC));
    expect(JSON.parse(String(call?.[1]?.body)).params[0].to.toLowerCase()).toBe(
      '0xc67c3e55c665e78b25dc9829b3aa5af47d914733'
    );
  });

  it('refuses a Sonic trade whose intent is not created by the router hub wallet', async () => {
    const SONIC_USDC = '0x29219dd400f2Bf60E5a23d13Be72B486D4038894';
    rpc.hubWallet = '0x421Cc9466f8FcbED49eC5865ae99dBee2EcA2CB2';
    mockSodaxApi((call) => {
      if (call.path === '/tokens/sonic') return { body: [{ symbol: 'USDC', decimals: 6, address: SONIC_USDC }] };
      if (call.path === '/intents') {
        const reply = intentsReply(call.body ?? {}, {}, { to: HUB_INTENTS });
        reply.body.tx.data = createIntentCalldata(call.body ?? {}, { creator: ATTACKER });
        return reply;
      }
      return undefined;
    });
    const { wallet, sent } = mockWallet();
    await expect(trade(client(), wallet, { ...params, sourceChainKey: 'sonic' })).rejects.toThrow(/intent creator/);
    expect(sent).toHaveLength(0);
  });

  it('refuses tokens missing from the SODAX token list before building the intent', async () => {
    const unknown = '0x1234567890123456789012345678901234567890';
    const { calls } = mockSodaxApi((call) =>
      call.path === '/tokens/0x2105.base' ? { body: [{ symbol: 'NEW', decimals: 6, address: unknown }] } : undefined
    );
    const { wallet } = mockWallet();
    await expect(trade(client(), wallet, { ...params, inputToken: 'NEW' })).rejects.toThrow(
      /not in the SODAX token list/
    );
    expect(calls.some((call) => call.path === '/intents')).toBe(false);
  });

  it('stops retrying the hand-off when Retry-After is longer than 30 seconds', async () => {
    const { calls } = mockSodaxApi((call) =>
      call.path === '/submit-tx' ? { status: 503, body: {}, headers: { 'retry-after': '120' } } : undefined
    );
    const { wallet } = mockWallet();
    const result = await trade(client(), wallet, params);
    expect(result.data).toMatchObject({ status: 'sent_not_relayed' });
    expect(calls.filter((call) => call.path === '/submit-tx')).toHaveLength(1);
  });

  it('does not retry a 200 hand-off answer that is not JSON', async () => {
    const { fetchMock, calls } = mockSodaxApi();
    const route = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/submit-tx')) {
        calls.push({ method: 'POST', path: '/submit-tx', headers: {} });
        return new Response('<html>', { status: 200 });
      }
      return route(url, init);
    });
    const { wallet } = mockWallet();
    const result = await trade(client(), wallet, params);
    expect(result.data).toMatchObject({ status: 'sent_not_relayed' });
    expect(calls.filter((call) => call.path === '/submit-tx')).toHaveLength(1);
  });

  it('returns unknown_if_sent when the wallet throws while sending the trade', async () => {
    const { calls } = mockSodaxApi();
    const { wallet } = mockWallet();
    wallet.sendTransaction.mockRejectedValueOnce(new Error('rpc timeout'));
    const result = await trade(client(), wallet, params);
    expect(result.success).toBe(false);
    expect(result.data).toMatchObject({ status: 'unknown_if_sent', error: 'rpc timeout' });
    expect(result.text).toContain('Do NOT call SODAX_TRADE again');
    expect(calls.some((call) => call.path === '/submit-tx')).toBe(false);
  });

  it('refuses calldata that is not a SODAX create-intent call', async () => {
    mockSodaxApi((call) =>
      call.path === '/intents' ? intentsReply(call.body ?? {}, {}, { data: approval(1n).data }) : undefined
    );
    const { wallet, sent } = mockWallet();
    await expect(trade(client(), wallet, params)).rejects.toThrow(/could not be decoded/);
    expect(sent).toHaveLength(0);
  });

  it('requires an explicit recipient for Hedera', async () => {
    const { calls } = mockSodaxApi();
    const { wallet } = mockWallet();
    await expect(trade(client(), wallet, { ...params, destinationChainKey: 'hedera' })).rejects.toThrow(
      /recipient address is required when trading to hedera/
    );
    expect(calls).toHaveLength(0);
  });

  it('refuses destinations whose recipient encoding cannot be verified', async () => {
    const { calls } = mockSodaxApi();
    const { wallet } = mockWallet();
    await expect(
      trade(client(), wallet, { ...params, destinationChainKey: 'tron', destinationAddress: `T${'1'.repeat(33)}` })
    ).rejects.toThrow(/cannot be verified/);
    expect(calls).toHaveLength(0);
  });

  it('stops when the approval reverts', async () => {
    mockSodaxApi((call) => {
      if (call.path === '/allowance/check') return { body: { valid: false } };
      if (call.path === '/approve') return { body: { tx: approval(10_000_000n) } };
      return undefined;
    });
    const { wallet, sent } = mockWallet([false]);
    await expect(trade(client(), wallet, params)).rejects.toThrow(/approval transaction .* failed/);
    expect(sent).toHaveLength(1);
  });
});

describe('tradeStatus', () => {
  it('reports a solved trade', async () => {
    mockSodaxApi();
    const result = await tradeStatus(client(), TX_HASH, '0x2105.base');
    expect(result.text).toContain('solved');
    expect(result.text).toContain(
      'A solver filled the intent; funds on the destination network can take a few minutes to arrive.'
    );
  });

  it('reports a failure and whether the intent is still open', async () => {
    mockSodaxApi(() => ({ body: { data: { status: 'failed', userMessage: 'expired' } } }));
    const result = await tradeStatus(client(), TX_HASH, '0x2105.base');
    expect(result.text).toContain('The trade failed: expired');
    expect(result.text).toContain('may still be open');
  });

  it('reports a trade SODAX does not know as not found', async () => {
    mockSodaxApi(() => ({ status: 404, body: { message: 'Swap transaction not found' } }));
    const result = await tradeStatus(client(), TX_HASH, '0x2105.base');
    expect(result.text).toContain('SODAX has no trade');
    expect(result.values).toEqual({ sodaxTradeStatus: 'not_found' });
  });

  it('rejects a malformed hash before calling the API', async () => {
    const { calls } = mockSodaxApi();
    await expect(tradeStatus(client(), '0x1234', '0x2105.base')).rejects.toThrow(/Invalid transaction hash/);
    expect(calls).toHaveLength(0);
  });
});
