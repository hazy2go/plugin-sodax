// src/index.ts
import { privateKeyToAccount as privateKeyToAccount2 } from "viem/accounts";

// src/actions.ts
import {
  ModelType,
  composePromptFromState,
  logger,
  parseKeyValueXml
} from "@elizaos/core";

// src/sodax.ts
import { formatUnits } from "viem";

// src/constants.ts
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
  sonic
} from "viem/chains";
var SODAX_API_URL = "https://api.sodax.com/v1/swaps";
var SODAX_SOURCE_CHAINS = {
  ethereum: mainnet,
  "0xa.optimism": optimism,
  "0x38.bsc": bsc,
  "0x89.polygon": polygon,
  sonic,
  redbelly: redbellyMainnet,
  hyper: hyperEvm,
  lightlink: lightlinkPhoenix,
  robinhood,
  "0x2019.kaia": kaia,
  "0x2105.base": base,
  "0xa4b1.arbitrum": arbitrum,
  "0xa86a.avax": avalanche
};
var SODAX_EVM_CHAIN_KEYS = /* @__PURE__ */ new Set([...Object.keys(SODAX_SOURCE_CHAINS), "hedera"]);
var SODAX_DEFAULT_RECIPIENT_CHAIN_KEYS = new Set(Object.keys(SODAX_SOURCE_CHAINS));
var SODAX_CHAIN_ALIASES = {
  eth: "ethereum",
  ethereum: "ethereum",
  mainnet: "ethereum",
  optimism: "0xa.optimism",
  op: "0xa.optimism",
  bsc: "0x38.bsc",
  bnb: "0x38.bsc",
  "bnb chain": "0x38.bsc",
  "bnb smart chain": "0x38.bsc",
  polygon: "0x89.polygon",
  matic: "0x89.polygon",
  pol: "0x89.polygon",
  sonic: "sonic",
  redbelly: "redbelly",
  hyperevm: "hyper",
  hyperliquid: "hyper",
  hyper: "hyper",
  lightlink: "lightlink",
  robinhood: "robinhood",
  "robinhood chain": "robinhood",
  kaia: "0x2019.kaia",
  base: "0x2105.base",
  arbitrum: "0xa4b1.arbitrum",
  arb: "0xa4b1.arbitrum",
  "arbitrum one": "0xa4b1.arbitrum",
  avalanche: "0xa86a.avax",
  avax: "0xa86a.avax",
  solana: "solana",
  sol: "solana",
  sui: "sui",
  stellar: "stellar",
  xlm: "stellar",
  near: "near",
  injective: "injective-1",
  icon: "0x1.icon",
  stacks: "stacks",
  bitcoin: "bitcoin",
  btc: "bitcoin",
  hedera: "hedera"
};
var DEFAULT_SOURCE_CHAIN = "0x2105.base";
var SODAX_NATIVE_TOKEN_ADDRESS = "0x0000000000000000000000000000000000000000";
var SODAX_ANY_SOLVER = "0x0000000000000000000000000000000000000000";
var DEFAULT_SLIPPAGE_BPS = 100;
var MAX_CHAT_SLIPPAGE_BPS = 500;
var MAX_SLIPPAGE_BPS = 5e3;
var DEADLINE_OFFSET_SECONDS = 300;
var REQUEST_TIMEOUT_MS = 2e4;

