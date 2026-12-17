<p align="center"><img src="page/icon.png" width="80" alt="Gemini MCP Bridge"></p>

# Gemini MCP Bridge · Twinport

**English** · [日本語](README.ja.md) · [上游原文（简体中文）](README.zh-CN.md)

[![CI](https://github.com/tkgstrator/gemini-mcp-bridge/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/tkgstrator/gemini-mcp-bridge/actions/workflows/ci.yml)

Use Gemini Web from an MCP client or an OpenAI-compatible client on your Mac. This fork adds a Docker gateway and a Bun worker to [DaBinBinah’s Gemini MCP Bridge](https://github.com/DaBinBinah/gemini-mcp-bridge). The worker launches Chrome with a separate profile. Your everyday browser can stay closed.

**Which setup do you need?** Use the instructions below for the Twinport deployment. The [original Magpie plugin](README.zh-CN.md) has its own setup. Both use port 14328 by default, so run only one on that port.

## Docker distribution

The distribution unit is the gateway image for `linux/amd64` and `linux/arm64`. The current workflow builds and tests both targets without publishing an image or a macOS binary. Build locally from this checkout with:

```sh
docker compose -f deploy/compose.yaml build bridge
```

The image contains the Bun gateway. Chrome and the browser worker run separately on the Mac. The setup below connects both components.

## How it runs

| Component | Where | What it does |
| --- | --- | --- |
| Gateway | Docker on the Mac | Authenticates clients, translates requests and tracks jobs |
| Worker | macOS LaunchAgent | Opens a fresh Gemini Web chat for each request and closes the temporary tab when finished |
| Twinport | Existing Docker network | Handles MCP initialization, tool discovery and the original persistent Task tools |

The worker needs a logged-in macOS desktop session. Keep the Mac awake. Chrome runs outside Docker and may show a window at startup. Closing the temporary tab leaves the conversation in your Gemini history.

## First run on macOS

Install Docker Compose, Bun 1.4.5, Google Chrome and Python 3. You need an existing Twinport gateway reachable as `mcp-gateway:8768` on the `twinport_tunnel` Docker network. Set `TWINPORT_MCP_KEY_FILE` to the absolute path of its bearer key file if your path differs from [compose.yaml](deploy/compose.yaml).

From the repository root, create the two private keys **once**. Keep existing keys when upgrading.

```sh
umask 077
mkdir "$HOME/.config/twinport-bun" && (
  cd "$HOME/.config/twinport-bun" || exit
  openssl rand -hex 32 >api
  openssl rand -hex 32 >worker
)
```

```sh
docker compose -f deploy/compose.yaml up -d --build
python3 deploy/install-worker.py
```

Sign in to Gemini in the dedicated Chrome window. Leave the Gemini tab open for the first check.

```sh
python3 deploy/check.py
```

Look for `connected` and `signedIn` both set to `True`. The check reads status, model names and the MCP tool list. It sends no prompts. See the [deployment guide](deploy/README.md) for upgrades, optional external routing and rollback.

## Choose a client

**OpenCode and T3 Code.** Merge the `gemini-bridge` provider from [opencode.example.json](deploy/opencode.example.json) into your existing OpenCode 2 configuration. The `{file:~/.config/twinport-bun/api}` reference loads the local key at runtime. Run `opencode models --standalone` to verify the model IDs. In T3 Code, refresh the OpenCode provider on the same Mac and select **OpenCode → Gemini Web Auto**.

**MCP (Gemini Bridge).** Connect to `http://127.0.0.1:14328/mcp` with the existing Twinport bearer credential. A reverse proxy can route `/agy` to this endpoint. Keep the remaining routes private.

| Tool | Use |
| --- | --- |
| `gemini_web_status` | Check worker connectivity, editor readiness and whether a request is running |
| `gemini_web_start` | Send `prompt`, a new UUID `requestId` and an optional `model` |
| `gemini_web_get` | Poll with the same `requestId` to retrieve the result |
| `twinport_*` | Continue existing Tasks through the original Chrome extension |

**Local API.** Use `http://127.0.0.1:14328/v1` with the private API key. Routes include `/v1/models`, `/v1/chat/completions`, `/v1/responses` and `/v1/messages`. Supported model IDs are `gemini-web-auto`, `gemini-4-hydrogen`, `gemini-4-neon` and `gemini-4-carbon`. Availability depends on your Google account.

Named models require confirmation before submission. If selection fails, the API returns HTTP 400 with `model_unavailable` before streaming. There is no automatic fallback.

## Limits and troubleshooting

- The worker handles one request at a time. Up to eight API requests can wait in order. Disconnecting removes a waiting request but cannot undo a submitted one. Use text only and keep the assembled prompt (instructions, tools and history included) within 128,000 UTF-16 code units. The API returns HTTP 413 on overflow without truncating the prompt. Request bodies are limited to 1 MiB. Streaming clients receive the answer after generation finishes.
- Jobs live in memory for 30 minutes and disappear on restart. If a connection drops, check the same ID and Gemini history before resubmitting.
- If `connected` is false, check Docker and the macOS user session. If `signedIn` is false, open Gemini in the dedicated profile and confirm the editor is visible. The flag reflects page readiness.
- This is unofficial browser automation. Google receives the prompts and any included code. Review your account terms and data policies. Keep credentials out of prompts and keep the browser debugging port private.

## Development

```sh
npm test
bun test deploy/service.test.mjs
python3 .github/check_docs.py
python3 .github/check_container.py
```

[CI](.github/workflows/ci.yml) runs the Node test suite, checks Bun on Linux, validates both guides and tests the Docker image on x86-64 and ARM64. These tests use simulated replies and temporary credentials. Live Google sign-in is a separate manual check.

[MIT license](LICENSE)
