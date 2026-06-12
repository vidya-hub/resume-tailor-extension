// Smoke test for the side-panel SSE + reducer pipeline against a live opencode
// serve instance. Runs the same code paths the extension does, minus the React
// rendering.
//
// Usage:
//   OPENCODE_BASE=http://127.0.0.1:4096 \
//   OPENCODE_PASSWORD=smoketest \
//   OPENCODE_SESSION_ID=ses_... \
//   node scripts/smoke-stream.mjs

const base = process.env.OPENCODE_BASE ?? "http://127.0.0.1:4096"
const auth = Buffer.from(
  `${process.env.OPENCODE_USER ?? "opencode"}:${process.env.OPENCODE_PASSWORD ?? ""}`
).toString("base64")
const SID = process.env.OPENCODE_SESSION_ID
if (!SID) {
  console.error("missing OPENCODE_SESSION_ID")
  process.exit(2)
}
const MODEL = process.env.OPENCODE_MODEL ?? "github-copilot/gpt-5-mini"
const AGENT = process.env.OPENCODE_AGENT ?? "resume-tailor"

const [providerID, modelID] = MODEL.split("/")
const headers = {
  Authorization: "Basic " + auth,
  "Content-Type": "application/json"
}

// ──────────────────────────────────────────────────────────────────────
// Inline copy of the reducer logic (kept tiny on purpose)
// ──────────────────────────────────────────────────────────────────────

function emptyTranscript() {
  return { entries: [], index: new Map(), busy: false, sessionStatus: undefined }
}

function reduceEvent(state, ev, opts) {
  if (ev.type === "server.connected")
    return appendStatus(state, "connected", "info")
  if (ev.type === "server.heartbeat") return state
  const props = ev.properties ?? {}
  const sessionId =
    props.sessionID ?? props.part?.sessionID ?? props.info?.sessionID
  if (sessionId && sessionId !== opts.sessionId) return state

  switch (ev.type) {
    case "session.busy":
      return { ...state, busy: true }
    case "session.idle":
      return { ...state, busy: false, sessionStatus: undefined }
    case "session.status": {
      const status = String(props.status ?? "")
      return { ...state, busy: status !== "" && status !== "idle", sessionStatus: status || undefined }
    }
    case "session.updated":
    case "session.diff":
      return state
    case "session.error": {
      const err = typeof props.error === "string" ? props.error : JSON.stringify(props.error)
      return appendStatus(state, err, "error")
    }
    case "message.part.updated":
      return upsertPart(state, props.part)
    case "message.part.delta":
      return applyDelta(state, props)
    case "message.part.removed":
      return removeEntry(state, String(props.partID ?? ""))
    default:
      return state
  }
}

function upsertPart(state, part) {
  if (!part) return state
  const id = String(part.id)
  if (part.type === "text" && typeof part.text === "string") {
    return appendOrReplace(state, {
      kind: "text",
      id,
      role: "assistant",
      messageId: String(part.messageID),
      text: part.text
    })
  }
  if (part.type === "tool") {
    return appendOrReplace(state, {
      kind: "tool",
      id,
      messageId: String(part.messageID),
      tool: String(part.tool ?? part.state?.tool ?? "tool"),
      status: mapToolStatus(part.state?.status),
      input: part.state?.input,
      output: typeof part.state?.output === "string" ? part.state.output.slice(0, 1200) : undefined
    })
  }
  return state
}

function applyDelta(state, props) {
  const partId = String(props.partID ?? "")
  if (!partId) return state
  const idx = state.index.get(partId)
  if (idx == null) return state
  const entry = state.entries[idx]
  if (!entry) return state
  const field = String(props.field ?? "")
  const delta = props.delta

  if (entry.kind === "text" && (field === "text" || field === "")) {
    const piece = typeof delta === "string" ? delta : ""
    if (!piece) return state
    const next = { ...entry, text: entry.text + piece }
    return replaceAt(state, idx, next)
  }
  if (entry.kind === "tool") {
    let next = entry
    if (field.startsWith("state.status") && typeof delta === "string") {
      next = { ...next, status: mapToolStatus(delta) }
    } else if (field.startsWith("state.input")) {
      next = { ...next, input: { ...(next.input ?? {}), ...(typeof delta === "object" ? delta : {}) } }
    } else if (field.startsWith("state.output") || field === "state.result") {
      const piece = typeof delta === "string" ? delta : ""
      next = { ...next, output: ((next.output ?? "") + piece).slice(0, 1200) }
    }
    if (next === entry) return state
    return replaceAt(state, idx, next)
  }
  return state
}

function mapToolStatus(raw) {
  if (raw === "completed" || raw === "done") return "completed"
  if (raw === "running" || raw === "executing") return "running"
  if (raw === "error" || raw === "failed") return "error"
  return "pending"
}