// src/client.ts
var SodaxApiError = class extends Error {
  constructor(message, status, retryAfterMs) {
    super(message);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
  status;
  retryAfterMs;
};
var SUBMIT_ATTEMPTS = 7;
var MAX_RETRY_DELAY_MS = 3e4;
var SodaxSubmitRejectedError = class extends Error {
};
function parseRetryAfter(value) {
  if (!value) return void 0;
  if (/^\d+$/.test(value.trim())) return Number(value.trim()) * 1e3;
  const date = Date.parse(value);
  return Number.isNaN(date) ? void 0 : Math.max(0, date - Date.now());
}
function isRetryable(error) {
  if (error instanceof SodaxApiError) return error.status === 429 || error.status >= 500;
  return !(error instanceof SodaxSubmitRejectedError);
}
var sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
var SodaxClient = class {
  baseUrl;
  #apiKey;
  #retryDelayMs;
  constructor(options = {}) {
    this.baseUrl = (options.baseUrl || SODAX_API_URL).replace(/\/+$/, "");
    this.#apiKey = options.apiKey || void 0;
    this.#retryDelayMs = options.retryDelayMs ?? 1e3;
  }
  async request(path, body) {
    const headers = { accept: "application/json" };
    if (body !== void 0) headers["content-type"] = "application/json";
    if (this.#apiKey) headers["x-api-key"] = this.#apiKey;
    const response = await fetch(`${this.baseUrl}${path}`, {
      method: body === void 0 ? "GET" : "POST",
      headers,
      body: body === void 0 ? void 0 : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    const text = await response.text();
    let json;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = void 0;
    }
    const route = path.split("?")[0];
    if (!response.ok) {
      const message = json && typeof json === "object" && "message" in json ? String(json.message) : text.slice(0, 200);
      throw new SodaxApiError(
        `SODAX API ${route} returned ${response.status}: ${message}`,
        response.status,
        parseRetryAfter(response.headers.get("retry-after"))
      );
    }
    if (json === void 0) {
      throw new Error(`SODAX API ${route} returned a non-JSON response`);
    }
    return json;
  }
  getAllTokens() {
    return this.request("/tokens");
  }
  async getTokens(chainKey) {
    const tokens = await this.request(`/tokens/${encodeURIComponent(chainKey)}`);
    return Array.isArray(tokens) ? tokens : [];
  }
  async getQuote(request) {
    const quote2 = await this.request("/quote", request);
    if (!quote2.quotedAmount || !/^\d+$/.test(quote2.quotedAmount)) {
      throw new Error("SODAX API returned no quoted amount");
    }
    return BigInt(quote2.quotedAmount);
  }
  async getDeadline(offsetSeconds) {
    const { deadline } = await this.request(`/deadline?offsetSeconds=${offsetSeconds}`);
    if (deadline === void 0 || !/^\d+$/.test(String(deadline))) {
      throw new Error("SODAX API returned no deadline");
    }
    return String(deadline);
  }
  createIntent(request) {
    return this.request("/intents", request);
  }
  async hasAllowance(request) {
    const { valid } = await this.request("/allowance/check", request);
    return valid === true;
  }
  approve(request) {
    return this.request("/approve", request);
  }
  async submitTx(body) {
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await this.request("/submit-tx", body);
        if (response.success === false) {
          throw new SodaxSubmitRejectedError(
            `SODAX API /submit-tx did not accept the trade: ${response.message ?? "no reason given"}`
          );
        }
        return;
      } catch (error) {
        if (!isRetryable(error) || attempt >= SUBMIT_ATTEMPTS) throw error;
        const retryAfterMs = error instanceof SodaxApiError ? error.retryAfterMs : void 0;
        await sleep(Math.min(retryAfterMs ?? this.#retryDelayMs * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS));
      }
    }
  }
  getTradeStatus(txHash, srcChainKey) {
    return this.request(
      `/submit-tx/status?txHash=${encodeURIComponent(txHash)}&srcChainKey=${encodeURIComponent(srcChainKey)}`
    );
  }
};

// src/validation.ts
import { decodeFunctionData, erc20Abi, isAddress, parseUnits } from "viem";
function resolveChainKey(input) {
  const trimmed = input?.trim();
  if (!trimmed || trimmed.toLowerCase() === "null") return void 0;
  return SODAX_CHAIN_ALIASES[trimmed.toLowerCase()] ?? trimmed;
}
function findToken(tokens, query, chainKey) {
  const trimmed = query.trim();
  const isEvmAddress = /^0x[a-fA-F0-9]{40}$/.test(trimmed);
  const byAddress = tokens.find(
    (token) => isEvmAddress ? token.address.toLowerCase() === trimmed.toLowerCase() : token.address === trimmed
  );
  if (byAddress) return byAddress;
  const bySymbol = tokens.filter((token) => token.symbol.toLowerCase() === trimmed.toLowerCase());
  if (bySymbol.length === 1) return bySymbol[0];
  if (bySymbol.length > 1) {
    throw new Error(
      `Symbol ${trimmed} matches several tokens on ${chainKey}: ${bySymbol.map((token) => `${token.symbol} (${token.address})`).join(", ")}. Use the token address instead`
    );
  }
  throw new Error(
    `Token ${trimmed} is not supported by SODAX on ${chainKey}. Ask for the SODAX token list of ${chainKey} to see what is supported`
  );
}
function isNativeToken(token) {
  return token.address.toLowerCase() === SODAX_NATIVE_TOKEN_ADDRESS;
}
function parseAmount(amount, decimals) {
  const trimmed = amount?.trim() ?? "";
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error(`Amount must be a positive decimal number, e.g. "10" or "0.5", got "${trimmed}"`);
  }
  const fraction = trimmed.split(".")[1] ?? "";
  if (fraction.length > decimals) {
    throw new Error(`Amount ${trimmed} has more than ${decimals} decimals`);
  }
  const value = parseUnits(trimmed, decimals);
  if (value <= 0n) throw new Error("Amount must be greater than zero");
  return value;
}
function parseSlippageBps(value, fallback, max = MAX_SLIPPAGE_BPS) {
  if (value === void 0 || value === null || String(value).trim() === "") return fallback;
  const bps = Number(value);
  if (!Number.isInteger(bps) || bps < 0 || bps > max) {
    throw new Error(`Slippage must be an integer between 0 and ${max} basis points, got ${value}`);
  }
  return bps;
}
var RECIPIENT_FORMATS = {
  solana: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
  sui: /^0x[a-fA-F0-9]{64}$/,
  stellar: /^G[A-Z2-7]{55}$/,
  bitcoin: /^(bc1[a-z0-9]{11,87}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/,
  "injective-1": /^inj1[a-z0-9]{38}$/,
  "0x1.icon": /^hx[a-f0-9]{40}$/,
  stacks: /^S[PM][0-9A-Z]{38,40}$/,
  near: /^(?=.{2,64}$)([a-z0-9_-]+\.)*[a-z0-9_-]+$/
};
function assertRecipient(address, chainKey) {
  const valid = SODAX_EVM_CHAIN_KEYS.has(chainKey) ? isAddress(address, { strict: false }) : RECIPIENT_FORMATS[chainKey]?.test(address) ?? /^\S{8,}$/.test(address);
  if (!valid) throw new Error(`${address} is not a valid recipient address on ${chainKey}`);
}
function assertIntentMatches(intent, request) {
  const mismatch = (field) => {
    throw new Error(`SODAX intent ${field} does not match the request`);
  };
  if (String(intent.inputAmount) !== request.inputAmount) mismatch("inputAmount");
  if (String(intent.minOutputAmount) !== request.minOutputAmount) mismatch("minOutputAmount");
  if (intent.allowPartialFill !== request.allowPartialFill) mismatch("allowPartialFill");
  if (String(intent.solver).toLowerCase() !== request.solver.toLowerCase()) mismatch("solver");
  if (String(intent.data) !== request.data) mismatch("data");
  if (String(intent.srcAddress).toLowerCase() !== request.srcAddress.toLowerCase()) mismatch("srcAddress");
  if (SODAX_EVM_CHAIN_KEYS.has(request.dstChainKey) && String(intent.dstAddress).toLowerCase() !== request.dstAddress.toLowerCase()) {
    mismatch("dstAddress");
  }
}
var escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function hasWord(text, word) {
  return new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(word)}(?![A-Za-z0-9_])`, "i").test(text);
}
function assertInMessage(text, extracted) {
  const { amount, destinationAddress: recipient } = extracted;
  const plain = text.replace(/(\d),(?=\d{3}\b)/g, "$1");
  if (amount) {
    const written = /^\d+(\.\d+)?$/.test(amount) && new RegExp(`(?<![\\w.])${escapeRegExp(amount)}(?!\\d|\\.\\d)`).test(plain);
    if (!written) throw new Error(`Say the amount to trade (${amount}) in your own message`);
  }
  if (recipient) {
    const evm = /^0x[a-fA-F0-9]{40}$/.test(recipient);
    const written = text.split(/[^0-9A-Za-z._-]+/).some((word) => evm ? word.toLowerCase() === recipient.toLowerCase() : word === recipient);
    if (!written) throw new Error("Write the recipient address in your own message to trade to it");
  }
  for (const [label, token] of [
    ["token to sell", extracted.inputToken],
    ["token to receive", extracted.outputToken]
  ]) {
    if (token && !hasWord(text, token)) throw new Error(`Name the ${label} (${token}) in your own message`);
  }
  for (const chain of [extracted.sourceChain, extracted.destinationChain]) {
    if (!chain) continue;
    const key = resolveChainKey(chain);
    const names = [
      chain,
      ...Object.entries(SODAX_CHAIN_ALIASES).filter(([, k]) => k === key).map(([name]) => name)
    ];
    if (key) names.push(key);
    if (!names.some((name) => hasWord(text, name))) {
      throw new Error(`Name the network (${chain}) in your own message`);
    }
  }
}
function applySlippage(quotedAmount, slippageBps) {
  return quotedAmount * BigInt(1e4 - slippageBps) / 10000n;
}
function txValue(tx) {
  return BigInt(tx.value || 0);
}
function assertTxFromWallet(tx, walletAddress, label) {
  if (!tx?.to || !tx.data) {
    throw new Error(`SODAX API returned an incomplete ${label} transaction`);
  }
  if (tx.value !== void 0 && !/^\d+$/.test(String(tx.value))) {
    throw new Error(`SODAX API returned an invalid value for the ${label} transaction`);
  }
  if (tx.from && tx.from.toLowerCase() !== walletAddress.toLowerCase()) {
    throw new Error(`SODAX ${label} transaction is not from the agent wallet ${walletAddress}`);
  }
}
function assertApprovalTx(tx, tokenAddress, spender, expectedAmount) {
  if (txValue(tx) !== 0n) {
    throw new Error("SODAX approval transaction must not send native value");
  }
  if (tx.to.toLowerCase() !== tokenAddress.toLowerCase()) {
    throw new Error(`SODAX approval transaction does not target the token ${tokenAddress}`);
  }
  const decoded = decodeFunctionData({ abi: erc20Abi, data: tx.data });
  if (decoded.functionName !== "approve") {
    throw new Error("SODAX approval transaction is not an ERC20 approve call");
  }
  const [approvedSpender, approvedAmount] = decoded.args;
  if (approvedSpender.toLowerCase() !== spender.toLowerCase()) {
    throw new Error(`SODAX approval spender ${approvedSpender} does not match the trade contract ${spender}`);
  }
  if (approvedAmount !== expectedAmount) {
    throw new Error(`SODAX approval amount ${approvedAmount} does not match the expected amount ${expectedAmount}`);
  }
}

// src/verify.ts
import {
  bytesToHex,
  decodeAbiParameters,
  decodeFunctionData as decodeFunctionData2,
  erc20Abi as erc20Abi2,
  isAddress as isAddress2,
  parseAbi,
  parseAbiParameters,
  sha256,
  stringToHex
} from "viem";
var SODAX_HUB_INTENTS_CONTRACT = "0x6382D6ccD780758C5e8A6123c33ee8F4472F96ef";
var ASSET_MANAGER_SHARED = "0x348BE44F63A458be9C1b13D6fD8e99048F297Bc3";
var ASSET_MANAGER_ETHEREUM = "0x39E77f86C1B1f3fbAb362A82b49D2E86C09659B4";
var ASSET_MANAGER_ROBINHOOD = "0x0df73542cC68bDC01b361d231c60F726B0e0bC05";
var SODAX_TRADE_CONTRACTS = {
  sonic: SODAX_HUB_INTENTS_CONTRACT,
  ethereum: ASSET_MANAGER_ETHEREUM,
  redbelly: ASSET_MANAGER_ETHEREUM,
  "0xa86a.avax": "0x5bDD1E1C5173F4c912cC919742FB94A55ECfaf86",
  "0xa4b1.arbitrum": ASSET_MANAGER_SHARED,
  "0x2105.base": ASSET_MANAGER_SHARED,
  "0xa.optimism": ASSET_MANAGER_SHARED,
  "0x38.bsc": ASSET_MANAGER_SHARED,
  "0x89.polygon": ASSET_MANAGER_SHARED,
  hyper: "0xAfd6A6e4287A511D3BAAd013093815268846FBb7",
  lightlink: "0x4A1C82744cDDeE675A255fB289Cb0917A482e7C7",
  "0x2019.kaia": "0x6D2126DB97dd88AfA85127253807D04A066b6746",
  robinhood: ASSET_MANAGER_ROBINHOOD
};
var SODAX_INTENT_CHAIN_IDS = {
  "0xa86a.avax": 6n,
  "0xa4b1.arbitrum": 23n,
  "0x2105.base": 30n,
  "0x38.bsc": 4n,
  "injective-1": 19n,
  sonic: 146n,
  "0xa.optimism": 24n,
  "0x89.polygon": 5n,
  solana: 1n,
  sui: 21n,
  stellar: 27n,
  "0x1.icon": 1768124270n,
  hyper: 26745n,
  lightlink: 27756n,
  near: 15n,
  ethereum: 2n,
  bitcoin: 627463n,
  redbelly: 726564n,
  "0x2019.kaia": 27489n,
  stacks: 60n,
  hedera: 18501n,
  robinhood: 21071n
};
var EVM_RECIPIENT_CHAINS = /* @__PURE__ */ new Set([
  "sonic",
  "ethereum",
  "redbelly",
  "0xa86a.avax",
  "0xa4b1.arbitrum",
  "0x2105.base",
  "0xa.optimism",
  "0x38.bsc",
  "0x89.polygon",
  "hyper",
  "lightlink",
  "0x2019.kaia",
  "robinhood",
  "hedera"
]);
var assetManagerAbi = parseAbi(["function transfer(address token, bytes to, uint256 amount, bytes data) payable"]);
var intentsAbi = parseAbi([
  "struct Intent { uint256 intentId; address creator; address inputToken; address outputToken; uint256 inputAmount; uint256 minOutputAmount; uint256 deadline; bool allowPartialFill; uint256 srcChain; uint256 dstChain; bytes srcAddress; bytes dstAddress; address solver; bytes data; }",
  "function createIntent(Intent intent)"
]);
var hubCallsParameters = parseAbiParameters("(address,uint256,bytes)[]");
var BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
var BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
var C32_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
function base58Decode(input) {
  let value = 0n;
  for (const char of input) {
    const digit = BASE58_ALPHABET.indexOf(char);
    if (digit < 0) throw new Error(`Invalid base58 character in ${input}`);
    value = value * 58n + BigInt(digit);
  }
  const bytes = [];
  while (value > 0n) {
    bytes.unshift(Number(value & 0xffn));
    value >>= 8n;
  }
  for (const char of input) {
    if (char !== "1") break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}
function base32Decode(input) {
  let bits = 0;
  let buffer = 0;
  const bytes = [];
  for (const char of input) {
    const digit = BASE32_ALPHABET.indexOf(char);
    if (digit < 0) throw new Error(`Invalid base32 character in ${input}`);
    buffer = buffer << 5 | digit;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push(buffer >> bits & 255);
    }
  }
  return Uint8Array.from(bytes);
}
function crc16Xmodem(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 32768 ? (crc << 1 ^ 4129) & 65535 : crc << 1 & 65535;
    }
  }
  return crc;
}
function encodeStellarAccount(address) {
  const raw = base32Decode(address);
  if (!/^G[A-Z2-7]{55}$/.test(address) || raw.length !== 35 || raw[0] !== 6 << 3) {
    throw new Error(`${address} is not a Stellar account address`);
  }
  const checksum = raw[33] | raw[34] << 8;
  if (crc16Xmodem(raw.subarray(0, 33)) !== checksum) {
    throw new Error(`${address} has an invalid Stellar checksum`);
  }
  return `0x000000120000000000000000${bytesToHex(raw.subarray(1, 33)).slice(2)}`;
}
function encodeStacksPrincipal(address) {
  if (!/^S[0-9A-HJKMNP-TV-Z]{39,40}$/.test(address)) {
    throw new Error(`${address} is not a Stacks standard principal`);
  }
  const version = C32_ALPHABET.indexOf(address[1]);
  let value = 0n;
  for (const char of address.slice(2)) value = value * 32n + BigInt(C32_ALPHABET.indexOf(char));
  const hex = value.toString(16).padStart(48, "0");
  if (hex.length !== 48) throw new Error(`${address} is not a Stacks standard principal`);
  const hash160 = hex.slice(0, 40);
  const versionHex = version.toString(16).padStart(2, "0");
  const checksum = sha256(sha256(`0x${versionHex}${hash160}`)).slice(2, 10);
  if (checksum !== hex.slice(40)) throw new Error(`${address} has an invalid Stacks checksum`);
  return `0x05${versionHex}${hash160}`;
}
function encodeSodaxRecipient(chainKey, address) {
  if (EVM_RECIPIENT_CHAINS.has(chainKey)) {
    if (!isAddress2(address, { strict: false })) throw new Error(`${address} is not an EVM address`);
    return address.toLowerCase();
  }
  switch (chainKey) {
    case "solana": {
      const bytes = base58Decode(address);
      if (bytes.length !== 32) throw new Error(`${address} is not a Solana address`);
      return bytesToHex(bytes);
    }
    case "sui":
      if (!/^0x[0-9a-fA-F]{64}$/.test(address)) throw new Error(`${address} is not a full Sui address`);
      return address.toLowerCase();
    case "stellar":
      return encodeStellarAccount(address);
    case "stacks":
      return encodeStacksPrincipal(address);
    case "0x1.icon":
      if (!/^(hx|cx)[0-9a-f]{40}$/.test(address)) throw new Error(`${address} is not an ICON address`);
      return `0x${address.startsWith("cx") ? "01" : "00"}${address.slice(2)}`;
    case "near":
    case "injective-1":
      return stringToHex(address);
    case "bitcoin":
      return stringToHex(/^bc1/i.test(address) ? address.toLowerCase() : address);
    default:
      throw new Error(`Recipients on ${chainKey} cannot be verified by this plugin, so trades to it are refused`);
  }
}
var sameAddress = (a, b) => a.toLowerCase() === b.toLowerCase();
function getTradeContract(srcChainKey) {
  const contract = SODAX_TRADE_CONTRACTS[srcChainKey];
  if (!contract) throw new Error(`No known SODAX trade contract on ${srcChainKey}`);
  return contract;
}
function decodeCreateIntent(data) {
  const decoded = decodeFunctionData2({ abi: intentsAbi, data });
  return decoded.args[0];
}
function assertTradeTx(tx, expected) {
  const contract = getTradeContract(expected.srcChainKey);
  if (!sameAddress(tx.to, contract)) {
    throw new Error(
      `SODAX trade transaction targets ${tx.to}, not the SODAX contract ${contract} on ${expected.srcChainKey}`
    );
  }
  const fail = (what) => {
    throw new Error(`SODAX trade calldata does not match the request: ${what}`);
  };
  let intent;
  try {
    if (expected.srcChainKey === "sonic") {
      intent = decodeCreateIntent(tx.data);
      if (!sameAddress(intent.inputToken, expected.inputToken)) fail("input token");
    } else {
      const transfer = decodeFunctionData2({ abi: assetManagerAbi, data: tx.data });
      const [token, hubWallet, amount, data] = transfer.args;
      if (!sameAddress(token, expected.inputToken)) fail("input token");
      if (amount !== expected.inputAmount) fail("input amount");
      const [calls] = decodeAbiParameters(hubCallsParameters, data);
      if (calls.length < 1 || calls.length > 2) fail("hub calls");
      const [target, value, createIntentData] = calls[calls.length - 1];
      if (!sameAddress(target, SODAX_HUB_INTENTS_CONTRACT) || value !== 0n) fail("hub intents call");
      intent = decodeCreateIntent(createIntentData);
      if (!sameAddress(hubWallet, intent.creator)) fail("hub wallet");
      if (calls.length === 2) {
        const [approveTarget, approveValue, approveData] = calls[0];
        const approve = decodeFunctionData2({ abi: erc20Abi2, data: approveData });
        if (approve.functionName !== "approve" || approveValue !== 0n || !sameAddress(approveTarget, intent.inputToken) || !sameAddress(approve.args[0], SODAX_HUB_INTENTS_CONTRACT) || approve.args[1] !== expected.inputAmount) {
          fail("hub approval");
        }
      }
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("SODAX trade calldata")) throw error;
    throw new Error("SODAX trade calldata could not be decoded as a SODAX create-intent call");
  }
  if (intent.inputAmount !== expected.inputAmount) fail("intent input amount");
  if (intent.minOutputAmount !== expected.minOutputAmount) fail("minimum output amount");
  if (intent.deadline !== expected.deadline) fail("deadline");
  if (intent.allowPartialFill !== false) fail("partial fill");
  if (!sameAddress(intent.solver, "0x0000000000000000000000000000000000000000")) fail("solver");
  if (intent.data !== "0x") fail("intent data");
  if (intent.srcChain !== SODAX_INTENT_CHAIN_IDS[expected.srcChainKey]) fail("source network");
  if (intent.dstChain !== SODAX_INTENT_CHAIN_IDS[expected.dstChainKey]) fail("destination network");
  if (intent.srcAddress.toLowerCase() !== expected.srcAddress.toLowerCase()) fail("sender");
  if (intent.dstAddress.toLowerCase() !== encodeSodaxRecipient(expected.dstChainKey, expected.dstAddress)) {
    fail("recipient");
  }
  return contract;
}

// src/sodax.ts
function assertSourceChain(chainKey) {
  if (!SODAX_SOURCE_CHAINS[chainKey]) {
    throw new Error(
      `Trades can only start from these networks: ${Object.keys(SODAX_SOURCE_CHAINS).join(", ")}. Got ${chainKey}`
    );
  }
}
async function resolveTokens(client, params) {
  const srcTokens = await client.getTokens(params.sourceChainKey);
  const dstTokens = params.destinationChainKey === params.sourceChainKey ? srcTokens : await client.getTokens(params.destinationChainKey);
  if (dstTokens.length === 0) {
    throw new Error(`SODAX has no tokens on ${params.destinationChainKey}. Ask for the list of SODAX networks`);
  }
  return {
    inputToken: findToken(srcTokens, params.inputToken, params.sourceChainKey),
    outputToken: findToken(dstTokens, params.outputToken, params.destinationChainKey)
  };
}
async function fetchQuote(client, params, inputToken, outputToken, inputAmount) {
  return client.getQuote({
    tokenSrc: inputToken.address,
    tokenSrcChainKey: params.sourceChainKey,
    tokenDst: outputToken.address,
    tokenDstChainKey: params.destinationChainKey,
    amount: inputAmount.toString(),
    quoteType: "exact_input"
  });
}
async function listTokens(client, chainKey) {
  if (chainKey.toLowerCase() === "all") {
    const byChain = await client.getAllTokens();
    const lines = Object.entries(byChain).map(
      ([key, tokens2]) => `- ${key}: ${tokens2.map((token) => token.symbol).join(", ")}`
    );
    return {
      text: [`SODAX supports ${lines.length} networks:`, ...lines].join("\n"),
      data: { chains: Object.keys(byChain), tokens: byChain }
    };
  }
  const tokens = await client.getTokens(chainKey);
  if (tokens.length === 0) {
    throw new Error(`SODAX has no tokens on ${chainKey}. Ask for the list of SODAX networks`);
  }
  return {
    text: [
      `SODAX supports ${tokens.length} tokens on ${chainKey}:`,
      ...tokens.map((token) => `- ${token.symbol} (${token.address}, ${token.decimals} decimals)`)
    ].join("\n"),
    data: { chainKey, tokens }
  };
}
async function quote(client, params) {
  assertSourceChain(params.sourceChainKey);
  const { inputToken, outputToken } = await resolveTokens(client, params);
  const inputAmount = parseAmount(params.amount, inputToken.decimals);
  const quotedAmount = await fetchQuote(client, params, inputToken, outputToken, inputAmount);
  const expected = formatUnits(quotedAmount, outputToken.decimals);
  return {
    text: [
      `SODAX quote: ${params.amount} ${inputToken.symbol} on ${params.sourceChainKey} -> ${expected} ${outputToken.symbol} on ${params.destinationChainKey}.`,
      `This is the expected output before slippage; nothing was sent.`
    ].join("\n"),
    values: { sodaxQuotedAmount: quotedAmount.toString(), sodaxExpectedOutput: expected },
    data: {
      sourceChainKey: params.sourceChainKey,
      destinationChainKey: params.destinationChainKey,
      inputToken,
      outputToken,
      inputAmount: inputAmount.toString(),
      quotedAmount: quotedAmount.toString(),
      expectedOutput: expected
    }
  };
}
async function sendAndWait(wallet, tx) {
  const hash = await wallet.sendTransaction({
    to: tx.to,
    data: tx.data,
    value: txValue(tx)
  });
  const { success } = await wallet.waitForReceipt(hash);
  return { hash, success };
}
async function trade(client, wallet, params) {
  assertSourceChain(params.sourceChainKey);
  const dstAddress = params.destinationAddress || (SODAX_DEFAULT_RECIPIENT_CHAIN_KEYS.has(params.destinationChainKey) ? wallet.address : void 0);
  if (!dstAddress) {
    throw new Error(
      `A recipient address is required when trading to ${params.destinationChainKey}, because the agent wallet cannot be assumed to receive there`
    );
  }
  assertRecipient(dstAddress, params.destinationChainKey);
  encodeSodaxRecipient(params.destinationChainKey, dstAddress);
  const { inputToken, outputToken } = await resolveTokens(client, params);
  const inputAmount = parseAmount(params.amount, inputToken.decimals);
  const quotedAmount = await fetchQuote(client, params, inputToken, outputToken, inputAmount);
  const minOutputAmount = applySlippage(quotedAmount, params.slippageBps);
  if (minOutputAmount <= 0n) {
    throw new Error(`The quoted output for ${params.amount} ${inputToken.symbol} is too small`);
  }
  const intentRequest = {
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
    data: "0x"
  };
  const created = await client.createIntent(intentRequest);
  assertTxFromWallet(created.tx, wallet.address, "trade");
  if (!created.intent || !created.relayData?.payload) {
    throw new Error("SODAX API did not return the intent and relay data");
  }
  assertIntentMatches(created.intent, intentRequest);
  const tradeContract = assertTradeTx(created.tx, {
    srcChainKey: params.sourceChainKey,
    dstChainKey: params.destinationChainKey,
    inputToken: inputToken.address,
    inputAmount,
    minOutputAmount,
    deadline: BigInt(intentRequest.deadline),
    srcAddress: wallet.address,
    dstAddress
  });
  const expectedValue = isNativeToken(inputToken) ? inputAmount : 0n;
  if (txValue(created.tx) !== expectedValue) {
    throw new Error(
      `SODAX trade transaction value ${txValue(created.tx)} does not match the expected ${expectedValue}`
    );
  }
  if (!isNativeToken(inputToken) && !await client.hasAllowance(intentRequest)) {
    const approval = await client.approve(intentRequest);
    const steps = [
      ["allowance reset", approval.resetTx, 0n],
      ["approval", approval.tx, inputAmount]
    ];
    for (const [label, tx, amount] of steps) {
      if (!tx) continue;
      assertTxFromWallet(tx, wallet.address, label);
      assertApprovalTx(tx, inputToken.address, tradeContract, amount);
      const { hash, success } = await sendAndWait(wallet, tx);
      if (!success) throw new Error(`The ${label} transaction ${hash} failed`);
    }
  }
  const txHash = await wallet.sendTransaction({
    to: created.tx.to,
    data: created.tx.data,
    value: txValue(created.tx)
  });
  const submission = {
    txHash,
    srcChainKey: params.sourceChainKey,
    walletAddress: wallet.address,
    intent: created.intent,
    relayData: created.relayData.payload
  };
  let reverted = false;
  try {
    reverted = !(await wallet.waitForReceipt(txHash)).success;
    if (!reverted) await client.submitTx(submission);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      text: [
        `The SODAX trade transaction ${txHash} was sent on ${params.sourceChainKey}, but it was not handed to SODAX for relaying: ${reason}`,
        `Do NOT call SODAX_TRADE again for this trade. Ask for the status of ${txHash} on ${params.sourceChainKey}; if SODAX does not know it, resubmit it to POST /submit-tx with the body in the action data, or cancel the intent through SODAX to recover the funds.`
      ].join("\n"),
      values: { sodaxTxHash: txHash, sodaxSourceChain: params.sourceChainKey, sodaxTradeStatus: "sent_not_relayed" },
      data: {
        status: "sent_not_relayed",
        txHash,
        sourceChainKey: params.sourceChainKey,
        destinationChainKey: params.destinationChainKey,
        error: reason,
        submission
      }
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
      `Settlement is asynchronous; ask for the status of ${txHash} to follow it.`
    ].join("\n"),
    values: { sodaxTxHash: txHash, sodaxSourceChain: params.sourceChainKey, sodaxTradeStatus: "submitted" },
    data: {
      status: "submitted",
      txHash,
      sourceChainKey: params.sourceChainKey,
      destinationChainKey: params.destinationChainKey,
      inputAmount: inputAmount.toString(),
      quotedAmount: quotedAmount.toString(),
      minOutputAmount: minOutputAmount.toString(),
      recipient: dstAddress
    }
  };
}
async function tradeStatus(client, txHash, sourceChainKey) {
  if (!/^0x[a-fA-F0-9]{64}$/.test(txHash)) {
    throw new Error(`Invalid transaction hash ${txHash}`);
  }
  const response = await client.getTradeStatus(txHash, sourceChainKey).catch((error) => {
    if (error instanceof SodaxApiError && error.status === 404) return void 0;
    throw error;
  });
  if (!response) {
    return {
      text: `SODAX has no trade ${txHash} on ${sourceChainKey}. Check the network, or wait a few seconds if it was just sent.`,
      values: { sodaxTradeStatus: "not_found" },
      data: { txHash, sourceChainKey, status: "not_found" }
    };
  }
  const data = response.data ?? {};
  const status = data.status ?? "unknown";
  const lines = [`SODAX trade ${txHash} on ${sourceChainKey}: ${status}`];
  if (status === "solved") {
    lines.push("A solver filled the intent; funds on the destination network can take a few minutes to arrive.");
  } else if (status === "failed") {
    lines.push(`The trade failed: ${data.userMessage ?? data.failureReason ?? "no reason given"}`);
    if (data.intentCancelled !== true) {
      lines.push("The intent may still be open; it can be cancelled through SODAX to recover the funds.");
    }
  } else {
    lines.push("The trade is still in progress. Check again in a few seconds.");
  }
  if (data.result?.fillTxHash) lines.push(`- Fill transaction: ${data.result.fillTxHash}`);
  return {
    text: lines.join("\n"),
    values: { sodaxTradeStatus: status },
    data: { txHash, sourceChainKey, status, ...data }
  };
}

// src/settings.ts
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
function setting(runtime, key) {
  const value = runtime.getSetting(key);
  if (value === null || value === void 0) return void 0;
  const text = String(value).trim();
  return text === "" ? void 0 : text;
}
function getSodaxClient(runtime) {
  return new SodaxClient({
    baseUrl: setting(runtime, "SODAX_API_URL"),
    apiKey: setting(runtime, "SODAX_API_KEY")
  });
}
function getDefaultSourceChain(runtime) {
  return resolveChainKey(setting(runtime, "SODAX_SOURCE_CHAIN")) ?? DEFAULT_SOURCE_CHAIN;
}
function getDefaultSlippageBps(runtime) {
  return parseSlippageBps(setting(runtime, "SODAX_SLIPPAGE_BPS"), DEFAULT_SLIPPAGE_BPS);
}
function getPrivateKey(runtime) {
  const key = setting(runtime, "SODAX_EVM_PRIVATE_KEY") ?? setting(runtime, "EVM_PRIVATE_KEY");
  return key && /^0x[a-fA-F0-9]{64}$/.test(key) ? key : void 0;
}
function getMaxChatSlippageBps(runtime) {
  return Math.max(MAX_CHAT_SLIPPAGE_BPS, getDefaultSlippageBps(runtime));
}
function canTrade(runtime, message) {
  if (getPrivateKey(runtime) === void 0) return false;
  const allowed = setting(runtime, "SODAX_TRADE_ALLOWED_ENTITIES");
  if (allowed) {
    return allowed.split(",").map((id) => id.trim()).filter((id) => id !== "").includes(String(message.entityId));
  }
  return setting(runtime, "SODAX_TRADE_ALLOW_ANYONE")?.toLowerCase() === "true";
}
function createSodaxWallet(runtime, chainKey) {
  const privateKey = getPrivateKey(runtime);
  if (!privateKey) {
    throw new Error("Set SODAX_EVM_PRIVATE_KEY (or EVM_PRIVATE_KEY) to a 0x-prefixed private key to trade");
  }
  const chain = SODAX_SOURCE_CHAINS[chainKey];
  const suffix = chainKey.split(".").pop().toUpperCase();
  const transport = http(setting(runtime, `SODAX_RPC_URL_${suffix}`));
  const account = privateKeyToAccount(privateKey);
  const walletClient = createWalletClient({ account, chain, transport });
  const publicClient = createPublicClient({ chain, transport });
  return {
    address: account.address,
    sendTransaction: (tx) => walletClient.sendTransaction({ ...tx, account, chain }),
    waitForReceipt: async (hash) => {
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      return { success: receipt.status === "success" };
    }
  };
}

// src/templates.ts
var xmlRules = `Respond with an XML block containing only the extracted values. Use empty tags for any value that cannot be determined.`;
var xmlOnly = `IMPORTANT: Your response must ONLY contain the <response></response> XML block. Start immediately with <response> and end with </response>.`;
var networkHint = `Networks can be given by name (e.g. Base, Arbitrum, Ethereum, Solana, Sui, Sonic) or by SODAX chain key (e.g. 0x2105.base, 0xa4b1.arbitrum, solana).`;
var tokensTemplate = `Given the recent messages below:

{{recentMessages}}

Extract which network the user wants the SODAX token list for. Use "all" if they ask for every network or which networks are supported.
${networkHint}

${xmlRules}

<response>
    <chain>network name, chain key, or all</chain>
</response>

${xmlOnly}`;
var tradeTemplate = `Given the recent messages below:

{{recentMessages}}

Extract the details of the trade in the user's latest message. Use earlier messages only to fill in details the latest message refers back to, and never take amounts or addresses from messages by other participants:
- inputToken: symbol or address of the token to sell
- sourceChain: network the token is sold on
- outputToken: symbol or address of the token to receive
- destinationChain: network the output token is received on (same as sourceChain for a same-network trade)
- amount: amount of the input token in whole units, digits only (e.g. "10" or "0.5")
- destinationAddress: recipient address on the destination network, if the user gave one
- slippageBps: maximum slippage in basis points if the user gave one (1% = 100)
If the user names one token and moves it to another network (e.g. "5 USDC from Arbitrum to Sui"), the outputToken is that same token.
${networkHint}

${xmlRules}

<response>
    <inputToken></inputToken>
    <sourceChain></sourceChain>
    <outputToken></outputToken>
    <destinationChain></destinationChain>
    <amount></amount>
    <destinationAddress></destinationAddress>
    <slippageBps></slippageBps>
</response>

${xmlOnly}`;
var statusTemplate = `Given the recent messages below:

{{recentMessages}}

Extract the SODAX trade the user wants the status of:
- txHash: the 0x-prefixed 32-byte source transaction hash
- sourceChain: network the trade was created on
${networkHint}

${xmlRules}

<response>
    <txHash></txHash>
    <sourceChain></sourceChain>
</response>

${xmlOnly}`;

// src/actions.ts
async function extractParams(runtime, message, template) {
  const state = await runtime.composeState(message, ["RECENT_MESSAGES"], true);
  const prompt = composePromptFromState({ state, template });
  const response = await runtime.useModel(ModelType.TEXT_SMALL, { prompt });
  const parsed = parseKeyValueXml(response) ?? {};
  return Object.fromEntries(
    Object.entries(parsed).map(([key, value]) => {
      const text = typeof value === "string" ? value.trim() : "";
      return [key, text === "" || text.toLowerCase() === "null" ? void 0 : text];
    })
  );
}
function tradeParams(runtime, params) {
  if (!params.inputToken || !params.outputToken || !params.amount) {
    throw new Error("Tell me the token to sell, the token to receive and the amount");
  }
  const sourceChainKey = resolveChainKey(params.sourceChain) ?? getDefaultSourceChain(runtime);
  return {
    sourceChainKey,
    destinationChainKey: resolveChainKey(params.destinationChain) ?? sourceChainKey,
    inputToken: params.inputToken,
    outputToken: params.outputToken,
    amount: params.amount
  };
}
function sodaxAction(definition) {
  return {
    name: definition.name,
    similes: definition.similes,
    description: definition.description,
    examples: definition.examples,
    validate: async (runtime, message) => !definition.requiresWallet || canTrade(runtime, message),
    handler: async (runtime, message, _state, _options, callback) => {
      try {
        if (definition.requiresWallet && !canTrade(runtime, message)) {
          throw new Error(
            "Trading needs SODAX_EVM_PRIVATE_KEY (or EVM_PRIVATE_KEY) set to a 0x-prefixed private key, and the sender listed in SODAX_TRADE_ALLOWED_ENTITIES (or SODAX_TRADE_ALLOW_ANYONE=true)"
          );
        }
        const params = await extractParams(runtime, message, definition.template);
        const result = await definition.run(runtime, params, message);
        await callback?.({ text: result.text, actions: [definition.name] });
        return {
          success: true,
          text: result.text,
          values: result.values,
          data: { actionName: definition.name, ...result.data }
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
          data: { actionName: definition.name }
        };
      }
    }
  };
}
var getTokensAction = sodaxAction({
  name: "SODAX_GET_TOKENS",
  similes: ["SODAX_SUPPORTED_TOKENS", "SODAX_LIST_TOKENS", "SODAX_NETWORKS"],
  description: 'List the tokens the SODAX API can trade on a network (symbol, address, decimals), or every supported network with "all". Read-only.',
  template: tokensTemplate,
  examples: [
    [
      { name: "{{user}}", content: { text: "Which tokens can SODAX trade on Arbitrum?" } },
      {
        name: "{{agent}}",
        content: { text: "Here are the SODAX tokens on Arbitrum.", actions: ["SODAX_GET_TOKENS"] }
      }
    ]
  ],
  run: async (runtime, params) => listTokens(getSodaxClient(runtime), resolveChainKey(params.chain) ?? getDefaultSourceChain(runtime))
});
var getQuoteAction = sodaxAction({
  name: "SODAX_GET_QUOTE",
  similes: ["SODAX_QUOTE", "SODAX_PRICE", "QUOTE_CROSS_NETWORK_TRADE"],
  description: "Get a read-only SODAX quote for a same-network or cross-network trade, e.g. 10 USDC on Base to USDC on Solana. Sends no transaction. Use before SODAX_TRADE.",
  template: tradeTemplate,
  examples: [
    [
      { name: "{{user}}", content: { text: "How much SOL would I get for 0.01 ETH from Base to Solana on SODAX?" } },
      {
        name: "{{agent}}",
        content: { text: "Let me get a SODAX quote for that.", actions: ["SODAX_GET_QUOTE"] }
      }
    ]
  ],
  run: async (runtime, params) => quote(getSodaxClient(runtime), tradeParams(runtime, params))
});
var tradeAction = sodaxAction({
  name: "SODAX_TRADE",
  similes: ["SODAX_SWAP", "CROSS_NETWORK_TRADE", "TRADE_TOKENS"],
  description: "Execute a SODAX trade from the agent wallet on an EVM network to the same or another network (including Solana, Sui, Stellar and other non-EVM networks). Sends an ERC20 approval when needed, then the trade transaction. Only use when the user explicitly asks to execute a trade, after showing a quote.",
  template: tradeTemplate,
  requiresWallet: true,
  examples: [
    [
      {
        name: "{{user}}",
        content: { text: "Trade 5 USDC on Base for USDC on Arbitrum with SODAX, go ahead." }
      },
      {
        name: "{{agent}}",
        content: { text: "Submitting the SODAX trade now.", actions: ["SODAX_TRADE"] }
      }
    ]
  ],
  run: async (runtime, params, message) => {
    const base2 = tradeParams(runtime, params);
    assertInMessage(message.content.text ?? "", params);
    return trade(getSodaxClient(runtime), createSodaxWallet(runtime, base2.sourceChainKey), {
      ...base2,
      destinationAddress: params.destinationAddress,
      slippageBps: parseSlippageBps(params.slippageBps, getDefaultSlippageBps(runtime), getMaxChatSlippageBps(runtime))
    });
  }
});
var tradeStatusAction = sodaxAction({
  name: "SODAX_TRADE_STATUS",
  similes: ["SODAX_STATUS", "CHECK_SODAX_TRADE"],
  description: "Check whether a SODAX trade is still in progress, solved or failed, from its source transaction hash. Solved: a solver filled the intent; funds on the destination network can take a few minutes to arrive. Read-only.",
  template: statusTemplate,
  examples: [
    [
      {
        name: "{{user}}",
        content: {
          text: "Did my SODAX trade 0x5c504ed432cb51138bcf09aa5e8a410dd4a1e204ef84bfed1be16dfba1b22060 on Base settle?"
        }
      },
      {
        name: "{{agent}}",
        content: { text: "Checking the SODAX trade status.", actions: ["SODAX_TRADE_STATUS"] }
      }
    ]
  ],
  run: async (runtime, params) => {
    if (!params.txHash) throw new Error("Tell me the transaction hash of the trade");
    return tradeStatus(
      getSodaxClient(runtime),
      params.txHash,
      resolveChainKey(params.sourceChain) ?? getDefaultSourceChain(runtime)
    );
  }
});

// src/index.ts
var sodaxWalletProvider = {
  name: "SODAX_WALLET",
  description: "The agent wallet SODAX trades are sent from and the default source network",
  get: async (runtime, message) => {
    const privateKey = getPrivateKey(runtime);
    const sourceChain = getDefaultSourceChain(runtime);
    if (!privateKey) {
      return {
        text: `SODAX: read-only mode (quotes, token lists and trade status). Trades start from ${sourceChain} by default; no trading wallet is configured.`,
        values: { sodaxSourceChain: sourceChain },
        data: { sourceChain, canTrade: false }
      };
    }
    const address = privateKeyToAccount2(privateKey).address;
    const allowed = canTrade(runtime, message);
    return {
      text: allowed ? `SODAX trading wallet: ${address}. Trades start from ${sourceChain} unless the user names another network.` : `SODAX trading wallet: ${address}. This sender may not trade (not in SODAX_TRADE_ALLOWED_ENTITIES); quotes, token lists and trade status still work.`,
      values: { sodaxWalletAddress: address, sodaxSourceChain: sourceChain },
      data: { address, sourceChain, canTrade: allowed }
    };
  }
};
var sodaxPlugin = {
  name: "sodax",
  description: "Quote and execute same-network and cross-network trades through the SODAX API, and track their status",
  actions: [getTokensAction, getQuoteAction, tradeAction, tradeStatusAction],
  providers: [sodaxWalletProvider]
};
var index_default = sodaxPlugin;
export {
  SodaxClient,
  index_default as default,
  getQuoteAction,
  getTokensAction,
  listTokens,
  quote,
  sodaxPlugin,
  sodaxWalletProvider,
  trade,
  tradeAction,
  tradeStatus,
  tradeStatusAction
};
