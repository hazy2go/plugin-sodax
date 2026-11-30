import { encodeFunctionData, erc20Abi } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  applySlippage,
  assertApprovalTx,
  assertTxFromWallet,
  findToken,
  parseAmount,
  parseSlippageBps,
  assertInMessage,
  assertRecipient,
  resolveChainKey,
} from '../validation';
import { BASE_USDC, TOKENS, WALLET } from './helpers';

const ROUTER = '0x2222222222222222222222222222222222222222';

const approve = (spender: string, amount: bigint) =>
  encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender as `0x${string}`, amount] });

describe('resolveChainKey', () => {
  it('maps network names to SODAX chain keys', () => {
    expect(resolveChainKey('Base')).toBe('0x2105.base');
    expect(resolveChainKey(' arbitrum ')).toBe('0xa4b1.arbitrum');
    expect(resolveChainKey('BNB Chain')).toBe('0x38.bsc');
    expect(resolveChainKey('Solana')).toBe('solana');
  });

  it('passes chain keys through and treats empty values as unset', () => {
    expect(resolveChainKey('0x89.polygon')).toBe('0x89.polygon');
    expect(resolveChainKey('')).toBeUndefined();
    expect(resolveChainKey('null')).toBeUndefined();
    expect(resolveChainKey(undefined)).toBeUndefined();
  });
});

describe('findToken', () => {
  const tokens = TOKENS['0x2105.base'];

  it('finds tokens by symbol or address, case-insensitively for EVM', () => {
    expect(findToken(tokens, 'usdc', 'base').address).toBe(BASE_USDC);
    expect(findToken(tokens, BASE_USDC.toLowerCase(), 'base').symbol).toBe('USDC');
  });

  it('matches non-EVM addresses exactly', () => {
    const sol = TOKENS.solana;
    expect(findToken(sol, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'solana').symbol).toBe('USDC');
    expect(() => findToken(sol, 'epjfwdd5aufqssqem2qn1xzybapc8g4wegGkZwyTDt1v', 'solana')).toThrow(/not supported/);
  });

  it('rejects unknown and ambiguous symbols', () => {
    expect(() => findToken(tokens, 'DOGE', 'base')).toThrow(/not supported by SODAX on base/);
    const dupes = [...tokens, { symbol: 'USDC', address: '0x3333333333333333333333333333333333333333', decimals: 6 }];
    expect(() => findToken(dupes, 'USDC', 'base')).toThrow(/several tokens/);
  });
});

describe('parseAmount', () => {
  it('parses whole units into base units', () => {
    expect(parseAmount('10', 6)).toBe(10_000_000n);
    expect(parseAmount('0.5', 18)).toBe(500_000_000_000_000_000n);
  });

  it('rejects zero, negatives, junk and excess decimals', () => {
    expect(() => parseAmount('0', 6)).toThrow(/greater than zero/);
    expect(() => parseAmount('-1', 6)).toThrow(/positive decimal/);
    expect(() => parseAmount('1e6', 6)).toThrow(/positive decimal/);
    expect(() => parseAmount(undefined, 6)).toThrow(/positive decimal/);
    expect(() => parseAmount('0.0000001', 6)).toThrow(/more than 6 decimals/);
  });
});

describe('slippage', () => {
  it('defaults and bounds the setting', () => {
    expect(parseSlippageBps(undefined, 100)).toBe(100);
    expect(parseSlippageBps('50', 100)).toBe(50);
    expect(() => parseSlippageBps('5001', 100)).toThrow(/between 0 and 5000/);
    expect(() => parseSlippageBps('1.5', 100)).toThrow(/between 0 and 5000/);
    expect(() => parseSlippageBps('600', 100, 500)).toThrow(/between 0 and 500 /);
  });

  it('applies slippage with integer math', () => {
    expect(applySlippage(9_993_557n, 100)).toBe(9_893_621n);
    expect(applySlippage(1000n, 0)).toBe(1000n);
  });
});

describe('transaction checks', () => {
  it('requires a complete transaction from the wallet', () => {
    expect(() => assertTxFromWallet({ to: ROUTER, data: '0x1' }, WALLET, 'trade')).not.toThrow();
    expect(() => assertTxFromWallet(undefined, WALLET, 'trade')).toThrow(/incomplete trade/);
    expect(() => assertTxFromWallet({ to: ROUTER, data: '0x1', from: ROUTER }, WALLET, 'trade')).toThrow(
      /not from the agent wallet/
    );
    expect(() => assertTxFromWallet({ to: ROUTER, data: '0x1', value: '-1' }, WALLET, 'trade')).toThrow(
      /invalid value/
    );
  });

  it('accepts only an exact ERC20 approval of the input token to the trade contract', () => {
    const good = { to: BASE_USDC, data: approve(ROUTER, 5n), value: '0' };
    expect(() => assertApprovalTx(good, BASE_USDC, ROUTER, 5n)).not.toThrow();
    expect(() => assertApprovalTx({ ...good, value: '1' }, BASE_USDC, ROUTER, 5n)).toThrow(/native value/);
    expect(() => assertApprovalTx({ ...good, to: ROUTER }, BASE_USDC, ROUTER, 5n)).toThrow(/does not target/);
    expect(() => assertApprovalTx({ ...good, data: approve(WALLET, 5n) }, BASE_USDC, ROUTER, 5n)).toThrow(/spender/);
    expect(() => assertApprovalTx({ ...good, data: approve(ROUTER, 2n ** 256n - 1n) }, BASE_USDC, ROUTER, 5n)).toThrow(
      /approval amount/
    );
    const transfer = encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [ROUTER, 5n] });
    expect(() => assertApprovalTx({ ...good, data: transfer }, BASE_USDC, ROUTER, 5n)).toThrow(/not an ERC20 approve/);
  });
});

