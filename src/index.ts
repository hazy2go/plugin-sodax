import type { Plugin, Provider } from '@elizaos/core';
import { privateKeyToAccount } from 'viem/accounts';
import { getQuoteAction, getTokensAction, tradeAction, tradeStatusAction } from './actions';
import { getDefaultSourceChain, getPrivateKey } from './settings';

export const sodaxWalletProvider: Provider = {
  name: 'SODAX_WALLET',
  description: 'The agent wallet SODAX trades are sent from and the default source network',
  get: async (runtime) => {
    const privateKey = getPrivateKey(runtime);
    const sourceChain = getDefaultSourceChain(runtime);
    if (!privateKey) {
      return {
        text: `SODAX: read-only mode (quotes, token lists and trade status). Trades start from ${sourceChain} by default; no trading wallet is configured.`,
        values: { sodaxSourceChain: sourceChain },
        data: { sourceChain, canTrade: false },
      };
    }
    const address = privateKeyToAccount(privateKey).address;
    return {
      text: `SODAX trading wallet: ${address}. Trades start from ${sourceChain} unless the user names another network.`,
      values: { sodaxWalletAddress: address, sodaxSourceChain: sourceChain },
      data: { address, sourceChain, canTrade: true },
    };
  },
};

export const sodaxPlugin: Plugin = {
  name: 'sodax',
  description: 'Quote and execute same-network and cross-network trades through the SODAX API, and track their status',
  actions: [getTokensAction, getQuoteAction, tradeAction, tradeStatusAction],
  providers: [sodaxWalletProvider],
};

export { getQuoteAction, getTokensAction, tradeAction, tradeStatusAction } from './actions';
export { SodaxClient, type SodaxClientOptions } from './client';
export { listTokens, quote, trade, tradeStatus, type SodaxResult, type TradeParams } from './sodax';
export type * from './types';

export default sodaxPlugin;
