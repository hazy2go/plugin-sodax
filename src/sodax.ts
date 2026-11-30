import { formatUnits } from 'viem';
import { SodaxApiError, type SodaxClient } from './client';
import {
  DEADLINE_OFFSET_SECONDS,
  SODAX_ANY_SOLVER,
  SODAX_DEFAULT_RECIPIENT_CHAIN_KEYS,
  SODAX_SOURCE_CHAINS,
} from './constants';
import type { SodaxEvmTx, SodaxIntentRequest, SodaxToken, SodaxWallet } from './types';
import {
  applySlippage,
  assertApprovalTx,
  assertIntentMatches,
  assertRecipient,
  assertTxFromWallet,
  findToken,
  isNativeToken,
  parseAmount,
  txValue,
} from './validation';
import { SONIC_RPC_URL, assertTradeTx, encodeSodaxRecipient, fetchHubWallet, getHubAsset } from './verify';

/** Text for the agent's reply plus structured data for action chaining. */
export interface SodaxResult {
  text: string;
  data: Record<string, unknown>;
  values?: Record<string, string>;
  /** False when the action did not complete, e.g. a trade that was sent but not relayed. Defaults to true. */
  success?: boolean;
}

export interface TradeParams {
  sourceChainKey: string;
  destinationChainKey: string;
  inputToken: string;
  outputToken: string;
  amount: string;
}

/** Checks that a trade can start from the network: SODAX trades start on supported EVM networks. */
export function assertSourceChain(chainKey: string): void {
  if (!SODAX_SOURCE_CHAINS[chainKey]) {
    throw new Error(
      `Trades can only start from these networks: ${Object.keys(SODAX_SOURCE_CHAINS).join(', ')}. Got ${chainKey}`
    );
  }
}

async function resolveTokens(client: SodaxClient, params: TradeParams) {
  const srcTokens = await client.getTokens(params.sourceChainKey);
  const dstTokens =
    params.destinationChainKey === params.sourceChainKey
      ? srcTokens
      : await client.getTokens(params.destinationChainKey);
  if (dstTokens.length === 0) {
    throw new Error(`SODAX has no tokens on ${params.destinationChainKey}. Ask for the list of SODAX networks`);
  }
  return {
    inputToken: findToken(srcTokens, params.inputToken, params.sourceChainKey),
    outputToken: findToken(dstTokens, params.outputToken, params.destinationChainKey),
  };
}

async function fetchQuote(
  client: SodaxClient,
  params: TradeParams,
  inputToken: SodaxToken,
  outputToken: SodaxToken,
  inputAmount: bigint
): Promise<bigint> {
  return client.getQuote({
    tokenSrc: inputToken.address,
    tokenSrcChainKey: params.sourceChainKey,
    tokenDst: outputToken.address,
    tokenDstChainKey: params.destinationChainKey,
    amount: inputAmount.toString(),
    quoteType: 'exact_input',
  });
}

/** Lists the tokens SODAX supports on one network, or every network when `chainKey` is `all`. */
export async function listTokens(client: SodaxClient, chainKey: string): Promise<SodaxResult> {
  if (chainKey.toLowerCase() === 'all') {
    const byChain = await client.getAllTokens();
    const lines = Object.entries(byChain).map(
      ([key, tokens]) => `- ${key}: ${tokens.map((token) => token.symbol).join(', ')}`
    );
    return {
      text: [`SODAX supports ${lines.length} networks:`, ...lines].join('\n'),
      data: { chains: Object.keys(byChain), tokens: byChain },
    };
  }
  const tokens = await client.getTokens(chainKey);
  if (tokens.length === 0) {
    throw new Error(`SODAX has no tokens on ${chainKey}. Ask for the list of SODAX networks`);
  }
  return {
    text: [
      `SODAX supports ${tokens.length} tokens on ${chainKey}:`,
      ...tokens.map((token) => `- ${token.symbol} (${token.address}, ${token.decimals} decimals)`),
    ].join('\n'),
    data: { chainKey, tokens },
  };
}

/** Gets a read-only quote for a same-network or cross-network trade. */
export async function quote(client: SodaxClient, params: TradeParams): Promise<SodaxResult> {
  assertSourceChain(params.sourceChainKey);
  const { inputToken, outputToken } = await resolveTokens(client, params);
  const inputAmount = parseAmount(params.amount, inputToken.decimals);
  const quotedAmount = await fetchQuote(client, params, inputToken, outputToken, inputAmount);
  const expected = formatUnits(quotedAmount, outputToken.decimals);
  return {
    text: [
      `SODAX quote: ${params.amount} ${inputToken.symbol} on ${params.sourceChainKey} -> ${expected} ${outputToken.symbol} on ${params.destinationChainKey}.`,
      `This is the expected output before slippage; nothing was sent.`,
    ].join('\n'),
    values: { sodaxQuotedAmount: quotedAmount.toString(), sodaxExpectedOutput: expected },
    data: {
      sourceChainKey: params.sourceChainKey,
      destinationChainKey: params.destinationChainKey,
      inputToken,
      outputToken,
      inputAmount: inputAmount.toString(),
      quotedAmount: quotedAmount.toString(),
      expectedOutput: expected,
    },
  };
}