describe('assertRecipient', () => {
  it('accepts well-formed recipients per network', () => {
    expect(() => assertRecipient(WALLET, '0x2105.base')).not.toThrow();
    expect(() => assertRecipient('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', 'solana')).not.toThrow();
    expect(() => assertRecipient(`0x${'ab'.repeat(32)}`, 'sui')).not.toThrow();
  });

  it('rejects malformed recipients', () => {
    expect(() => assertRecipient('0x1234', '0x2105.base')).toThrow(/not a valid recipient/);
    expect(() => assertRecipient(WALLET, 'solana')).toThrow(/not a valid recipient/);
    expect(() => assertRecipient('bob', 'sui')).toThrow(/not a valid recipient/);
    expect(() => assertRecipient('a', 'near')).toThrow(/not a valid recipient/);
  });
});

describe('assertInMessage', () => {
  it('accepts values written in the message', () => {
    expect(() =>
      assertInMessage('Trade 1,000 USDC to 9WzD', { amount: '1000', destinationAddress: '9WzD' })
    ).not.toThrow();
    expect(() => assertInMessage('swap 0.5 ETH.', { amount: '0.5', inputToken: 'ETH' })).not.toThrow();
    expect(() => assertInMessage('swap $10 of usdc', { amount: '10', inputToken: 'USDC' })).not.toThrow();
    expect(() =>
      assertInMessage(`send 1 ETH to ${WALLET.toUpperCase().replace('0X', '0x')}`, {
        amount: '1',
        destinationAddress: WALLET,
      })
    ).not.toThrow();
    expect(() =>
      assertInMessage('Trade 5 USDC on Base for SOL on Solana', {
        amount: '5',
        inputToken: 'USDC',
        outputToken: 'SOL',
        sourceChain: '0x2105.base',
        destinationChain: 'solana',
      })
    ).not.toThrow();
    expect(() =>
      assertInMessage('move 5 USDC from arb to bnb chain', { sourceChain: 'Arbitrum', destinationChain: 'bsc' })
    ).not.toThrow();
  });

  it('rejects values that are not in the message', () => {
    expect(() => assertInMessage('swap 10 USDC', { amount: '100' })).toThrow(/amount/);
    expect(() => assertInMessage('swap 10.5 USDC', { amount: '10' })).toThrow(/amount/);
    expect(() => assertInMessage('swap 1 USDC to 0x10abc', { amount: '10' })).toThrow(/amount/);
    expect(() => assertInMessage('swap 10 USDC', { amount: '10', destinationAddress: 'abc' })).toThrow(/recipient/);
    expect(() => assertInMessage('swap 10 USDC to 9WzDXwBb', { amount: '10', destinationAddress: '9WzD' })).toThrow(
      /recipient/
    );
    expect(() => assertInMessage('swap 10 USDC', { amount: '1.0)|(10' })).toThrow(/amount/);
    expect(() => assertInMessage('swap 10 USDC', { inputToken: 'USDT' })).toThrow(/token to sell/);
    expect(() => assertInMessage('swap 10 USDCX', { inputToken: 'USDC' })).toThrow(/token to sell/);
    expect(() => assertInMessage('swap 10 USDC for ETH', { outputToken: 'SOL' })).toThrow(/token to receive/);
    expect(() => assertInMessage('swap 10 USDC on Base', { destinationChain: 'solana' })).toThrow(/network/);
    expect(() => assertInMessage('swap 10x USDC', { amount: '10' })).toThrow(/amount/);
    expect(() => assertInMessage('swap 1e3 USDC', { amount: '1' })).toThrow(/amount/);
    expect(() => assertInMessage('swap 10-20 USDC', { amount: '20' })).toThrow(/amount/);
    expect(() =>
      assertInMessage('swap 1 ETH to SOL', { inputToken: 'ETH', outputToken: 'SOL', destinationChain: 'solana' })
    ).toThrow(/network/);
    expect(() =>
      assertInMessage('swap 1 ETH to SOL', { inputToken: 'ETH', outputToken: 'SOL', sourceChain: 'ethereum' })
    ).toThrow(/network/);
  });
});
