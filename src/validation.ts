import { decodeFunctionData, erc20Abi, isAddress, parseUnits } from 'viem';
import { MAX_SLIPPAGE_BPS, SODAX_CHAIN_ALIASES, SODAX_EVM_CHAIN_KEYS, SODAX_NATIVE_TOKEN_ADDRESS } from './constants';
import type { SodaxEvmTx, SodaxIntent, SodaxIntentRequest, SodaxToken } from './types';

/**
 * Turns a network name or SODAX chain key into a SODAX chain key.
 *
 * @param input - A chain key such as `0x2105.base`, or a name such as `Base` or `Solana`.
 * @returns The SODAX chain key, or undefined when the input is empty.
 */
export function resolveChainKey(input: string | null | undefined): string | undefined {
  const trimmed = input?.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') return undefined;
  return SODAX_CHAIN_ALIASES[trimmed.toLowerCase()] ?? trimmed;
}

/**
 * Finds a token by address or symbol. EVM addresses match case-insensitively, other
 * addresses (e.g. Solana mints) exactly, and symbols case-insensitively.
 */
export function findToken(tokens: SodaxToken[], query: string, chainKey: string): SodaxToken {
  const trimmed = query.trim();
  const isEvmAddress = /^0x[a-fA-F0-9]{40}$/.test(trimmed);

  const byAddress = tokens.find((token) =>
    isEvmAddress ? token.address.toLowerCase() === trimmed.toLowerCase() : token.address === trimmed
  );
  if (byAddress) return byAddress;

  const bySymbol = tokens.filter((token) => token.symbol.toLowerCase() === trimmed.toLowerCase());
  if (bySymbol.length === 1) return bySymbol[0];
  if (bySymbol.length > 1) {
    throw new Error(
      `Symbol ${trimmed} matches several tokens on ${chainKey}: ${bySymbol
        .map((token) => `${token.symbol} (${token.address})`)
        .join(', ')}. Use the token address instead`
    );
  }
  throw new Error(
    `Token ${trimmed} is not supported by SODAX on ${chainKey}. Ask for the SODAX token list of ${chainKey} to see what is supported`
  );
}

/** Whether the token is the network's native asset. */
export function isNativeToken(token: SodaxToken): boolean {
  return token.address.toLowerCase() === SODAX_NATIVE_TOKEN_ADDRESS;
}

/**
 * Parses a whole-unit amount such as `10` or `0.5` into the token's smallest unit.
 *
 * @throws When the amount is not a positive decimal number or has too many decimals.
 */
export function parseAmount(amount: string | null | undefined, decimals: number): bigint {
  const trimmed = amount?.trim() ?? '';
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error(`Amount must be a positive decimal number, e.g. "10" or "0.5", got "${trimmed}"`);
  }
  const fraction = trimmed.split('.')[1] ?? '';
  if (fraction.length > decimals) {
    throw new Error(`Amount ${trimmed} has more than ${decimals} decimals`);
  }
  const value = parseUnits(trimmed, decimals);
  if (value <= 0n) throw new Error('Amount must be greater than zero');
  return value;
}

/** Parses a slippage value in basis points, falling back to the default and refusing values above `max`. */
export function parseSlippageBps(value: unknown, fallback: number, max = MAX_SLIPPAGE_BPS): number {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const bps = Number(value);
  if (!Number.isInteger(bps) || bps < 0 || bps > max) {
    throw new Error(`Slippage must be an integer between 0 and ${max} basis points, got ${value}`);
  }
  return bps;
}