async function sendAndWait(wallet: SodaxWallet, tx: SodaxEvmTx): Promise<{ hash: `0x${string}`; success: boolean }> {
  const hash = await wallet.sendTransaction({
    to: tx.to as `0x${string}`,
    data: tx.data as `0x${string}`,
    value: txValue(tx),
  });
  const { success } = await wallet.waitForReceipt(hash);
  return { hash, success };
}

/**
 * Executes a trade: quote, slippage, `POST /intents`, allowance check and approval when needed,
 * the create-intent transaction from the agent wallet, then `POST /submit-tx` so SODAX relays
 * the intent to a permissioned solver within the SODAX system.
 */
export async function trade(
  client: SodaxClient,
  wallet: SodaxWallet,
  params: TradeParams & { destinationAddress?: string; slippageBps: number; sonicRpcUrl?: string }
): Promise<SodaxResult> {
  assertSourceChain(params.sourceChainKey);
  const dstAddress =
    params.destinationAddress ||
    (SODAX_DEFAULT_RECIPIENT_CHAIN_KEYS.has(params.destinationChainKey) ? wallet.address : undefined);
  if (!dstAddress) {
    throw new Error(
      `A recipient address is required when trading to ${params.destinationChainKey}, because the agent wallet cannot be assumed to receive there`
    );
  }
  assertRecipient(dstAddress, params.destinationChainKey);
  // Refuses recipients whose encoding cannot be reproduced, since their calldata could not be checked.
  encodeSodaxRecipient(params.destinationChainKey, dstAddress);

  const { inputToken, outputToken } = await resolveTokens(client, params);
  const inputAmount = parseAmount(params.amount, inputToken.decimals);
  // Refuses tokens whose hub token is unknown, since the intent could not be checked.
  getHubAsset(params.sourceChainKey, inputToken.address);
  getHubAsset(params.destinationChainKey, outputToken.address);
  const quotedAmount = await fetchQuote(client, params, inputToken, outputToken, inputAmount);
  const minOutputAmount = applySlippage(quotedAmount, params.slippageBps);
  if (minOutputAmount <= 0n) {
    throw new Error(`The quoted output for ${params.amount} ${inputToken.symbol} is too small`);
  }

  const intentRequest: SodaxIntentRequest = {
    srcChainKey: params.sourceChainKey,
    dstChainKey: params.destinationChainKey,
    inputToken: inputToken.address,
    outputToken: outputToken.address,
    inputAmount: inputAmount.toString(),
    minOutputAmount: minOutputAmount.toString(),
    deadline: await client.getDeadline(DEADLINE_OFFSET_SECONDS),
    allowPartialFill: false,
    srcAddress: wallet.address,
    dstAddress,
    solver: SODAX_ANY_SOLVER,
    data: '0x',
  };

  const created = await client.createIntent(intentRequest);
  assertTxFromWallet(created.tx, wallet.address, 'trade');
  if (!created.intent || !created.relayData?.payload) {
    throw new Error('SODAX API did not return the intent and relay data');
  }
  assertIntentMatches(created.intent, intentRequest);
  // Decode the calldata: the allowlisted contract, hub wallet, tokens, amounts, deadline, networks and recipient.
  const hubWallet = await fetchHubWallet(params.sourceChainKey, wallet.address, params.sonicRpcUrl ?? SONIC_RPC_URL);
  const tradeContract = assertTradeTx(created.tx, {
    srcChainKey: params.sourceChainKey,
    dstChainKey: params.destinationChainKey,
    inputToken: inputToken.address,
    outputToken: outputToken.address,
    hubWallet,
    inputAmount,
    minOutputAmount,
    deadline: BigInt(intentRequest.deadline),
    srcAddress: wallet.address,
    dstAddress,
  });
  const expectedValue = isNativeToken(inputToken) ? inputAmount : 0n;
  if (txValue(created.tx) !== expectedValue) {
    throw new Error(
      `SODAX trade transaction value ${txValue(created.tx)} does not match the expected ${expectedValue}`
    );
  }

  if (!isNativeToken(inputToken) && !(await client.hasAllowance(intentRequest))) {
    const approval = await client.approve(intentRequest);
    const steps: Array<[string, SodaxEvmTx | undefined, bigint]> = [
      ['allowance reset', approval.resetTx, 0n],
      ['approval', approval.tx, inputAmount],
    ];
    for (const [label, tx, amount] of steps) {
      if (!tx) continue;
      assertTxFromWallet(tx, wallet.address, label);
      assertApprovalTx(tx, inputToken.address, tradeContract, amount);
      const { hash, success } = await sendAndWait(wallet, tx);
      if (!success) throw new Error(`The ${label} transaction ${hash} failed`);
    }
  }

  let txHash: `0x${string}`;
  try {
    txHash = await wallet.sendTransaction({
      to: created.tx.to as `0x${string}`,
      data: created.tx.data as `0x${string}`,
      value: txValue(created.tx),
    });
  } catch (error) {
    // The node may have accepted the transaction before the call failed, and there is no hash to check.
    const reason = error instanceof Error ? error.message : String(error);
    return {
      success: false,
      text: [
        `Sending the SODAX trade transaction on ${params.sourceChainKey} failed (${reason}), and it may still have been broadcast.`,
        `Do NOT call SODAX_TRADE again for this trade. Check the agent wallet's recent transactions on ${params.sourceChainKey} first.`,
      ].join('\n'),
      values: { sodaxSourceChain: params.sourceChainKey, sodaxTradeStatus: 'unknown_if_sent' },
      data: {
        status: 'unknown_if_sent',
        sourceChainKey: params.sourceChainKey,
        destinationChainKey: params.destinationChainKey,
        error: reason,
      },
    };
  }
  const submission = {
    txHash,
    srcChainKey: params.sourceChainKey,
    walletAddress: wallet.address,
    intent: created.intent,
    relayData: created.relayData.payload,
  };
  let reverted = false;
  try {
    reverted = !(await wallet.waitForReceipt(txHash)).success;
    if (!reverted) await client.submitTx(submission);
  } catch (error) {
    // The trade transaction was broadcast: never lose its hash or let the agent trade again.
    const reason = error instanceof Error ? error.message : String(error);
    return {
      success: false,
      text: [
        `The SODAX trade transaction ${txHash} was sent on ${params.sourceChainKey}, but it was not handed to SODAX for relaying: ${reason}`,
        `Do NOT call SODAX_TRADE again for this trade. Ask for the status of ${txHash} on ${params.sourceChainKey}; if SODAX does not know it, resubmit it to POST /submit-tx with the body in the action data, or cancel the intent through SODAX to recover the funds.`,
      ].join('\n'),
      values: { sodaxTxHash: txHash, sodaxSourceChain: params.sourceChainKey, sodaxTradeStatus: 'sent_not_relayed' },
      data: {
        status: 'sent_not_relayed',
        txHash,
        sourceChainKey: params.sourceChainKey,
        destinationChainKey: params.destinationChainKey,
        error: reason,
        submission,
      },
    };
  }
  if (reverted) throw new Error(`The trade transaction ${txHash} reverted`);

  const expected = formatUnits(quotedAmount, outputToken.decimals);
  const minimum = formatUnits(minOutputAmount, outputToken.decimals);
  return {
    text: [
      `Submitted a SODAX trade of ${params.amount} ${inputToken.symbol} on ${params.sourceChainKey} for ${outputToken.symbol} on ${params.destinationChainKey}.`,
      `- Transaction: ${txHash}`,
      `- Expected output: ${expected} ${outputToken.symbol} (minimum ${minimum})`,
      `- Recipient: ${dstAddress}`,
      `Settlement is asynchronous; ask for the status of ${txHash} to follow it.`,
    ].join('\n'),
    values: { sodaxTxHash: txHash, sodaxSourceChain: params.sourceChainKey, sodaxTradeStatus: 'submitted' },
    data: {
      status: 'submitted',
      txHash,
      sourceChainKey: params.sourceChainKey,
      destinationChainKey: params.destinationChainKey,
      inputAmount: inputAmount.toString(),
      quotedAmount: quotedAmount.toString(),
      minOutputAmount: minOutputAmount.toString(),
      recipient: dstAddress,
    },
  };
}

