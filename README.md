# plugin-sodax

ElizaOS plugin that lets an agent quote and execute trades through [the SODAX API](https://docs.sodax.com/developers/http-api/swaps), on the same network or cross-network, and check their status. A trade starts from the agent's wallet on an EVM network (Base, Arbitrum, Ethereum and others) and can settle on any network SODAX supports, including Solana, Sui, Stellar, NEAR and Bitcoin. The trade is created as an intent and filled by a permissioned solver within the SODAX system.

The plugin calls the public SODAX Swaps HTTP API with `fetch` and signs with [viem](https://viem.sh). It adds no other runtime dependency.

## Actions

| Action | What it does | Needs a key |
|---|---|---|
| `SODAX_GET_TOKENS` | Lists the tokens SODAX can trade on a network (symbol, address, decimals), or every supported network | No |
| `SODAX_GET_QUOTE` | Quotes a trade, e.g. "10 USDC on Base to USDC on Solana". Sends nothing | No |
| `SODAX_TRADE` | Executes a trade from the agent wallet. Sends an ERC20 approval first when the allowance is too low | Yes |
| `SODAX_TRADE_STATUS` | Reports whether a trade is in progress, `solved` or `failed`, from its source transaction hash. `solved` means a solver filled the intent; funds on the destination network can take a few minutes to arrive | No |

The `SODAX_WALLET` provider tells the agent which wallet trades are sent from and the default source network.

Each action reads the request from the conversation with the agent's small text model, so users can write "How much SOL do I get for 0.01 ETH from Base to Solana?" or "Trade 10 USDC on Base for USDC on Arbitrum". Networks can be named (Base, Arbitrum, Solana) or given as SODAX chain keys (`0x2105.base`, `0xa4b1.arbitrum`, `solana`).

### How a trade runs

1. Look up both tokens on their networks with `GET /tokens/:chainKey` and get a quote with `POST /quote`.
2. Set the minimum output to the quote minus the slippage (default 1%) and get a deadline 5 minutes ahead with `GET /deadline`.
3. Build the intent and its transaction with `POST /intents`.
4. For ERC20 inputs, check the allowance with `POST /allowance/check` and, if it is too low, send the approval from `POST /approve`.
5. Send the create-intent transaction from the agent wallet and wait for its receipt.
6. Hand the transaction to SODAX with `POST /submit-tx`, retrying on 429, 5xx and network errors for about a minute (honoring `Retry-After`; a `Retry-After` over 30 seconds ends the retries). Other errors, a non-JSON answer, and a `200` answer with `success: false`, are not retried. A permissioned solver within the SODAX system fills the intent on the destination network.
7. `SODAX_TRADE_STATUS` reads `GET /submit-tx/status`.

The plugin checks what the API returns before it signs anything:

- **Contract allowlist.** The trade transaction must call the SODAX contract of the source network: the asset manager from the official `@sodax/types` config (e.g. `0x348B…7Bc3` on Base, Arbitrum, Optimism, BNB Chain and Polygon), or the hub intents contract `0x6382…96ef` on Sonic. Any other `to` is refused.
- **Approvals.** An approval is a plain ERC20 `approve` of exactly the input amount, on the input token, with that same allowlisted contract as spender and no native value.
- **Calldata.** The trade transaction is decoded with the SODAX contract ABIs (`transfer(address,bytes,uint256,bytes)`, selector `0xc6b4180b`, with the nested hub calls: at most one `approve` of the input amount to the hub intents contract, then `createIntent` on it; `createIntent` directly on Sonic). It must move exactly the requested input token and amount to the wallet's own hub wallet, and the intent must be created by that hub wallet with the hub tokens of the requested input and output, the requested input amount, minimum output, deadline, source and destination network, the wallet as sender, the requested recipient, no partial fills, no solver restriction and empty `data`. Recipients are encoded the way the SODAX SDK does for EVM networks, Hedera, Solana, Sui, Stellar (`G…` accounts), Stacks (standard principals), ICON, NEAR, Injective and Bitcoin; trades to other networks are refused because the recipient cannot be checked.
- **Hub wallet and hub tokens.** The hub wallet is read from Sonic the way the SODAX SDK does (`getDeployedAddress` on the hub wallet factory, or on the wallet router for Sonic), so it does not come from the API; set `SODAX_RPC_URL_SONIC` to use your own Sonic RPC. Hub tokens come from the `@sodax/types` token list bundled with the plugin; tokens missing from it are refused.
- **Sender and value.** Any `from` address on a transaction is the agent wallet (viem always signs with the agent account). The trade transaction carries native value only for a native input, and then exactly the input amount.
- **Intent echo.** The intent object the API returns for relaying matches the request too.

Recipient addresses are checked against the destination network's address format. In chat, the values the model extracts must appear in the latest message of the user asking to trade: the amount as a whole number (not part of a longer number, a range, an address or a word such as `10x`), the recipient address exactly, the input and output tokens as whole words, and any source or destination network by name, alias or chain key. Network aliases include common words (`base`, `near`, `icon`, `mainnet`); a word that is also one of the trade's token symbols (`ETH`, `SOL`) does not count as naming a network. These checks make it harder to slip a value from another participant's message into a trade, but they match words, not meaning: a message that happens to contain the word still passes, and a user can paste a value copied from someone else.

If the receipt wait or the hand-off to SODAX fails after the trade transaction was broadcast, `SODAX_TRADE` does not throw: it returns `success: false` with `status: sent_not_relayed`, the transaction hash, the full `POST /submit-tx` body, and an explicit "Do NOT call SODAX_TRADE again". If sending the trade transaction itself throws, it returns `success: false` with `status: unknown_if_sent` and the same warning, since the node may have accepted it.

## Networks

A trade can start on Ethereum, Base, Arbitrum, Optimism, Polygon, BNB Chain, Avalanche, Sonic, HyperEVM, LightLink, Redbelly, Kaia or Robinhood Chain. It can settle on any network SODAX supports, including Solana, Sui, Stellar, NEAR, Injective, ICON, Stacks, Bitcoin and Hedera. Ask the agent "Which networks does SODAX support?" for the live list. SODAX runs on mainnet only.

For a destination on a non-EVM network or Hedera, include the recipient address in the request ("…send it to 9WzD…"); receiving on Hedera can need an associated Hedera account, so the agent wallet is not assumed. For the other EVM destinations the recipient defaults to the agent wallet.

## Installation

```bash
bun add github:hazy2go/plugin-sodax
```

Add the plugin to your character:

```json
{
  "name": "Trader",
  "plugins": ["@elizaos/plugin-sql", "@elizaos/plugin-openai", "plugin-sodax"],
  "settings": {
    "secrets": {
      "SODAX_EVM_PRIVATE_KEY": "0x..."
    },
    "SODAX_TRADE_ALLOWED_ENTITIES": "<your entity id>",
    "SODAX_SOURCE_CHAIN": "base"
  }
}
```

Or register it in code:

```typescript
import { sodaxPlugin } from 'plugin-sodax';

export const projectAgent = { character, plugins: [sodaxPlugin] };
```

## Configuration

| Setting | Default | Description |
|---|---|---|
| `SODAX_EVM_PRIVATE_KEY` | `EVM_PRIVATE_KEY` | 0x-prefixed private key of the wallet that sends trades. Without it the plugin is read-only |
| `SODAX_TRADE_ALLOWED_ENTITIES` | none | Comma-separated entity IDs allowed to trigger trades. Trades are refused for everyone unless this lists the sender or `SODAX_TRADE_ALLOW_ANYONE` is `true` |
| `SODAX_TRADE_ALLOW_ANYONE` | `false` | Set to `true` to let anyone who can message the agent trigger trades when `SODAX_TRADE_ALLOWED_ENTITIES` is unset. Only for single-user setups |
| `SODAX_SOURCE_CHAIN` | `0x2105.base` | Network trades start from when the user names none |
| `SODAX_SLIPPAGE_BPS` | `100` | Default maximum slippage in basis points (100 = 1%, at most 5000). A chat message may ask for up to 5%, or up to this value if it is higher |
| `SODAX_RPC_URL_<CHAIN>` | public RPC | RPC URL of a source network, named by the last part of its chain key: `SODAX_RPC_URL_BASE`, `SODAX_RPC_URL_ARBITRUM`, `SODAX_RPC_URL_ETHEREUM`, `SODAX_RPC_URL_AVAX`. `SODAX_RPC_URL_SONIC` is also used to read the wallet's hub wallet before every trade |
| `SODAX_API_KEY` | none | SODAX partner API key from the [partner portal](https://portal.sodax.com), sent as `x-api-key`. The public API accepts requests without one today |
| `SODAX_API_URL` | `https://api.sodax.com/v1/swaps` | Base URL of the SODAX Swaps API |

Use a wallet made for the agent and fund it only with what the agent may trade. The wallet pays gas on the source network. `SODAX_TRADE` is only offered when a key is set and the sender may trade; trading is denied by default. Its description tells the model to quote first and to trade only when the user explicitly asks. Set `SODAX_TRADE_ALLOWED_ENTITIES` to your own entity ID so only you can trigger trades. Entity IDs are the ElizaOS UUIDs of message senders (`message.entityId`), not Discord or Telegram user IDs; read yours from the agent's logs or the entity list in the ElizaOS web UI.

## Development

```bash
npm install
npm run build      # tsup -> dist/
npm test           # vitest unit tests, API and wallet mocked
npm run lint       # prettier --check and tsc --noEmit
```

`dist/` is committed so the plugin installs straight from GitHub with bun, npm or pnpm. Run `npm run build` and commit `dist/` with every source change.

The unit tests cover token and network resolution, amount, slippage and recipient parsing, the trade flow, the contract allowlist and calldata checks with tampered-calldata refusals, recipient encodings against live API calldata, intent and approval checks and refusals, `/submit-tx` retries and recovery after broadcast, the trade allowlist, status reporting, and each action handler with a mocked runtime.

## License

MIT
