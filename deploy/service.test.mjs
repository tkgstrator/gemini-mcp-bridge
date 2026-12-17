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

test("OpenCode long context survives assembly and invalid input fails before streaming", async () => {
  const { cfg, call, g } = client()
  const sent = []
  const peer = {
    send(s) {
      const { id, prompt } = JSON.parse(s)
      sent.push(prompt)
      queueMicrotask(() => g.socket.message(peer, JSON.stringify({ id, text: "ok" })))
      return 1
    },
  }
  g.socket.open(peer)
  const post = (messages, stream = true, model = "gemini-web-auto") =>
    call("/v1/chat/completions", cfg.api, { model, messages, stream })
  const user = (content) => ({ role: "user", content })
  const system = "あ".repeat(18000) + "KEEP" + "b".repeat(18000)
  const res = await post([{ role: "system", content: system }, user("first"), { role: "assistant", content: "second" }, user("third")])
  expect(await res.text()).toContain("ok")
  expect(sent[0]).toContain(system)
  expect(sent[0]).toMatch(/first.*second.*third/s)
  expect((await post([user("x".repeat(128000))], false)).status).toBe(200)
  for (const stream of [true, false]) {
    const error = await post([user("x".repeat(128001))], stream)
    expect(error.status).toBe(413)
    const { error: detail } = await error.json()
    expect(detail.code).toBe("context_length_exceeded")
    expect(detail.message).toContain("128001 exceeds 128000")
  }
  expect((await (await post([user("hello")], true, "unknown")).json()).error.code).toBe("model_not_found")
  expect((await (await post([user("  ")])).json()).error.code).toBe("invalid_request_error")
  expect(sent).toHaveLength(2)
})

test("parallel title and chat requests queue in order and skip cancelled work", async () => {
  const { g, cfg, call } = client()
  const sent = []
  const peer = { send: (s) => sent.push(JSON.parse(s)) }
  g.socket.open(peer)
  const post = async (content, signal) => g.handle(new Request("http://localhost/v1/chat/completions", {
    method: "POST",
    headers: { authorization: "Bearer " + cfg.api },
    body: JSON.stringify({ model: "gemini-web-auto", messages: [{ role: "user", content }], stream: true }),
    signal,
  }), { timeout() {} })
  const finish = (i) => g.socket.message(peer, JSON.stringify({ id: sent[i].id, text: "reply-" + i }))
  const title = await post("title")
  const controller = new AbortController()
  const cancelled = await post("cancel", controller.signal)
  const first = await post("chat")
  const second = await post("follow-up")
  controller.abort()
  expect(await cancelled.text()).toContain("cancelled")
  expect(sent.map(x => x.prompt)).toEqual(["title"])
  expect((await (await call("/status", cfg.api)).json()).queued).toBe(2)
  finish(0)
  expect(await title.text()).toContain("reply-0")
  expect(sent[1].prompt).toBe("chat")
  finish(1)
  expect(await first.text()).toContain("reply-1")
  expect(sent[2].prompt).toBe("follow-up")
  finish(2)
  expect(await second.text()).toContain("reply-2")
  expect((await (await call("/status", cfg.api)).json()).busy).toBe(false)
})

test("Hydrogen selection failures are HTTP 400 before SSE without fallback", async () => {
  const { cfg, g, call } = client()
  const sent = []
  const peer = { send(raw) {
    const { id, model } = JSON.parse(raw)
    sent.push(model)
    queueMicrotask(() => g.socket.message(peer, JSON.stringify({ id, error: "model_unavailable" })))
    return 1
  } }
  g.socket.open(peer)
  for (const stream of [true, false]) {
    const response = await call("/v1/chat/completions", cfg.api, {
      model: "gemini-4-hydrogen", stream, messages: [{ role: "user", content: "hello" }],
    })
    expect(response.status).toBe(400)
    const { error } = await response.json()
    expect(error.code).toBe("model_unavailable")
    expect(error.message).toContain("gemini-4-hydrogen")
  }
  expect(sent).toEqual(["gemini-4-hydrogen", "gemini-4-hydrogen"])
})

test("model confirmation opens the stream before completion, once", async () => {
  const { cfg, g, call } = client()
  const sent = []
  const peer = { send(raw) {
    const { id } = JSON.parse(raw)
    sent.push(id)
    queueMicrotask(() => g.socket.message(peer, JSON.stringify({ id, selected: true })))
    return 1
  } }
  g.socket.open(peer)
  const response = await call("/v1/chat/completions", cfg.api, {
    model: "gemini-4-hydrogen", stream: true, messages: [{ role: "user", content: "hello" }],
  })
  expect(response.status).toBe(200)
  expect(g.state().busy).toBe(true)
  g.socket.message(peer, JSON.stringify({ id: sent[0], text: "verified reply" }))
  expect(await response.text()).toContain("verified reply")
  expect(sent).toHaveLength(1)
})
