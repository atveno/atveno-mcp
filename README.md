# Atveno MCP server

Connects AI tools to the [Atveno](https://atveno.ai) Testnet. Your assistant can search the official documentation, look at the chain and check your contracts, and it can prepare transactions that you sign in your own wallet.

It never asks for a private key. It cannot sign or send anything.

Atveno is an EVM-compatible Layer 1 with its own proof of work. The testnet has chain ID `20261117`, and its tokens have no value.

## Connect

The server runs at this address. You need no account and no installation.

```
https://mcp.atveno.ai/mcp
```

**Claude Code**

```sh
claude mcp add --transport http atveno https://mcp.atveno.ai/mcp
```

**Claude on the web and Claude Desktop**

Open [Connectors](https://claude.ai/customize/connectors), add a custom connector, enter the address and choose *No sign-in*.

**Cursor**

Add this to `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "atveno": {
      "url": "https://mcp.atveno.ai/mcp"
    }
  }
}
```

**VS Code and other clients**

Add an MCP server of the type HTTP and enter the address.

Then ask your assistant something like:

- *What do I have to change in my Hardhat project to deploy to Atveno?*
- *Why did transaction 0x… fail?*
- *Prepare a transfer of 2 ATV to 0x….*
- *How fast is the network mining right now?*

All users share the capacity of this server. If it says that it is busy, try again in a few seconds, or run your own.

## Run it on your computer

The local version has the same tools. It can also read a compiled contract from your disk, so you can ask *Check out/Token.sol/Token.json and prepare the deployment*. The server at the address above needs the bytecode in the conversation instead.

You need [Node.js](https://nodejs.org) 22 or later. There is nothing to configure.

**Claude Code**

```sh
claude mcp add atveno -- npx -y @atveno/mcp
```

On Windows, outside WSL, write `cmd /c npx` instead of `npx`.

**Claude Desktop, Cursor and other clients**

Add this to the MCP settings of the client. Claude Desktop keeps them in `claude_desktop_config.json`, Cursor in `~/.cursor/mcp.json`.

```json
{
  "mcpServers": {
    "atveno": {
      "command": "npx",
      "args": ["-y", "@atveno/mcp"]
    }
  }
}
```

**VS Code with GitHub Copilot**

Add this to `~/.copilot/mcp-config.json`:

```json
{
  "mcpServers": {
    "atveno": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@atveno/mcp"],
      "tools": ["*"]
    }
  }
}
```

Restart the client after you change its settings.

### Settings

| Environment variable | Meaning |
| --- | --- |
| `ATVENO_RPC_URL` | Another RPC of the Atveno Testnet, such as [your own node](https://docs.atveno.ai/en/nodes/install). The default is `https://rpc-testnet.atveno.ai` |

The local version contacts the RPC, `scan.atveno.ai` and `docs.atveno.ai`, and nothing else. It has no telemetry. It reads a file only when a tool is called with the path of a compiled contract.

### Run it as a web server

```sh
npx -y @atveno/mcp --http
```

This serves `http://127.0.0.1:3002/mcp` for programs on your computer. `--help` lists the options, including those for a public server. A public server needs a reverse proxy in front of it that adds HTTPS, limits requests and passes on the address of the caller.

## Tools

| Tool | What it does |
| --- | --- |
| `search_docs` | Searches the official documentation |
| `read_doc` | Reads one documentation page, in English or Chinese |
| `get_network_info` | Chain ID, RPC, explorer, faucet, latest block and suggested fees |
| `get_block` | A block with its miner, reward and transactions |
| `get_transaction` | Status, confirmations, fee and token transfers of a transaction |
| `get_address` | Balance, nonce, tokens and contract details of an address |
| `get_address_history` | Transactions, token transfers or internal transfers of an address |
| `get_token` | Looks up a token by address, name or symbol |
| `get_contract_source` | Source code and ABI of a contract that is verified on the explorer |
| `read_contract` | Calls a read-only function and decodes the result |
| `get_events` | Finds and decodes contract events |
| `check_london` | Finds opcodes that Atveno does not have, before you deploy |
| `get_mining_info` | Difficulty, reward, estimated hashrate, block times and recent miners |
| `prepare_transfer` | Prepares an unsigned transfer of ATV or of a token |
| `prepare_contract_call` | Prepares an unsigned contract call, such as a token approval |
| `prepare_deployment` | Prepares an unsigned contract deployment |

## How a prepared transaction works

1. You ask for a transfer, a contract call or a deployment.
2. The server encodes it. If you give the sending address, it also checks the balance and lets the node try the transaction. It refuses one that would fail.
3. You get a summary and several ways to send it: the steps for a wallet such as MetaMask, a payment link, a `cast send` command and the parameter for `eth_sendTransaction`. The command needs [Foundry](https://getfoundry.sh), and [jq](https://jqlang.org) when it deploys a compiled file.
4. You sign it in your own wallet.

**Compare the address and the amount in the wallet with what you meant, not only with what the assistant wrote.** An assistant can make mistakes, and text on a web page or in a token name can try to mislead it.

## Development

The tests use [Foundry](https://getfoundry.sh) for a local chain, and jq.

```sh
git clone https://github.com/atveno/atveno-mcp.git
cd atveno-mcp
npm ci
npm test            # local chain, sends real transactions there
npm run test:live   # public testnet, reads only
```

`src/tools` holds the tools, one file per topic. Every tool returns plain text that is written to be read by a person as well as by an assistant.

## Security

Report a vulnerability in private, as described in the [security policy](https://github.com/atveno/atveno-mcp/security/policy).

## License

[MIT](LICENSE)