function appendStatus(state, text, level) {
  return appendOrReplace(state, {
    kind: "status",
    id: `status:${state.entries.length}:${text.slice(0, 20)}`,
    level,
    text
  })
}

function appendOrReplace(state, entry) {
  const existingIdx = state.index.get(entry.id)
  if (existingIdx != null) return replaceAt(state, existingIdx, entry)
  const entries = [...state.entries, entry]
  const index = new Map(state.index)
  index.set(entry.id, entries.length - 1)
  return { ...state, entries, index }
}

function replaceAt(state, idx, entry) {
  const entries = state.entries.slice()
  entries[idx] = entry
  return { ...state, entries }
}

function removeEntry(state, id) {
  const idx = state.index.get(id)
  if (idx == null) return state
  const entries = state.entries.slice()
  entries.splice(idx, 1)
  const index = new Map()
  entries.forEach((e, i) => index.set(e.id, i))
  return { ...state, entries, index }
}

// ──────────────────────────────────────────────────────────────────────
// Run
// ──────────────────────────────────────────────────────────────────────

let state = emptyTranscript()
const ctrl = new AbortController()
const startedAt = Date.now()
let idleAtLeastOnce = false
const seenEventTypes = new Set()
const seenToolNames = new Set()
const textDeltaCounts = new Map()

function summarise() {
  const tools = state.entries.filter((e) => e.kind === "tool")
  const texts = state.entries.filter((e) => e.kind === "text")
  return {
    entries: state.entries.length,
    tools: tools.length,
    texts: texts.length,
    busy: state.busy,
    sessionStatus: state.sessionStatus,
    lastTextTail: texts.length
      ? texts[texts.length - 1].text.slice(-220)
      : null,
    toolList: tools.map((t) => `${t.tool}(${t.status})`)
  }
}

async function main() {
  // 1) Open SSE
  const sseRes = await fetch(`${base}/event`, {
    headers,
    signal: ctrl.signal
  })
  if (!sseRes.ok) throw new Error(`/event status ${sseRes.status}`)
  const reader = sseRes.body.pipeThrough(new TextDecoderStream()).getReader()

  // 2) Kick a run (small enough to finish in <30s but still emits tool calls)
  setTimeout(async () => {
    const r = await fetch(`${base}/session/${SID}/prompt_async`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        agent: AGENT,
        model: { providerID, modelID },
        parts: [
          {
            type: "text",
            text:
              "[TASK: extract_job]\n\nReply with this exact JSON (no shell, no files): " +
              '{"companyName":"SmokeCo","jobTitle":"SmokeRole","jobDescription":"Smoke test."}'
          }
        ]
      })
    })
    console.log(`[t+${ms()}] kicked prompt_async, status=${r.status}`)
  }, 300)

  // 3) Drain the stream until session.idle (post-run)
  let buf = ""
  while (true) {
    if (idleAtLeastOnce && Date.now() - startedAt > 5000) break
    if (Date.now() - startedAt > 90_000) {
      console.log("[timeout] forcing end after 90s")
      break
    }
    const { value, done } = await reader.read()
    if (done) break
    buf += value
    let idx
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const raw = buf.slice(0, idx)
      buf = buf.slice(idx + 2)
      const ev = parseSseChunk(raw)
      if (!ev) continue
      seenEventTypes.add(ev.type)
      if (ev.type === "message.part.delta")
        textDeltaCounts.set(
          ev.properties?.field ?? "?",
          (textDeltaCounts.get(ev.properties?.field ?? "?") ?? 0) + 1
        )
      if (ev.type === "message.part.updated" && ev.properties?.part?.type === "tool")
        seenToolNames.add(ev.properties.part.tool ?? ev.properties.part.state?.tool ?? "?")
      state = reduceEvent(state, ev, { sessionId: SID })
      if (ev.type === "session.idle") idleAtLeastOnce = true
    }
  }

  ctrl.abort()
  console.log("\n=== final transcript ===")
  console.dir(summarise(), { depth: 4, breakLength: 120 })
  console.log("\n=== distinct event types ===")
  console.log([...seenEventTypes].sort().join(", "))
  console.log("\n=== tool calls observed ===")
  console.log([...seenToolNames].sort().join(", ") || "(none)")
  console.log("\n=== delta field counts ===")
  console.log(Object.fromEntries(textDeltaCounts))
}

function ms() {
  return ((Date.now() - startedAt) / 1000).toFixed(1) + "s"
}

function parseSseChunk(raw) {
  const dataLines = []
  for (const line of raw.split("\n"))
    if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""))
  if (!dataLines.length) return null
  try {
    return JSON.parse(dataLines.join("\n"))
  } catch {
    return null
  }
}

main().catch((err) => {
  if (err.name !== "AbortError") {
    console.error("fatal:", err)
    process.exit(1)
  }
})
