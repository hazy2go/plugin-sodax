import type { Chain } from 'viem';
import {
  arbitrum,
  avalanche,
  base,
  bsc,
  hyperEvm,
  kaia,
  lightlinkPhoenix,
  mainnet,
  optimism,
  polygon,
  redbellyMainnet,
  robinhood,
  sonic,
} from 'viem/chains';

/** Base URL of the public SODAX Swaps HTTP API. */
export const SODAX_API_URL = 'https://api.sodax.com/v1/swaps';

/**
 * EVM networks a trade can start from, keyed by the SODAX chain key the API expects.
 * Hedera is left out as a source because its JSON-RPC relay scales native values
 * differently from other EVM networks; it is still supported as a destination.
 */
export const SODAX_SOURCE_CHAINS: Record<string, Chain> = {
  ethereum: mainnet,
  '0xa.optimism': optimism,
  '0x38.bsc': bsc,
  '0x89.polygon': polygon,
  sonic,
  redbelly: redbellyMainnet,
  hyper: hyperEvm,
  lightlink: lightlinkPhoenix,
  robinhood,
  '0x2019.kaia': kaia,
  '0x2105.base': base,
  '0xa4b1.arbitrum': arbitrum,
  '0xa86a.avax': avalanche,
};

/** SODAX chain keys of EVM networks, whose recipients are EVM addresses. */
export const SODAX_EVM_CHAIN_KEYS = new Set<string>([...Object.keys(SODAX_SOURCE_CHAINS), 'hedera']);

/**
 * Networks where the recipient defaults to the agent wallet. Hedera is left out: receiving there
 * can need an associated Hedera account, so the user must give the recipient.
 */
export const SODAX_DEFAULT_RECIPIENT_CHAIN_KEYS = new Set<string>(Object.keys(SODAX_SOURCE_CHAINS));

/** Everyday network names mapped to SODAX chain keys. Exact chain keys are accepted as well. */
export const SODAX_CHAIN_ALIASES: Record<string, string> = {
  eth: 'ethereum',
  ethereum: 'ethereum',
  mainnet: 'ethereum',
  optimism: '0xa.optimism',
  op: '0xa.optimism',
  bsc: '0x38.bsc',
  bnb: '0x38.bsc',
  'bnb chain': '0x38.bsc',
  'bnb smart chain': '0x38.bsc',
  polygon: '0x89.polygon',
  matic: '0x89.polygon',
  pol: '0x89.polygon',
  sonic: 'sonic',
  redbelly: 'redbelly',
  hyperevm: 'hyper',
  hyperliquid: 'hyper',
  hyper: 'hyper',
  lightlink: 'lightlink',
  robinhood: 'robinhood',
  'robinhood chain': 'robinhood',
  kaia: '0x2019.kaia',
  base: '0x2105.base',
  arbitrum: '0xa4b1.arbitrum',
  arb: '0xa4b1.arbitrum',
  'arbitrum one': '0xa4b1.arbitrum',
  avalanche: '0xa86a.avax',
  avax: '0xa86a.avax',
  solana: 'solana',
  sol: 'solana',
  sui: 'sui',
  stellar: 'stellar',
  xlm: 'stellar',
  near: 'near',
  injective: 'injective-1',
  icon: '0x1.icon',
  stacks: 'stacks',
  bitcoin: 'bitcoin',
  btc: 'bitcoin',
  hedera: 'hedera',
};

/** Network a trade starts from when neither the message nor the settings name one. */
export const DEFAULT_SOURCE_CHAIN = '0x2105.base';

/** Address the SODAX API uses for a network's native asset on EVM networks. */
export const SODAX_NATIVE_TOKEN_ADDRESS = '0x0000000000000000000000000000000000000000';

/** Solver address leaving the intent open to a permissioned solver within the SODAX system. */
export const SODAX_ANY_SOLVER = '0x0000000000000000000000000000000000000000';

/** Default maximum slippage in basis points (100 = 1%). */
export const DEFAULT_SLIPPAGE_BPS = 100;

/** Highest slippage a chat message may ask for, unless the configured default is higher (500 = 5%). */
export const MAX_CHAT_SLIPPAGE_BPS = 500;

/** Highest slippage the plugin accepts, in basis points (5000 = 50%). */
export const MAX_SLIPPAGE_BPS = 5000;

/** Seconds from now (hub time) until a trade intent expires. */
export const DEADLINE_OFFSET_SECONDS = 300;

/** Timeout for a single SODAX API request. */
export const REQUEST_TIMEOUT_MS = 20_000;
