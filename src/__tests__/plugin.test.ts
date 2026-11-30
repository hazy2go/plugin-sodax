import type { IAgentRuntime, Memory, State } from '@elizaos/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import sodaxPlugin, { getQuoteAction, getTokensAction, sodaxWalletProvider, tradeAction, tradeStatusAction } from '..';
import { mockSodaxApi } from './helpers';

const PRIVATE_KEY = `0x${'01'.repeat(32)}`;
const message = { content: { text: 'hi' } } as Memory;
const OWNER = '00000000-0000-0000-0000-000000000001';
const OTHER = '00000000-0000-0000-0000-000000000002';
const STRANGER = '00000000-0000-0000-0000-000000000003';

function runtime(settings: Record<string, string> = {}, xml = '<response></response>') {
  return {
    getSetting: vi.fn((key: string) => settings[key] ?? null),
    composeState: vi.fn(async () => ({ values: { recentMessages: 'user: hi' }, data: {}, text: '' })),
    useModel: vi.fn(async () => xml),
  } as unknown as IAgentRuntime;
}

afterEach(() => vi.unstubAllGlobals());

describe('sodaxPlugin', () => {
  it('exposes the four actions and the wallet provider', () => {
    expect(sodaxPlugin.name).toBe('sodax');
    expect(sodaxPlugin.actions?.map((action) => action.name)).toEqual([
      'SODAX_GET_TOKENS',
      'SODAX_GET_QUOTE',
      'SODAX_TRADE',
      'SODAX_TRADE_STATUS',
    ]);
    expect(sodaxPlugin.providers?.map((provider) => provider.name)).toEqual(['SODAX_WALLET']);
  });

  it('keeps read-only actions available without a key and gates trading on one', async () => {
    expect(await getQuoteAction.validate(runtime(), message)).toBe(true);
    expect(await getTokensAction.validate(runtime(), message)).toBe(true);
    expect(await tradeStatusAction.validate(runtime(), message)).toBe(true);
    expect(await tradeAction.validate(runtime(), message)).toBe(false);
    expect(await tradeAction.validate(runtime({ SODAX_EVM_PRIVATE_KEY: 'not-a-key' }), message)).toBe(false);
    expect(await tradeAction.validate(runtime({ EVM_PRIVATE_KEY: PRIVATE_KEY }), message)).toBe(false);
    expect(
      await tradeAction.validate(runtime({ EVM_PRIVATE_KEY: PRIVATE_KEY, SODAX_TRADE_ALLOW_ANYONE: 'true' }), message)
    ).toBe(true);
  });

  it('denies trading by default when no allowlist is set', async () => {
    const { calls } = mockSodaxApi();
    const result = await tradeAction.handler(
      runtime(
        { SODAX_EVM_PRIVATE_KEY: PRIVATE_KEY },
        '<response><inputToken>USDC</inputToken><outputToken>USDC</outputToken><amount>1</amount></response>'
      ),
      { content: { text: 'trade 1 USDC' } } as Memory
    );
    expect(result).toMatchObject({ success: false });
    expect((result as { text: string }).text).toContain('SODAX_TRADE_ALLOW_ANYONE');
    expect(calls).toHaveLength(0);
    for (const value of ['false', 'yes', '1', '']) {
      expect(
        await tradeAction.validate(
          runtime({ SODAX_EVM_PRIVATE_KEY: PRIVATE_KEY, SODAX_TRADE_ALLOW_ANYONE: value }),
          message
        )
      ).toBe(false);
    }
  });

  it('limits trading to SODAX_TRADE_ALLOWED_ENTITIES when set', async () => {
    // SODAX_TRADE_ALLOW_ANYONE does not widen an explicit allowlist.
    const settings = {
      SODAX_EVM_PRIVATE_KEY: PRIVATE_KEY,
      SODAX_TRADE_ALLOWED_ENTITIES: `${OWNER}, ${OTHER}`,
      SODAX_TRADE_ALLOW_ANYONE: 'true',
    };
    expect(await tradeAction.validate(runtime(settings), { ...message, entityId: OWNER } as Memory)).toBe(true);
    expect(await tradeAction.validate(runtime(settings), { ...message, entityId: STRANGER } as Memory)).toBe(false);
    const { calls } = mockSodaxApi();
    const result = await tradeAction.handler(runtime(settings), { ...message, entityId: STRANGER } as Memory);
    expect(result).toMatchObject({ success: false });
    expect(calls).toHaveLength(0);
  });
});

