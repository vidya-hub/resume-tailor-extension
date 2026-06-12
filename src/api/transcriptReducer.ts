import type { OpencodeEvent } from "~api/opencodeEventStream"

/**
 * Reducer that folds a stream of opencode events into compact transcript
 * entries. Designed for cheap re-render — each tool/text part has a stable
 * id, subsequent events mutate it in place rather than spawning new rows.
 *
 * Event sources mapped:
 *   server.connected      → status "connected"
 *   server.heartbeat      → ignored
 *   session.idle          → busy=false
 *   session.busy          → busy=true
 *   session.status        → status text + busy flag inferred
 *   session.updated       → ignored (metadata only)
 *   session.diff          → ignored
 *   session.error         → red status
 *   message.updated       → tracks the active assistant message id
 *   message.part.updated  → upserts a text/tool entry
 *   message.part.delta    → text-delta streaming into an existing entry
 *   message.part.removed  → drops the entry
 *   permission.requested  → permission card
 *   permission.replied    → drops the permission card
 */

export type TranscriptEntry =
  | {
      kind: "status"
      id: string
      level: "info" | "warn" | "error"
      text: string
      ts: number
    }
  | {
      kind: "text"
      id: string
      role: "assistant" | "user"
      messageId: string
      text: string
      ts: number
    }
  | {
      kind: "tool"
      id: string
      messageId: string
      tool: string
      status: "pending" | "running" | "completed" | "error"
      input?: unknown
      output?: string
      ts: number
    }
  | {
      kind: "permission"
      id: string
      permissionId: string
      title: string
      ts: number
    }

export interface TranscriptState {
  entries: TranscriptEntry[]
  /** Map from entry id → index in entries[] for O(1) updates */
  index: Map<string, number>
  busy: boolean
  /** Status string from the most recent session.status event (for the chip) */
  sessionStatus?: string
}

export function emptyTranscript(): TranscriptState {
  return { entries: [], index: new Map(), busy: false }
}

export interface ReducerOpts {
  /** Only fold events for this sessionID. */
  sessionId: string
}

export function reduceEvent(
  state: TranscriptState,
  ev: OpencodeEvent,
  opts: ReducerOpts
): TranscriptState {
  // Connection-level events have no sessionID
  if (ev.type === "server.connected") {
    return appendStatus(state, "Connected to opencode.", "info")
  }
  if (ev.type === "server.heartbeat") return state

  // Filter by sessionID — opencode multiplexes all sessions on one stream
  const props = (ev as any).properties ?? {}
  const sessionId: string | undefined =
    props.sessionID ?? props.part?.sessionID ?? props.info?.sessionID
  if (sessionId && sessionId !== opts.sessionId) return state

  switch (ev.type) {
    case "session.busy":
      return { ...state, busy: true }
    case "session.idle":
      return { ...state, busy: false, sessionStatus: undefined }

    case "session.status": {
      const status = String(props.status ?? "")
      // Anything other than "idle" implies the session is active
      const busy = status !== "" && status !== "idle"
      return { ...state, busy, sessionStatus: status || undefined }
    }

    case "session.updated":
    case "session.diff":
      return state

    case "session.error": {
      const err =
        typeof props.error === "string"
          ? props.error
          : props.error?.message ?? JSON.stringify(props.error)
      return appendStatus(state, String(err), "error")
    }

    case "message.updated":
      // Text content arrives via part events; we don't need to render the
      // outer message here.
      return state

    case "message.part.updated":
      return upsertPart(state, props.part)

    case "message.part.delta":
      return applyDelta(state, props)

    case "message.part.removed": {
      const partId = props.partID
      if (!partId) return state
      return removeEntry(state, String(partId))
    }

    case "permission.requested": {
      const id = `perm:${props.permissionID}`
      const next: TranscriptEntry = {
        kind: "permission",
        id,
        permissionId: String(props.permissionID),
        title:
          typeof props.title === "string"
            ? props.title
            : `Approve ${props.tool ?? "tool"} call`,
        ts: Date.now()
      }
      return appendOrReplace(state, next)
    }

    case "permission.replied":
      return removeEntry(state, `perm:${props.permissionID}`)

    default:
      return state
  }
}

