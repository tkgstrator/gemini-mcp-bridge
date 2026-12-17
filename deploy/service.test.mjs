import { test, expect } from "bun:test"
import { gateway } from "./service.mjs"
function client() {
  const cfg = {
    api: crypto.randomUUID(),
    worker: crypto.randomUUID(),
    mcp: crypto.randomUUID(),
    legacy: async (_, { body }) =>
      JSON.parse(body).method === "initialize"
        ? Response.json({ result: { serverInfo: { name: "twinport", version: "1" }, capabilities: { tools: {} } } })
        : Response.json({ result: { tools: [{ name: "twinport_status" }] } }),
  }
  const g = gateway(cfg)
  const call = (path, auth, body) =>
    g.handle(
      new Request("http://localhost" + path, {
        method: body ? "POST" : "GET",
        headers: { authorization: "Bearer " + auth },
        body: body && JSON.stringify(body),
      }),
      { timeout() {} },
    )
  const tool = async (name, args) =>
    (
      await (
        await call("/mcp", cfg.mcp, {
          jsonrpc: "2.0",
          method: "tools/call",
          id: 3,
          params: { name, arguments: args },
        })
      ).json()
    ).result.structuredContent
  return { cfg, g, call, tool }
}
test("separate keys, catalog and legacy", async () => {
  const { cfg, call } = client()
  expect((await call("/mcp", cfg.api, {})).status).toBe(401)
  expect((await call("/v1/models", cfg.mcp)).status).toBe(401)
  expect((await (await call("/v1/models", cfg.api)).json()).data.length).toBe(4)
  expect((await (await call("/mcp", cfg.mcp, { method: "tools/list" })).json()).result.tools.length).toBe(4)
})
test("MCP advertises Gemini Bridge and keeps the negotiated capabilities", async () => {
  const { cfg, call } = client()
  const result = (await (await call("/mcp", cfg.mcp, { method: "initialize" })).json()).result
  expect(result.serverInfo).toEqual({ name: "gemini-bridge", title: "Gemini Bridge", version: "1" })
  expect(result.capabilities).toEqual({ tools: {} })
})
test("dedup and uncertain disconnect", async () => {
  const { g, tool } = client()
  const sent = []
  const peer = { send: (s) => sent.push(JSON.parse(s)) }
  g.socket.open(peer)
  const a = { requestId: crypto.randomUUID(), prompt: "hello" }
  await tool("gemini_web_start", a)
  await tool("gemini_web_start", a)
  expect(sent.length).toBe(1)
  expect((await tool("gemini_web_start", { ...a, prompt: "different" })).error).toBe("ID conflict")
  g.socket.close(peer)
  expect((await tool("gemini_web_get", a)).error).toBe("Outcome unknown")
})
test("real WebSocket, mock response, OpenAI output", async () => {
  const { cfg, g, call, tool } = client()
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: g.handle, websocket: g.socket })
  const w = new WebSocket("ws://127.0.0.1:" + server.port + "/worker", {
    headers: { authorization: "Bearer " + cfg.worker },
  })
  try {
    w.onmessage = (e) => w.send(JSON.stringify({ id: JSON.parse(e.data).id, text: "mock answer" }))
    await new Promise((resolve, reject) => {
      w.onopen = resolve
      w.onerror = () => reject(Error("WS connection failed"))
    })
    const a = { requestId: crypto.randomUUID(), prompt: "hello" }
    await tool("gemini_web_start", a)
    for (let n = 0; g.state().busy && n < 100; n++) await Bun.sleep(5)
    expect((await tool("gemini_web_get", a)).text).toBe("mock answer")
    for (const stream of [false, true]) {
      const r = await call("/v1/chat/completions", cfg.api, {
        messages: [{ role: "user", content: "hello" }],
        stream,
      })
      expect(await r.text()).toContain("mock answer")
    }
  } finally {
    w.close()
    server.stop(true)
  }
})
