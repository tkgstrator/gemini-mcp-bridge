import { timingSafeEqual, createHash } from "node:crypto"
import {
  parseChatRequest,
  parseResponsesRequest,
  parseAnthropicRequest,
  executeProtocolRequest,
  buildProtocolErrorResponse,
  buildModelsListResponse,
} from "../lib/translator.mjs"
const models = ["gemini-web-auto", "gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon"]
const failure = (message, httpStatus = 503) => Object.assign(new Error(message), { httpStatus })
const MAX_PROMPT = 128_000
function validatePrompt(prompt, model) {
  if (!models.includes(model))
    throw Object.assign(failure("Unsupported model. See /v1/models.", 400), { code: "model_not_found" })
  if (typeof prompt !== "string" || !prompt.trim())
    throw Object.assign(failure("Provide non-empty text input.", 400), { code: "invalid_request_error" })
  if (prompt.length > MAX_PROMPT)
    throw Object.assign(
      failure(`Assembled prompt length ${prompt.length} exceeds ${MAX_PROMPT} UTF-16 units. Shorten the context or start a new chat.`, 413),
      { code: "context_length_exceeded" },
    )
}
const schema = (properties = {}, required = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
})
const tools = [
  {
    name: "gemini_web_status",
    description: "Check the dedicated Gemini Web browser. No prompt is sent.",
    inputSchema: schema(),
  },
  {
    name: "gemini_web_start",
    description:
      "Ask Gemini Web in a fresh chat. Sends prompt to Google. Supply a new UUID requestId per message. Poll gemini_web_get. For persistent Tasks use twinport_task_start.",
    inputSchema: schema(
      {
        requestId: { type: "string", format: "uuid" },
        prompt: { type: "string", minLength: 1, maxLength: MAX_PROMPT },
        model: { type: "string", enum: models },
      },
      ["requestId", "prompt"],
    ),
  },
  {
    name: "gemini_web_get",
    description: "Get a Gemini Web job by requestId for up to 30 minutes.",
    inputSchema: schema({ requestId: { type: "string", format: "uuid" } }, ["requestId"]),
  },
]
function same(value, want) {
  const a = Buffer.from(value || ""),
    b = Buffer.from(want)
  return a.length === b.length && timingSafeEqual(a, b)
}
const reply = (data, status = 200) =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } })
export function gateway({ api, worker, mcp, legacy = fetch, now = Date.now }) {
  const jobs = new Map()
  const pending = new Set()
  const maxPending = 8
  let peer,
    seen = 0,
    current,
    ready = false
  const online = () => !!peer && now() - seen < 35000
  const state = () => ({ connected: online(), signedIn: online() && ready, busy: !!current || pending.size > 0, queued: pending.size })
  function settle(error, text) {
    const work = current
    if (!work) return
    current = null
    clearTimeout(work.timer)
    queueMicrotask(drain)
    if (error) work.reject(error)
    else work.resolve({ text, transport: "gemini-web" })
  }
  // API clients often submit a title and a chat simultaneously. Keep a
  // single worker and never replay an already dispatched request.
  function drain() {
    if (current) return
    for (const entry of pending) {
      pending.delete(entry)
      entry.signal?.removeEventListener("abort", entry.abort)
      if (entry.signal?.aborted) {
        entry.abort()
        continue
      }
      try {
        entry.resolve(runPrompt(entry.prompt, entry))
        break
      } catch (err) {
        entry.reject(err)
      }
    }
  }
  function runApiPrompt(prompt, { model, signal, selected }) {
    return new Promise((resolve, reject) => {
      const entry = { prompt, model, signal, selected, resolve, reject }
      entry.abort = () => {
        pending.delete(entry)
        reject(failure("Request cancelled before dispatch", 499))
      }
      if (signal?.aborted) return entry.abort()
      signal?.addEventListener("abort", entry.abort, { once: true })
      pending.add(entry)
      drain()
    })
  }
  async function prepareStream(prompt, options) {
    // Do not commit HTTP 200 until the worker confirms the requested model.
    let selected
    const ready = new Promise((resolve) => { selected = resolve })
    const result = runApiPrompt(prompt, { ...options, selected })
    await Promise.race([ready, result])
    return { result }
  }
  function runPrompt(prompt, { model = "gemini-web-auto", selected } = {}) {
    validatePrompt(prompt, model)
    if (!online()) throw failure("Browser worker offline")
    if (current) throw failure("Browser busy", 409)
    const id = crypto.randomUUID()
    return new Promise((resolve, reject) => {
      current = {
        id, model, selected,
        resolve,
        reject,
        timer: setTimeout(() => {
          const expired = peer
          peer = null
          settle(failure("Outcome unknown", 504))
          expired?.close()
        }, 630000),
      }
      try {
        if (peer.send(JSON.stringify({ id, prompt, model })) === 0) settle(failure("Worker disconnected"))
      } catch {
        settle(failure("Outcome unknown"))
      }
    })
  }
  const socket = {
    idleTimeout: 60,
    maxPayloadLength: 2097152,
    open(ws) {
      if (peer && online()) return ws.close(1008, "busy")
      if (peer) {
        settle(failure("Outcome unknown"))
        peer.close()
      }
      peer = ws
      ready = false
      seen = now()
    },
    message(ws, raw) {
      if (ws !== peer) return
      let m
      try {
        m = JSON.parse(raw)
      } catch {
        return ws.close(1008)
      }
      seen = now()
      if (m.status === true) {
        ready = m.ready === true
        return
      }
      if (!current || m.id !== current.id) return
      if (m.selected === true) return current.selected?.()
      if (m.error === "model_unavailable") {
        const err = failure(`model_unavailable: Cannot confirm ${current.model} in Gemini Web. No prompt was submitted.`, 400)
        return settle(Object.assign(err, { code: "model_unavailable" }))
      }
      if (typeof m.text === "string" && m.text.length) settle(null, m.text)
      else
        settle(
          failure(
            ["sign_in_required", "approval_required"].includes(m.error)
              ? m.error
              : "outcome_unknown",
          ),
        )
    },
    close(ws) {
      if (ws === peer) {
        peer = null
        ready = false
        settle(failure("Outcome unknown"))
      }
    },
  }
  async function runTool(name, args) {
    if (name === "gemini_web_status") return state()
    const { requestId, prompt, model = "gemini-web-auto" } = args
    if (typeof requestId !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(requestId))
      throw failure("UUID required", 400)
    for (const [k, v] of jobs) if (v.until < now()) jobs.delete(k)
    const existing = jobs.get(requestId)
    if (name === "gemini_web_get") {
      if (!existing) throw failure("Job missing or expired", 404)
      return existing.data
    }
    const hash = createHash("sha256")
      .update(JSON.stringify([model, prompt]))
      .digest("hex")
    if (existing) {
      if (existing.hash !== hash) throw failure("ID conflict", 409)
      return existing.data
    }
    if (jobs.size >= 128) throw failure("Job limit reached")
    const work = runPrompt(prompt, { model })
    const job = { hash, until: now() + 1800000, data: { requestId, state: "running" } }
    jobs.set(requestId, job)
    work.then(
      ({ text }) => (job.data = { requestId, state: "completed", text }),
      (e) => (job.data = { requestId, state: "failed", error: e.message }),
    )
    return job.data
  }
  return {
    socket,
    runPrompt,
    state,
    async handle(req, server) {
      const url = new URL(req.url),
        p = url.pathname
      if (req.headers.has("origin") || url.search) return new Response(null, { status: 403 })
      const auth = req.headers.get("authorization")
      if (p === "/mcp") {
        if (!same(auth, "Bearer " + mcp))
          return new Response(null, {
            status: 401,
            headers: { "www-authenticate": 'Bearer realm="Twinport"' },
          })
        if (req.method !== "POST") return new Response(null, { status: 405 })
        const raw = await req.text()
        let msg
        try {
          msg = JSON.parse(raw)
        } catch {
          return reply({ error: "Invalid JSON" }, 400)
        }
        const name = msg?.params?.name
        if (msg?.jsonrpc === "2.0" && msg.method === "tools/call" && tools.some((t) => t.name === name)) {
          const respond = (data, isError = false) =>
            reply({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                content: [{ type: "text", text: JSON.stringify(data) }],
                structuredContent: data,
                isError,
              },
            })
          try {
            return respond(await runTool(name, msg.params.arguments || {}))
          } catch (e) {
            return respond({ error: e.httpStatus ? e.message : "Invalid request" }, true)
          }
        }
        const headers = new Headers({ authorization: auth })
        for (const k of ["accept", "content-type", "mcp-protocol-version", "mcp-session-id", "last-event-id"])
          if (req.headers.has(k)) headers.set(k, req.headers.get(k))
        const res = await legacy("http://mcp-gateway:8768/mcp", {
          method: "POST",
          headers,
          body: raw,
          redirect: "manual",
          signal: req.signal,
        })
        if (
          ["initialize", "tools/list"].includes(msg?.method) &&
          res.ok &&
          res.headers.get("content-type")?.includes("application/json")
        ) {
          const out = await res.json()
          if (msg.method === "initialize" && out.result?.serverInfo) {
            out.result.serverInfo = { ...out.result.serverInfo, name: "gemini-bridge", title: "Gemini Bridge" }
          }
          if (msg.method === "tools/list" && Array.isArray(out.result?.tools)) out.result.tools.unshift(...tools)
          return reply(out)
        }
        return res
      }
      if (p === "/health") return reply({ ok: true })
      if (p === "/worker" && same(auth, "Bearer " + worker)) {
        if (server.upgrade(req)) return
        return new Response(null, { status: 400 })
      }
      if (!same(auth, "Bearer " + api)) return reply({ error: "unauthorized" }, 401)
      if (p === "/status") return reply(state())
      if (p === "/v1/models" && req.method === "GET") {
        const list = buildModelsListResponse()
        list.data = list.data.filter((x) => models.includes(x.id))
        return reply(list)
      }
      const parse = new Map([
        ["/v1/chat/completions", parseChatRequest],
        ["/v1/responses", parseResponsesRequest],
        ["/v1/messages", parseAnthropicRequest],
      ]).get(p)
      if (req.method !== "POST" || !parse) return reply({ error: "not found" }, 404)
      let parsed
      try {
        parsed = parse(await req.json())
      } catch {
        return reply({ error: "Invalid body" }, 400)
      }
      if (!parsed.turns.length)
        return buildProtocolErrorResponse(parsed.protocol, Object.assign(failure("Provide non-empty text input.", 400), { code: "invalid_request_error" }))
      if (!online()) return reply({ error: "Worker offline" }, 503)
      if (pending.size >= maxPending) return reply({ error: "Worker queue full" }, 429)
      server.timeout(req, 0)
      const driver = { runPrompt: runApiPrompt, validatePrompt }
      if (parsed.model !== "gemini-web-auto") driver.prepareStream = prepareStream
      return executeProtocolRequest(parsed, driver, { mode: "dom", signal: req.signal })
    },
  }
}
if (import.meta.main) {
  const read = async (name) => (await Bun.file("/run/secrets/" + name).text()).trim()
  const keys = await Promise.all(["api", "worker", "mcp"].map(read))
  if (keys.some((k) => !/^[a-f0-9]{64}$/.test(k)) || new Set(keys).size !== 3)
    throw Error("Invalid credentials")
  const instance = gateway({ api: keys[0], worker: keys[1], mcp: keys[2] })
  Bun.serve({
    port: 14328,
    hostname: "0.0.0.0",
    fetch: instance.handle,
    websocket: instance.socket,
    idleTimeout: 130,
    maxRequestBodySize: 1024 * 1024,
    error: () => reply({ error: "Upstream unreachable" }, 502),
  })
}
