import {
  type Action,
  type ActionExample,
  type ActionResult,
  type HandlerCallback,
  type IAgentRuntime,
  type Memory,
  ModelType,
  type State,
  composePromptFromState,
  logger,
  parseKeyValueXml,
} from '@elizaos/core';
import { listTokens, quote, type SodaxResult, trade, tradeStatus, type TradeParams } from './sodax';
import {
  canTrade,
  createSodaxWallet,
  getDefaultSlippageBps,
  getDefaultSourceChain,
  getMaxChatSlippageBps,
  getSodaxClient,
  getSonicRpcUrl,
} from './settings';
import { statusTemplate, tokensTemplate, tradeTemplate } from './templates';
import { assertInMessage, parseSlippageBps, resolveChainKey } from './validation';

type Extracted = Record<string, string | undefined>;

interface SodaxActionDefinition {
  name: string;
  similes: string[];
  description: string;
  template: string;
  examples: ActionExample[][];
  requiresWallet?: boolean;
  run(runtime: IAgentRuntime, params: Extracted, message: Memory): Promise<SodaxResult>;
}

async function extractParams(runtime: IAgentRuntime, message: Memory, template: string): Promise<Extracted> {
  const state = await runtime.composeState(message, ['RECENT_MESSAGES'], true);
  const prompt = composePromptFromState({ state, template });
  const response = await runtime.useModel(ModelType.TEXT_SMALL, { prompt });
  const parsed = parseKeyValueXml<Record<string, unknown>>(response) ?? {};
  return Object.fromEntries(
    Object.entries(parsed).map(([key, value]) => {
      const text = typeof value === 'string' ? value.trim() : '';
      return [key, text === '' || text.toLowerCase() === 'null' ? undefined : text];
    })
  );
}

function tradeParams(runtime: IAgentRuntime, params: Extracted): TradeParams {
  if (!params.inputToken || !params.outputToken || !params.amount) {
    throw new Error('Tell me the token to sell, the token to receive and the amount');
  }
  const sourceChainKey = resolveChainKey(params.sourceChain) ?? getDefaultSourceChain(runtime);
  return {
    sourceChainKey,
    destinationChainKey: resolveChainKey(params.destinationChain) ?? sourceChainKey,
    inputToken: params.inputToken,
    outputToken: params.outputToken,
    amount: params.amount,
  };
}

function sodaxAction(definition: SodaxActionDefinition): Action {
  return {
    name: definition.name,
    similes: definition.similes,
    description: definition.description,
    examples: definition.examples,
    validate: async (runtime: IAgentRuntime, message: Memory) =>
      !definition.requiresWallet || canTrade(runtime, message),
    handler: async (
      runtime: IAgentRuntime,
      message: Memory,
      _state?: State,
      _options?: unknown,
      callback?: HandlerCallback
    ): Promise<ActionResult> => {
      try {
        if (definition.requiresWallet && !canTrade(runtime, message)) {
          throw new Error(
            'Trading needs SODAX_EVM_PRIVATE_KEY (or EVM_PRIVATE_KEY) set to a 0x-prefixed private key, and the sender listed in SODAX_TRADE_ALLOWED_ENTITIES (or SODAX_TRADE_ALLOW_ANYONE=true)'
          );
        }
        const params = await extractParams(runtime, message, definition.template);
        const result = await definition.run(runtime, params, message);
        const success = result.success !== false;
        await callback?.({ text: result.text, actions: [definition.name], ...(success ? {} : { error: true }) });
        return {
          success,
          text: result.text,
          values: result.values,
          data: { actionName: definition.name, ...result.data },
        };
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        logger.error(`[${definition.name}] ${reason}`);
        const text = `SODAX request failed: ${reason}`;
        await callback?.({ text, actions: [definition.name], error: true });
        return {
          success: false,
          text,
          error: error instanceof Error ? error : new Error(reason),
          data: { actionName: definition.name },
        };
      }
    },
  };
}

