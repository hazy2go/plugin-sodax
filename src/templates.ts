const xmlRules = `Respond with an XML block containing only the extracted values. Use empty tags for any value that cannot be determined.`;

const xmlOnly = `IMPORTANT: Your response must ONLY contain the <response></response> XML block. Start immediately with <response> and end with </response>.`;

const networkHint = `Networks can be given by name (e.g. Base, Arbitrum, Ethereum, Solana, Sui, Sonic) or by SODAX chain key (e.g. 0x2105.base, 0xa4b1.arbitrum, solana).`;

export const tokensTemplate = `Given the recent messages below:

{{recentMessages}}

Extract which network the user wants the SODAX token list for. Use "all" if they ask for every network or which networks are supported.
${networkHint}

${xmlRules}

<response>
    <chain>network name, chain key, or all</chain>
</response>

${xmlOnly}`;

export const tradeTemplate = `Given the recent messages below:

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

export const statusTemplate = `Given the recent messages below:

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
