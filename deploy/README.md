# Twinport on Apple Silicon

The Docker service runs the Bun conversion and MCP endpoints. A macOS LaunchAgent runs a Bun worker in the logged-in GUI session and launches Chrome with a dedicated profile. Sign in directly in that Chrome window. The worker uses the upstream web driver in DOM mode. No automatic approvals, public MCP inbox, or cookie transfer. Keep the Mac awake. Browser automation is unofficial. Do not send secrets.

## Setup

Set TWINPORT_MCP_KEY_FILE if the existing MCP key file differs from the default in compose.yaml. Use Bun 1.4.5, Docker Compose, Chrome, Python 3 and a running Twinport network with its MCP gateway. From the repository root on macOS create a private configuration once.

```sh
umask 077
mkdir "$HOME/.config/twinport-bun" && (
  cd "$HOME/.config/twinport-bun" || exit
  openssl rand -hex 32 >api
  openssl rand -hex 32 >worker
)
docker compose -f deploy/compose.yaml up -d --build
python3 deploy/install-worker.py
```

The existing MCP access key stays on the same external endpoint. The public edge sends only /agy to http://gemini-bun-gateway:14328/mcp. Other paths on this service are private to loopback and the Docker network. The API and worker have independent keys. Do not publish the Chrome debugging port. The profile stays in ~/.config/twinport-bun/chrome. The first login is interactive. On subsequent requests Chrome can restart with that profile.

## Usage

- gemini_web_status reports the worker, page readiness and pending work. Ready means the page presents a chat editor. Check the signed-in account manually.
- gemini_web_start requires requestId (UUID) and prompt. Each job opens a new conversation. Keep the same ID for duplicate checks. gemini_web_get returns the completed text by requestId. Jobs are in memory for 30 minutes and lost on restart. Check Gemini history before retrying any uncertain result.
- twinport_* still routes to the legacy extension for ongoing Task sessions. The old gateway is required for MCP initialization and discovery.
- The private /v1 API queues up to eight waiting requests in FIFO order (HTTP 429 when full). It accepts chat/completions, responses and messages. Assembled prompts over 128,000 UTF-16 code units return HTTP 413 before streaming. Request body limit is 1 MiB. Streaming delivers completed text after generation. No attachment support. For OpenCode 2 see opencode.example.json. Gemini Bridge reads the private api file via the OpenCode file reference. The address is relative to the machine running OpenCode. Do not put credentials in version control.
- Select the Web Auto model first. Other model options depend on availability in the selected Google account.

## Checks and rollback

Run bun test deploy/service.test.mjs, node --test test/gemini-mcp-bridge.test.mjs and python3 deploy/check.py. For the optional --public check, put the trusted HTTPS hostname alone in ~/.config/twinport-bun/public-host. This sends the MCP credential to that host on /agy. Checks do not send messages.

For rollback, restore the old MCP upstream in your reverse proxy and verify the original route. After traffic has moved away, use launchctl bootout gui/$(id -u)/jp.qleap.twinport-bun and docker compose -f deploy/compose.yaml down. Unload the LaunchAgent plist from ~/Library/LaunchAgents if retiring the worker. Keep the configuration and Chrome profile private.
