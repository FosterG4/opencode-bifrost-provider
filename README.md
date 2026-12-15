# opencode-bifrost-provider

OpenCode plugin for a local or remote [Bifrost](https://github.com/maximhq/bifrost) gateway.

It makes Bifrost a first-class provider in OpenCode:

- **`/connect` → Bifrost** with a virtual-key form and an optional gateway URL.
- **Automatic model discovery** from `GET /v1/models`, refreshed on startup, on a timer, and after config/credential changes.
- **Friendly short model IDs** (`deepseek-v4.1-flash`) alongside the exact gateway IDs (`DEPLOY/deepseek-ai/deepseek-v4.1-flash-1214`).
- **Reasoning variants** (`#low`, `#medium`, `#high`) for the `DEPLOY/...` DeepSeek and GLM models, sent as `reasoning_effort`.
- **`/provider` management** in the TUI: refresh, enable/disable models, change the refresh interval, and inspect connection status.
- **Bifrost auth compatibility**: converts the OpenAI-compatible `Authorization: Bearer …` header into `x-bf-vk`.
- **Pricing and limits** from Bifrost, a local Bifrost `config.json`, and safe defaults for `DEPLOY/...` models.

No virtual key is stored in this repository. Keys live in OpenCode's credential store (via `/connect`) or in the `BIFROST_API_KEY` environment variable.

## Requirements

- OpenCode 2.5.x or newer.
- A Bifrost gateway reachable from the OpenCode server.
- A Bifrost virtual key for `/connect` (optional if the gateway allows unauthenticated model listing).

## Install

### This machine

The plugin is already installed from this folder. To re-register the checkout in place:

```bash
./install.sh --dev
```

### Another machine

Copy this folder to the target machine (git clone, scp, or tarball), then:

```bash
./install.sh
```

The script:

1. Copies the plugin to `${XDG_DATA_HOME:-$HOME/.local/share}/opencode/plugins/bifrost-provider`.
2. Adds or updates the matching entry in `${XDG_CONFIG_HOME:-$HOME/.config}/opencode/opencode.json`.
3. Runs `opencode reload` when the CLI is available.

Use `./install.sh --dev` on a development checkout to register the checkout directory itself, without copying it.

If your OpenCode config uses JSONC comments, the script writes a backup next to it before rewriting the `plugins` array. Use `./install.sh --print-config` to print the required entry and edit the file manually instead.

## Connect

1. Run `/connect` in OpenCode.
2. Choose **Bifrost**.
3. Choose **Bifrost virtual key**.
4. Paste the key. Set the gateway URL if Bifrost is not on `http://127.0.0.1:8080` (with or without `/v1`).
5. Pick a model with `/models`, for example `bifrost/deepseek-v4.1-flash`.

The plugin also uses `BIFROST_API_KEY` automatically as a fallback when no key is saved via `/connect`. It is not registered as a second `/connect` connection, so Bifrost appears only once in the integration/auth list.

### Environment variables

| Variable | Purpose |
|---|---|
| `BIFROST_API_KEY` | Virtual key used when no `/connect` credential is saved. |
| `BIFROST_BASE_URL` | Fallback gateway URL, for example `http://127.0.0.1:8080`. |
| `BIFROST_CONFIG_PATH` | Path to Bifrost's `config.json` for pricing overrides. |

## Manage in the TUI

Run `/provider` (or the command palette entry **Manage Bifrost provider**) to:

- Refresh models immediately.
- Enable or disable individual models. Disabled IDs are stored in OpenCode's plugin storage and survive restarts.
- Change the automatic refresh interval.
- Set the fallback gateway URL.
- View key source, last refresh time, and the last error.

## Model metadata

Model IDs and names come from `/v1/models`. OpenCode needs more metadata than Bifrost returns for custom OpenAI-compatible providers, so the plugin fills it in this order:

1. Bifrost response fields (`context_length`, `max_input_tokens`, `max_output_tokens`, `architecture`, `pricing`).
2. Known catalog metadata from OpenCode providers when the model name matches.
3. Bifrost pricing overrides from `governance.pricing_overrides` in `config.json`.
4. Built-in `DEPLOY/...` rules (1M context, 32k output, pricing and reasoning defaults).
5. Safe defaults (`200k` context, `32k` output, tools enabled).

### Friendly aliases

`DEPLOY/...` IDs are reduced to a stable short alias by removing the vendor path and a trailing version date:

| Gateway ID | Alias |
|---|---|
| `DEPLOY/deepseek-ai/deepseek-v4.1-flash-1214` | `deepseek-v4.1-flash` |
| `DEPLOY/zai-org/glm-5.3-flash` | `glm-5.3-flash` |

If several dated versions exist, the newest one is exposed under the alias, while older versions keep their full IDs. Requests still use the full gateway model ID, so model discovery lists each Bifrost model only once.

## Plugin options

All options are optional. The plugin defaults to `refreshIntervalMs: 600000` and automatically reads pricing overrides from `~/bifrost/data/config.json` when present (or `BIFROST_CONFIG_PATH`). `opencode.json` can pass options:

```json
{
  "plugins": [
    {
      "package": "/home/you/opencode-bifrost-provider",
      "options": {
        "refreshIntervalMs": 600000,
        "bifrostConfigPath": "/home/you/bifrost/data/config.json"
      }
    }
  ]
}
```

| Option | Meaning |
|---|---|
| `baseURL` | Fallback Bifrost root URL. |
| `refreshIntervalMs` | Timer interval. Default `600000` (10 minutes). |
| `bifrostConfigPath` | Bifrost `config.json` used for pricing overrides. |

## Security

- Never commit `opencode.json` if it contains secrets, and never put a virtual key in `package.json` or in this README.
- The plugin reads keys from OpenCode credentials or the environment and sends them only to the configured gateway.
- Logs contain errors and model counts, not key values.

## Uninstall

1. Remove the plugin entry from `opencode.json`.
2. Delete the installed folder:

```bash
rm -rf "${XDG_DATA_HOME:-$HOME/.local/share}/opencode/plugins/bifrost-provider"
```

3. Run `opencode reload`.

## Development

```bash
git clone <this repo> opencode-bifrost-provider
cd opencode-bifrost-provider
./install.sh
```

Edit `src/index.ts` (server), `src/tui.ts` (TUI), or `src/rpc.ts` (typed RPC contract). OpenCode watches local plugin files and reloads them automatically; `opencode reload` forces a reload.

Quick checks:

```bash
opencode plugin list
opencode models | grep bifrost
opencode run -m bifrost/deepseek-v4.1-flash 'Reply with exactly: ok'
```

## License

MIT
