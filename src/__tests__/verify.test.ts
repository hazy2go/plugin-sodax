import { describe, expect, it } from 'vitest';
import { SODAX_TRADE_CONTRACTS, assertTradeTx, encodeSodaxRecipient, getTradeContract } from '../verify';
import { SODAX_SOURCE_CHAINS } from '../constants';
import { parseRetryAfter } from '../client';
import { ARB_USDC, ASSET_MANAGER, BASE_USDC, HUB_WALLET, WALLET, tradeCalldata } from './helpers';

describe('encodeSodaxRecipient', () => {
  it('encodes recipients exactly like the SODAX API calldata', () => {
    // Expected bytes were read from live POST /intents calldata on 2026-11-30.
    const vectors: Array<[string, string, string]> = [
      [
        'solana',
        '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM',
        '0x7e8c088760bfde1dddcf32c17f209b8242ee52aaf131facd88d0ea2c6d0b06f2',
      ],
      ['sui', `0x${'ab'.repeat(32)}`, `0x${'ab'.repeat(32)}`],
      [
        'stellar',
        'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
        '0x0000001200000000000000003b9911380efe988ba0a8900eb1cfe44f366f7dbe946bed077240f7f624df15c5',
      ],
      ['near', 'alice.near', '0x616c6963652e6e656172'],
      [
        'injective-1',
        'inj1dg6tm62uup53wn2kn97caeqfwt0sukx3qjk8rw',
        '0x696e6a31646736746d36327575703533776e326b6e3937636165716677743073756b7833716a6b387277',
      ],
      ['0x1.icon', `hx${'12'.repeat(20)}`, `0x00${'12'.repeat(20)}`],
      ['stacks', 'SP3031RGK734636C8KGW2Y76TEQBTVX59Q472EQH0', '0x0516c030e21338c86199889c382f1cda75d7adf4a9b9'],
      ['hedera', `0x${'22'.repeat(20)}`, `0x${'22'.repeat(20)}`],
      [
        'bitcoin',
        'BC1QAR0SRRR7XFKVY5L643LYDNW9RE59GTZZWF5MDQ',
        `0x${Buffer.from('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq').toString('hex')}`,
      ],
    ];
    for (const [chain, address, bytes] of vectors) {
      expect(encodeSodaxRecipient(chain, address)).toBe(bytes);
    }
  });

  it('refuses bad checksums and networks whose encoding is unknown', () => {
    expect(() => encodeSodaxRecipient('stellar', 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVA')).toThrow(
      /checksum/
    );
    expect(() => encodeSodaxRecipient('stacks', 'SP3031RGK734636C8KGW2Y76TEQBTVX59Q472EQH1')).toThrow(/checksum/);
    expect(() => encodeSodaxRecipient('solana', 'abc')).toThrow(/Solana/);
    expect(() => encodeSodaxRecipient('tron', 'T1')).toThrow(/cannot be verified/);
    expect(() => encodeSodaxRecipient('near', 'Alice.near')).toThrow(/NEAR/);
    expect(() => encodeSodaxRecipient('injective-1', 'inj1short')).toThrow(/Injective/);
    expect(() => encodeSodaxRecipient('bitcoin', 'bc1qBAD')).toThrow(/Bitcoin/);
  });
});

describe('assertTradeTx', () => {
  const body = {
    srcChainKey: '0x2105.base',
    dstChainKey: '0xa4b1.arbitrum',
    inputToken: BASE_USDC,
    outputToken: ARB_USDC,
    inputAmount: '10000000',
    minOutputAmount: '9893621',
    deadline: '1764500000',
    srcAddress: WALLET,
    dstAddress: WALLET,
  };
  const expected = {
    srcChainKey: '0x2105.base',
    dstChainKey: '0xa4b1.arbitrum',
    inputToken: BASE_USDC,
    inputAmount: 10_000_000n,
    minOutputAmount: 9_893_621n,
    deadline: 1_764_500_000n,
    srcAddress: WALLET,
    dstAddress: WALLET,
    outputToken: ARB_USDC,
    hubWallet: HUB_WALLET,
  };

  it('accepts the SODAX calldata shape and returns the allowlisted contract', () => {
    expect(assertTradeTx({ to: ASSET_MANAGER.toLowerCase(), data: tradeCalldata(body) }, expected)).toBe(ASSET_MANAGER);
  });

  it('has a contract for every source network and none for others', () => {
    for (const chain of Object.keys(SODAX_SOURCE_CHAINS)) expect(SODAX_TRADE_CONTRACTS[chain]).toMatch(/^0x/);
    expect(() => getTradeContract('hedera')).toThrow(/No known SODAX trade contract/);
  });
});

describe('parseRetryAfter', () => {
  it('reads seconds or an HTTP date', () => {
    expect(parseRetryAfter('3')).toBe(3000);
    expect(parseRetryAfter('1.5')).toBe(1500);
    expect(parseRetryAfter(new Date(Date.now() - 1000).toUTCString())).toBe(0);
    expect(parseRetryAfter('soon')).toBeUndefined();
    expect(parseRetryAfter(null)).toBeUndefined();
  });
});