function upsertPart(
  state: TranscriptState,
  part: any
): TranscriptState {
  if (!part) return state
  const id = String(part.id)
  const ts = Date.now()
  const messageId = String(part.messageID)

  let entry: TranscriptEntry | null = null

  if (part.type === "text" && typeof part.text === "string") {
    entry = {
      kind: "text",
      id,
      role: "assistant",
      messageId,
      text: part.text,
      ts
    }
  } else if (part.type === "tool") {
    entry = {
      kind: "tool",
      id,
      messageId,
      tool: String(part.tool ?? part.state?.tool ?? "tool"),
      status: mapToolStatus(part.state?.status),
      input: part.state?.input,
      output: extractToolOutput(part.state),
      ts
    }
  } else if (part.type === "reasoning" && typeof part.text === "string") {
    entry = {
      kind: "text",
      id,
      role: "assistant",
      messageId,
      text: part.text,
      ts
    }
  } else if (
    part.type === "step-start" ||
    part.type === "step-finish" ||
    part.type === "file" ||
    part.type === "snapshot"
  ) {
    return state
  } else {
    return state
  }

  return appendOrReplace(state, entry)
}

/**
 * Apply an in-flight delta to the corresponding entry. opencode emits
 * `field` (e.g. "text", "state.input.command") and `delta` payload — for our
 * UI we focus on text deltas and tool-status deltas.
 */
function applyDelta(state: TranscriptState, props: any): TranscriptState {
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
    const updated: TranscriptEntry = {
      ...entry,
      text: entry.text + piece,
      ts: Date.now()
    }
    return replaceAt(state, idx, updated)
  }

  if (entry.kind === "tool") {
    let next: TranscriptEntry = entry
    if (field.startsWith("state.status") && typeof delta === "string") {
      next = { ...next, status: mapToolStatus(delta) }
    } else if (field.startsWith("state.input")) {
      next = { ...next, input: mergeDeep(next.input, delta) }
    } else if (field.startsWith("state.output") || field === "state.result") {
      const piece = typeof delta === "string" ? delta : ""
      next = {
        ...next,
        output:
          (next.output ?? "") +
          piece.slice(0, Math.max(0, 1200 - (next.output?.length ?? 0)))
      }
    }
    if (next === entry) return state
    return replaceAt(state, idx, next)
  }

  return state
}

function mergeDeep(target: unknown, source: unknown): unknown {
  if (typeof source !== "object" || source === null) return source ?? target
  if (typeof target !== "object" || target === null) return source
  return { ...(target as object), ...(source as object) }
}

function mapToolStatus(
  raw: string | undefined
): "pending" | "running" | "completed" | "error" {
  switch (raw) {
    case "completed":
    case "done":
      return "completed"
    case "running":
    case "executing":
      return "running"
    case "error":
    case "failed":
      return "error"
    default:
      return "pending"
  }
}

function extractToolOutput(state: any): string | undefined {
  if (!state) return undefined
  if (typeof state.output === "string") return state.output.slice(0, 1200)
  if (typeof state.result === "string") return state.result.slice(0, 1200)
  if (state.error)
    return `Error: ${String(state.error).slice(0, 1200)}`
  if (state.metadata?.output)
    return String(state.metadata.output).slice(0, 1200)
  return undefined
}

function appendStatus(
  state: TranscriptState,
  text: string,
  level: "info" | "warn" | "error"
): TranscriptState {
  const id = `status:${state.entries.length}:${text.slice(0, 20)}`
  return appendOrReplace(state, {
    kind: "status",
    id,
    level,
    text,
    ts: Date.now()
  })
}

function appendOrReplace(
  state: TranscriptState,
  entry: TranscriptEntry
): TranscriptState {
  const existingIdx = state.index.get(entry.id)
  if (existingIdx != null) return replaceAt(state, existingIdx, entry)
  const entries = [...state.entries, entry]
  const index = new Map(state.index)
  index.set(entry.id, entries.length - 1)
  return { ...state, entries, index }
}

function replaceAt(
  state: TranscriptState,
  idx: number,
  entry: TranscriptEntry
): TranscriptState {
  const entries = state.entries.slice()
  entries[idx] = entry
  return { ...state, entries }
}

function removeEntry(
  state: TranscriptState,
  id: string
): TranscriptState {
  const idx = state.index.get(id)
  if (idx == null) return state
  const entries = state.entries.slice()
  entries.splice(idx, 1)
  const index = new Map<string, number>()
  entries.forEach((e, i) => index.set(e.id, i))
  return { ...state, entries, index }
}
