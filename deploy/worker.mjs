import { GeminiBrowserDriver } from "../lib/browser-driver.mjs"
import os from "node:os"
import fs from "node:fs"
import { execFileSync } from "node:child_process"

process.umask(0o077)
const dir = os.homedir() + "/.config/twinport-bun"
const profile = dir + "/chrome"
const credential = fs.readFileSync(dir + "/worker", "utf8").trim()
const app = "https://gemini.google.com/app"
delete process.env.GEMINI_WEB_CDP_URL
delete process.env.GEMINI_WEB_CHROME_BIN
delete process.env.CHROME_BIN
const driver = new GeminiBrowserDriver({
  store: {
    chromeProfileDir: profile,
    get: () => ({
      cdpUrl: "http://127.0.0.1:29229",
      geminiUrl: app,
      autoApproveTools: false,
      strictModel: true,
    }),
  },
})
// Never attach to a different Chrome profile on this port.
function owned() {
  let pids
  try {
    pids = execFileSync("/usr/sbin/lsof", ["-nP", "-t", "-iTCP:29229", "-sTCP:LISTEN"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .trim()
      .split(/\s+/)
  } catch (e) {
    if (e.status === 1) return false
    throw e
  }
  if (pids.length !== 1 || !/^\d+$/.test(pids[0])) throw Error("Port unavailable")
  const cmd = execFileSync("/bin/ps", ["-ww", "-p", pids[0], "-o", "command="], { encoding: "utf8" })
  if (
    !cmd.startsWith("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome ") ||
    !cmd.includes("--user-data-dir=" + profile + " ")
  )
    throw Error("Port occupied")
  return true
}
async function prepare() {
  if (!owned()) await driver.ensureBrowserRunning()
  if (!owned()) throw Error("Browser not ready")
}
let active = false
async function serve() {
  const socket = new WebSocket("ws://127.0.0.1:14328/worker", {
    headers: { Authorization: "Bearer " + credential },
  })
  await new Promise((resolve) => {
    let timer
    async function report() {
      let ready = false
      try {
        ready = owned() && (await driver.getStatus()).ready
      } catch {}
      if (socket.readyState === 1) socket.send(JSON.stringify({ status: true, ready }))
    }
    socket.onopen = () => {
      report()
      timer = setInterval(report, 12000)
    }
    socket.onclose = () => {
      clearInterval(timer)
      resolve()
    }
    socket.onerror = () => socket.close()
    socket.onmessage = async (e) => {
      if (active) return socket.close()
      active = true
      try {
        const { id, model, prompt } = JSON.parse(e.data)
        const respond = (fields) => {
          if (socket.readyState === 1) socket.send(JSON.stringify({ id, ...fields }))
        }
        try {
          await prepare()
          const { text } = await driver.runPrompt(prompt, {
            model,
            freshChat: true,
            onModelSelected: () => respond({ selected: true }),
            mode: "dom",
            timeoutMs: 600000,
          })
          respond({ text })
        } catch (err) {
          const error =
            {
              authentication_error: "sign_in_required",
              model_unavailable: "model_unavailable",
              mcp_approval_required: "approval_required",
            }[err.code] || "outcome_unknown"
          respond({ error })
        }
      } finally {
        active = false
      }
    }
  })
}
if (!fs.existsSync(profile)) await prepare()
for (;;) {
  try {
    if (!active) await serve()
  } catch {}
  await Bun.sleep(4000)
}