describe('SODAX_GET_QUOTE', () => {
  it('extracts the request with the model and replies with the quote', async () => {
    const { calls } = mockSodaxApi();
    const rt = runtime(
      {},
      `<response><inputToken>USDC</inputToken><sourceChain>Base</sourceChain><outputToken>USDC</outputToken><destinationChain>Solana</destinationChain><amount>10</amount><destinationAddress></destinationAddress><slippageBps></slippageBps></response>`
    );
    const callback = vi.fn(async () => []);
    const result = await getQuoteAction.handler(rt, message, {} as State, {}, callback);

    expect(result).toMatchObject({ success: true, data: { actionName: 'SODAX_GET_QUOTE', quotedAmount: '9993557' } });
    expect(callback).toHaveBeenCalledWith(expect.objectContaining({ actions: ['SODAX_GET_QUOTE'] }));
    expect(calls.find((call) => call.path === '/quote')?.body).toMatchObject({
      tokenSrcChainKey: '0x2105.base',
      tokenDstChainKey: 'solana',
      amount: '10000000',
    });
  });

  it('defaults both networks to SODAX_SOURCE_CHAIN', async () => {
    const { calls } = mockSodaxApi();
    const rt = runtime(
      { SODAX_SOURCE_CHAIN: 'base' },
      '<response><inputToken>ETH</inputToken><outputToken>USDC</outputToken><amount>0.01</amount></response>'
    );
    await getQuoteAction.handler(rt, message);
    expect(calls.find((call) => call.path === '/quote')?.body).toMatchObject({
      tokenSrcChainKey: '0x2105.base',
      tokenDstChainKey: '0x2105.base',
    });
  });

  it('returns a failed result with the reason when details are missing', async () => {
    mockSodaxApi();
    const callback = vi.fn(async () => []);
    const result = await getQuoteAction.handler(runtime(), message, undefined, {}, callback);
    expect(result).toMatchObject({ success: false });
    expect((result as { text: string }).text).toContain('token to sell');
    expect(callback).toHaveBeenCalledWith(expect.objectContaining({ error: true }));
  });
});

describe('SODAX_GET_TOKENS and SODAX_TRADE_STATUS', () => {
  it('lists every network', async () => {
    mockSodaxApi();
    const result = await getTokensAction.handler(runtime({}, '<response><chain>all</chain></response>'), message);
    expect((result as { text: string }).text).toContain('SODAX supports 3 networks');
  });

  it('checks a trade status on the named network', async () => {
    const { calls } = mockSodaxApi();
    const hash = `0x${'cd'.repeat(32)}`;
    await tradeStatusAction.handler(
      runtime({}, `<response><txHash>${hash}</txHash><sourceChain>arbitrum</sourceChain></response>`),
      message
    );
    expect(calls[0].path).toBe(`/submit-tx/status?txHash=${hash}&srcChainKey=0xa4b1.arbitrum`);
  });
});

describe('SODAX_TRADE', () => {
  it('refuses slippage above 5% from chat before any request', async () => {
    const { calls } = mockSodaxApi();
    const result = await tradeAction.handler(
      runtime(
        { SODAX_EVM_PRIVATE_KEY: PRIVATE_KEY, SODAX_TRADE_ALLOW_ANYONE: 'true' },
        '<response><inputToken>USDC</inputToken><outputToken>USDC</outputToken><amount>1</amount><slippageBps>2000</slippageBps></response>'
      ),
      { content: { text: 'trade 1 USDC with 20% slippage' } } as Memory
    );
    expect((result as { text: string }).text).toContain('between 0 and 500');
    expect(calls).toHaveLength(0);
  });

  it("refuses a recipient or amount that is not in the sender's own message", async () => {
    const { calls } = mockSodaxApi();
    const xml = (amount: string, to: string) =>
      `<response><inputToken>USDC</inputToken><sourceChain>Base</sourceChain><outputToken>USDC</outputToken><destinationChain>Solana</destinationChain><amount>${amount}</amount><destinationAddress>${to}</destinationAddress></response>`;
    const rt = (out: string) => runtime({ SODAX_EVM_PRIVATE_KEY: PRIVATE_KEY, SODAX_TRADE_ALLOW_ANYONE: 'true' }, out);
    const own = { content: { text: 'trade 10 USDC on Base to Solana' } } as Memory;
    const wrongRecipient = await tradeAction.handler(
      rt(xml('10', '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')),
      own
    );
    expect((wrongRecipient as { text: string }).text).toContain('recipient address in your own message');
    const wrongAmount = await tradeAction.handler(rt(xml('100', '')), own);
    expect((wrongAmount as { text: string }).text).toContain('amount to trade (100)');
    expect(calls).toHaveLength(0);
  });

  it('fails cleanly without a key and sends no request', async () => {
    const { calls } = mockSodaxApi();
    const result = await tradeAction.handler(
      runtime(
        {},
        '<response><inputToken>USDC</inputToken><outputToken>USDC</outputToken><amount>1</amount></response>'
      ),
      message
    );
    expect((result as { text: string }).text).toContain('SODAX_EVM_PRIVATE_KEY');
    expect(calls).toHaveLength(0);
  });
});

describe('SODAX_WALLET provider', () => {
  it('describes read-only mode without a key', async () => {
    const result = await sodaxWalletProvider.get(runtime(), message, {} as State);
    expect(result.text).toContain('read-only');
    expect(result.data).toMatchObject({ canTrade: false, sourceChain: '0x2105.base' });
  });

  it('shows the trading wallet address when a key is set', async () => {
    const result = await sodaxWalletProvider.get(
      runtime({ SODAX_EVM_PRIVATE_KEY: PRIVATE_KEY, SODAX_SOURCE_CHAIN: 'arbitrum' }),
      message,
      {} as State
    );
    expect(result.data).toMatchObject({ canTrade: false, sourceChain: '0xa4b1.arbitrum' });
    expect(result.text).toMatch(/0x[a-fA-F0-9]{40}/);
    expect(result.text).toContain('may not trade');
    const allowed = await sodaxWalletProvider.get(
      runtime({ SODAX_EVM_PRIVATE_KEY: PRIVATE_KEY, SODAX_TRADE_ALLOW_ANYONE: 'true' }),
      message,
      {} as State
    );
    expect(allowed.data).toMatchObject({ canTrade: true });
  });
});