export const getTokensAction = sodaxAction({
  name: 'SODAX_GET_TOKENS',
  similes: ['SODAX_SUPPORTED_TOKENS', 'SODAX_LIST_TOKENS', 'SODAX_NETWORKS'],
  description:
    'List the tokens the SODAX API can trade on a network (symbol, address, decimals), or every supported network with "all". Read-only.',
  template: tokensTemplate,
  examples: [
    [
      { name: '{{user}}', content: { text: 'Which tokens can SODAX trade on Arbitrum?' } },
      {
        name: '{{agent}}',
        content: { text: 'Here are the SODAX tokens on Arbitrum.', actions: ['SODAX_GET_TOKENS'] },
      },
    ],
  ],
  run: async (runtime, params) =>
    listTokens(getSodaxClient(runtime), resolveChainKey(params.chain) ?? getDefaultSourceChain(runtime)),
});

export const getQuoteAction = sodaxAction({
  name: 'SODAX_GET_QUOTE',
  similes: ['SODAX_QUOTE', 'SODAX_PRICE', 'QUOTE_CROSS_NETWORK_TRADE'],
  description:
    'Get a read-only SODAX quote for a same-network or cross-network trade, e.g. 10 USDC on Base to USDC on Solana. Sends no transaction. Use before SODAX_TRADE.',
  template: tradeTemplate,
  examples: [
    [
      { name: '{{user}}', content: { text: 'How much SOL would I get for 0.01 ETH from Base to Solana on SODAX?' } },
      {
        name: '{{agent}}',
        content: { text: 'Let me get a SODAX quote for that.', actions: ['SODAX_GET_QUOTE'] },
      },
    ],
  ],
  run: async (runtime, params) => quote(getSodaxClient(runtime), tradeParams(runtime, params)),
});

export const tradeAction = sodaxAction({
  name: 'SODAX_TRADE',
  similes: ['SODAX_SWAP', 'CROSS_NETWORK_TRADE', 'TRADE_TOKENS'],
  description:
    'Execute a SODAX trade from the agent wallet on an EVM network to the same or another network (including Solana, Sui, Stellar and other non-EVM networks). Sends an ERC20 approval when needed, then the trade transaction. Only use when the user explicitly asks to execute a trade, after showing a quote.',
  template: tradeTemplate,
  requiresWallet: true,
  examples: [
    [
      {
        name: '{{user}}',
        content: { text: 'Trade 5 USDC on Base for USDC on Arbitrum with SODAX, go ahead.' },
      },
      {
        name: '{{agent}}',
        content: { text: 'Submitting the SODAX trade now.', actions: ['SODAX_TRADE'] },
      },
    ],
  ],
  run: async (runtime, params, message) => {
    const base = tradeParams(runtime, params);
    assertInMessage(message.content.text ?? '', params);
    return trade(getSodaxClient(runtime), createSodaxWallet(runtime, base.sourceChainKey), {
      ...base,
      destinationAddress: params.destinationAddress,
      slippageBps: parseSlippageBps(params.slippageBps, getDefaultSlippageBps(runtime), getMaxChatSlippageBps(runtime)),
      sonicRpcUrl: getSonicRpcUrl(runtime),
    });
  },
});

export const tradeStatusAction = sodaxAction({
  name: 'SODAX_TRADE_STATUS',
  similes: ['SODAX_STATUS', 'CHECK_SODAX_TRADE'],
  description:
    'Check whether a SODAX trade is still in progress, solved or failed, from its source transaction hash. Solved: a solver filled the intent; funds on the destination network can take a few minutes to arrive. Read-only.',
  template: statusTemplate,
  examples: [
    [
      {
        name: '{{user}}',
        content: {
          text: 'Did my SODAX trade 0x5c504ed432cb51138bcf09aa5e8a410dd4a1e204ef84bfed1be16dfba1b22060 on Base settle?',
        },
      },
      {
        name: '{{agent}}',
        content: { text: 'Checking the SODAX trade status.', actions: ['SODAX_TRADE_STATUS'] },
      },
    ],
  ],
  run: async (runtime, params) => {
    if (!params.txHash) throw new Error('Tell me the transaction hash of the trade');
    return tradeStatus(
      getSodaxClient(runtime),
      params.txHash,
      resolveChainKey(params.sourceChain) ?? getDefaultSourceChain(runtime)
    );
  },
});