const RECIPIENT_FORMATS: Record<string, RegExp> = {
  solana: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
  sui: /^0x[a-fA-F0-9]{64}$/,
  stellar: /^G[A-Z2-7]{55}$/,
  bitcoin: /^(bc1[a-z0-9]{11,87}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/,
  'injective-1': /^inj1[a-z0-9]{38}$/,
  '0x1.icon': /^hx[a-f0-9]{40}$/,
  stacks: /^S[PM][0-9A-Z]{38,40}$/,
  near: /^(?=.{2,64}$)([a-z0-9_-]+\.)*[a-z0-9_-]+$/,
};

/** Checks that a recipient address has the format of the destination network. */
export function assertRecipient(address: string, chainKey: string): void {
  const valid = SODAX_EVM_CHAIN_KEYS.has(chainKey)
    ? isAddress(address, { strict: false })
    : (RECIPIENT_FORMATS[chainKey]?.test(address) ?? /^\S{8,}$/.test(address));
  if (!valid) throw new Error(`${address} is not a valid recipient address on ${chainKey}`);
}

/**
 * Checks that the intent built by the SODAX API keeps the amounts, partial-fill flag and EVM
 * addresses of the request before anything is signed. Non-EVM recipients come back encoded
 * as hex, so they are not compared here.
 */
export function assertIntentMatches(intent: SodaxIntent, request: SodaxIntentRequest): void {
  const mismatch = (field: string) => {
    throw new Error(`SODAX intent ${field} does not match the request`);
  };
  if (String(intent.inputAmount) !== request.inputAmount) mismatch('inputAmount');
  if (String(intent.minOutputAmount) !== request.minOutputAmount) mismatch('minOutputAmount');
  if (intent.allowPartialFill !== request.allowPartialFill) mismatch('allowPartialFill');
  if (String(intent.solver).toLowerCase() !== request.solver.toLowerCase()) mismatch('solver');
  if (String(intent.data) !== request.data) mismatch('data');
  if (String(intent.srcAddress).toLowerCase() !== request.srcAddress.toLowerCase()) mismatch('srcAddress');
  if (
    SODAX_EVM_CHAIN_KEYS.has(request.dstChainKey) &&
    String(intent.dstAddress).toLowerCase() !== request.dstAddress.toLowerCase()
  ) {
    mismatch('dstAddress');
  }
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether `word` appears in `text` as a whole word, case-insensitively. */
function hasWord(text: string, word: string): boolean {
  return new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(word)}(?![A-Za-z0-9_])`, 'i').test(text);
}

/** Values the model extracted for a trade. */
export interface ExtractedTrade {
  amount?: string;
  destinationAddress?: string;
  inputToken?: string;
  outputToken?: string;
  sourceChain?: string;
  destinationChain?: string;
}

/**
 * Checks that the values the model extracted for a trade were written in the latest message of
 * the user asking to trade, so a value from another participant's message is not used:
 * - the amount, as a whole number (not part of a longer number, range, address or word such as `10x`)
 * - the recipient address, exactly (EVM addresses case-insensitively)
 * - the input and output tokens, as whole words
 * - the source and destination networks, when given, by name, alias or chain key, not counting a
 *   word that is also one of the trade's token symbols (e.g. `SOL` names the token, not Solana)
 */
export function assertInMessage(text: string, extracted: ExtractedTrade): void {
  const { amount, destinationAddress: recipient } = extracted;
  const plain = text.replace(/(\d),(?=\d{3}\b)/g, '$1');
  if (amount) {
    const written =
      /^\d+(\.\d+)?$/.test(amount) && new RegExp(`(?<![\\w.-])${escapeRegExp(amount)}(?![\\w-]|\\.\\d)`).test(plain);
    if (!written) throw new Error(`Say the amount to trade (${amount}) in your own message`);
  }
  if (recipient) {
    const evm = /^0x[a-fA-F0-9]{40}$/.test(recipient);
    const written = text
      .split(/[^0-9A-Za-z._-]+/)
      .some((word) => (evm ? word.toLowerCase() === recipient.toLowerCase() : word === recipient));
    if (!written) throw new Error('Write the recipient address in your own message to trade to it');
  }
  for (const [label, token] of [
    ['token to sell', extracted.inputToken],
    ['token to receive', extracted.outputToken],
  ] as const) {
    if (token && !hasWord(text, token)) throw new Error(`Name the ${label} (${token}) in your own message`);
  }
  for (const chain of [extracted.sourceChain, extracted.destinationChain]) {
    if (!chain) continue;
    const key = resolveChainKey(chain);
    const names = [
      chain,
      ...Object.entries(SODAX_CHAIN_ALIASES)
        .filter(([, k]) => k === key)
        .map(([name]) => name),
    ];
    if (key) names.push(key);
    // A token symbol that doubles as a network alias (ETH, SOL, NEAR, BTC) does not name the network.
    const tokens = [extracted.inputToken, extracted.outputToken].map((token) => token?.toLowerCase());
    if (!names.some((name) => !tokens.includes(name.toLowerCase()) && hasWord(text, name))) {
      throw new Error(`Name the network (${chain}) in your own message`);
    }
  }
}

/** Applies slippage to a quoted output amount and returns the minimum acceptable output. */
export function applySlippage(quotedAmount: bigint, slippageBps: number): bigint {
  return (quotedAmount * BigInt(10_000 - slippageBps)) / 10_000n;
}

/** The native value of a transaction built by the SODAX API, in wei. */
export function txValue(tx: SodaxEvmTx): bigint {
  return BigInt(tx.value || 0);
}

/** Checks that a transaction from the SODAX API is complete and sent from the agent wallet. */
export function assertTxFromWallet(tx: SodaxEvmTx | undefined, walletAddress: string, label: string): void {
  if (!tx?.to || !tx.data) {
    throw new Error(`SODAX API returned an incomplete ${label} transaction`);
  }
  if (tx.value !== undefined && !/^\d+$/.test(String(tx.value))) {
    throw new Error(`SODAX API returned an invalid value for the ${label} transaction`);
  }
  if (tx.from && tx.from.toLowerCase() !== walletAddress.toLowerCase()) {
    throw new Error(`SODAX ${label} transaction is not from the agent wallet ${walletAddress}`);
  }
}

/**
 * Checks that an approval built by the SODAX API approves exactly the expected amount of the
 * input token to the contract that receives the trade transaction, and sends no native value.
 */
export function assertApprovalTx(tx: SodaxEvmTx, tokenAddress: string, spender: string, expectedAmount: bigint): void {
  if (txValue(tx) !== 0n) {
    throw new Error('SODAX approval transaction must not send native value');
  }
  if (tx.to.toLowerCase() !== tokenAddress.toLowerCase()) {
    throw new Error(`SODAX approval transaction does not target the token ${tokenAddress}`);
  }
  const decoded = decodeFunctionData({ abi: erc20Abi, data: tx.data as `0x${string}` });
  if (decoded.functionName !== 'approve') {
    throw new Error('SODAX approval transaction is not an ERC20 approve call');
  }
  const [approvedSpender, approvedAmount] = decoded.args as readonly [string, bigint];
  if (approvedSpender.toLowerCase() !== spender.toLowerCase()) {
    throw new Error(`SODAX approval spender ${approvedSpender} does not match the trade contract ${spender}`);
  }
  if (approvedAmount !== expectedAmount) {
    throw new Error(`SODAX approval amount ${approvedAmount} does not match the expected amount ${expectedAmount}`);
  }
}
