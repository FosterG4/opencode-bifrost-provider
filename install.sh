#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
CONFIG_FILE="$CONFIG_DIR/opencode.json"
PLUGIN_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/opencode/plugins/bifrost-provider"
MODE="copy"
PRINT_CONFIG="0"

usage() {
  cat <<'EOF'
Install the Bifrost OpenCode plugin.

Usage: ./install.sh [options]

Options:
  --dev                 Register this checkout in place instead of copying it.
  --plugin-dir <path>   Install/copy to a custom plugin directory.
  --config <path>       Use a custom opencode.json path.
  --print-config        Print the plugin entry and exit without changing anything.
  -h, --help            Show this help.

Environment:
  XDG_CONFIG_HOME, XDG_DATA_HOME   Respect standard XDG locations.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dev) MODE="dev"; shift ;;
    --plugin-dir) PLUGIN_DIR="${2:?missing path}"; shift 2 ;;
    --config) CONFIG_FILE="${2:?missing path}"; shift 2 ;;
    --print-config) PRINT_CONFIG="1"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ "$MODE" == "dev" && "$PLUGIN_DIR" == "${XDG_DATA_HOME:-$HOME/.local/share}/opencode/plugins/bifrost-provider" ]]; then
  PLUGIN_DIR="$REPO_DIR"
fi

if [[ "$PRINT_CONFIG" == "1" ]]; then
  printf '{\n  "plugins": [\n    {\n      "package": "%s",\n      "options": {\n        "refreshIntervalMs": 600000\n      }\n    }\n  ]\n}\n' "$PLUGIN_DIR"
  exit 0
fi

command -v python3 >/dev/null 2>&1 || {
  echo "python3 is required to merge the OpenCode configuration." >&2
  exit 1
}

if [[ "$MODE" != "dev" ]]; then
  echo "Installing plugin to $PLUGIN_DIR"
  mkdir -p "$PLUGIN_DIR"
  rm -rf "$PLUGIN_DIR/src"
  cp -R "$REPO_DIR/src" "$PLUGIN_DIR/src"
  cp "$REPO_DIR/package.json" "$PLUGIN_DIR/package.json"
  cp "$REPO_DIR/README.md" "$PLUGIN_DIR/README.md"
  [[ -f "$REPO_DIR/LICENSE" ]] && cp "$REPO_DIR/LICENSE" "$PLUGIN_DIR/LICENSE"
else
  echo "Registering plugin checkout at $PLUGIN_DIR"
fi

mkdir -p "$(dirname "$CONFIG_FILE")"
python3 - "$CONFIG_FILE" "$PLUGIN_DIR" "$REPO_DIR" <<'PY'
import json
import os
import sys

config_path, plugin_dir, repo_dir = sys.argv[1:4]
target = os.path.realpath(plugin_dir)
repo = os.path.realpath(repo_dir)

def strip_jsonc(text: str) -> str:
    out = []
    i = 0
    in_string = False
    escaped = False
    line_comment = False
    block_comment = False
    while i < len(text):
        char = text[i]
        nxt = text[i + 1] if i + 1 < len(text) else ""
        if line_comment:
            if char == "\n":
                line_comment = False
                out.append(char)
            i += 1
            continue
        if block_comment:
            if char == "*" and nxt == "/":
                block_comment = False
                i += 2
            else:
                i += 1
            continue
        if in_string:
            out.append(char)
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
            i += 1
            continue
        if char == '"':
            in_string = True
            out.append(char)
            i += 1
            continue
        if char == "/" and nxt == "/":
            line_comment = True
            i += 2
            continue
        if char == "/" and nxt == "*":
            block_comment = True
            i += 2
            continue
        out.append(char)
        i += 1
    cleaned = "".join(out)
    # Remove trailing commas, which JSONC allows and JSON does not.
    result = []
    in_string = False
    escaped = False
    i = 0
    while i < len(cleaned):
        char = cleaned[i]
        if in_string:
            result.append(char)
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
            i += 1
            continue
        if char == '"':
            in_string = True
            result.append(char)
            i += 1
            continue
        if char == ",":
            j = i + 1
            while j < len(cleaned) and cleaned[j] in " \t\r\n":
                j += 1
            if j < len(cleaned) and cleaned[j] in "]}":
                i += 1
                continue
        result.append(char)
        i += 1
    return "".join(result)

def matches(entry) -> bool:
    package = entry if isinstance(entry, str) else entry.get("package") if isinstance(entry, dict) else None
    if not isinstance(package, str):
        return False
    if not package:
        return False
    resolved = os.path.realpath(os.path.expanduser(package))
    return resolved in {target, repo} or os.path.basename(resolved) == "bifrost-provider"

raw = ""
if os.path.exists(config_path):
    with open(config_path, "r", encoding="utf-8") as handle:
        raw = handle.read()

config = {}
if raw.strip():
    try:
        config = json.loads(strip_jsonc(raw))
    except Exception as error:
        print(f"Could not parse {config_path}: {error}", file=sys.stderr)
        print("Edit the plugins array manually; see --print-config.", file=sys.stderr)
        sys.exit(1)
    if not isinstance(config, dict):
        print(f"{config_path} is not a JSON object", file=sys.stderr)
        sys.exit(1)

plugins = config.get("plugins")
if not isinstance(plugins, list):
    plugins = []
    config["plugins"] = plugins

entry = next((item for item in plugins if matches(item)), None)
if isinstance(entry, dict):
    options = entry.get("options")
    if not isinstance(options, dict):
        options = {}
    entry["package"] = plugin_dir
    entry["options"] = options
else:
    entry = {"package": plugin_dir, "options": {}}
    plugins.append(entry)

entry["options"].setdefault("refreshIntervalMs", 600000)

if raw.strip():
    backup = config_path + ".bak"
    with open(backup, "w", encoding="utf-8") as handle:
        handle.write(raw)

with open(config_path, "w", encoding="utf-8") as handle:
    json.dump(config, handle, indent=2, ensure_ascii=False)
    handle.write("\n")

print(f"Updated {config_path}")
PY

if command -v opencode >/dev/null 2>&1; then
  echo "Reloading OpenCode configuration"
  opencode reload || true
fi

cat <<'EOF'

Next:
  1. Run /connect in OpenCode and choose Bifrost.
  2. Add your Bifrost virtual key and gateway URL.
  3. Pick a model with /models, for example bifrost/deepseek-v4.1-flash.
EOF