/** Reports the status of a trade from its source-network transaction hash. */
export async function tradeStatus(client: SodaxClient, txHash: string, sourceChainKey: string): Promise<SodaxResult> {
  if (!/^0x[a-fA-F0-9]{64}$/.test(txHash)) {
    throw new Error(`Invalid transaction hash ${txHash}`);
  }
  const response = await client.getTradeStatus(txHash, sourceChainKey).catch((error: unknown) => {
    if (error instanceof SodaxApiError && error.status === 404) return undefined;
    throw error;
  });
  if (!response) {
    return {
      text: `SODAX has no trade ${txHash} on ${sourceChainKey}. Check the network, or wait a few seconds if it was just sent.`,
      values: { sodaxTradeStatus: 'not_found' },
      data: { txHash, sourceChainKey, status: 'not_found' },
    };
  }
  const data = response.data ?? {};
  const status = data.status ?? 'unknown';
  const lines = [`SODAX trade ${txHash} on ${sourceChainKey}: ${status}`];
  if (status === 'solved') {
    lines.push('A solver filled the intent; funds on the destination network can take a few minutes to arrive.');
  } else if (status === 'failed') {
    lines.push(`The trade failed: ${data.userMessage ?? data.failureReason ?? 'no reason given'}`);
    if (data.intentCancelled !== true) {
      lines.push('The intent may still be open; it can be cancelled through SODAX to recover the funds.');
    }
  } else {
    lines.push('The trade is still in progress. Check again in a few seconds.');
  }
  if (data.result?.fillTxHash) lines.push(`- Fill transaction: ${data.result.fillTxHash}`);
  return {
    text: lines.join('\n'),
    values: { sodaxTradeStatus: status },
    data: { txHash, sourceChainKey, status, ...data },
  };
}
