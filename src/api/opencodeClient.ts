import type { OpencodeConfig, OpencodeSessionRef } from "~types/opencode"
import { STORAGE_KEYS } from "~storage/keys"

/**
 * Thin client over the `opencode serve` HTTP API.
 *
 * KEY INVARIANT: this client **never** auto-creates or auto-rotates the
 * persistent session id. The session id is read from
 * `chrome.storage.local[STORAGE_KEYS.OPENCODE_SESSION_ID]` on every call. If
 * the id is missing or empty, the public methods throw `NoSessionError` and
 * the calling UI is responsible for prompting the user.
 *
 * The ONE place that may create a new session is {@link createSession}, which
 * is wired exclusively to an explicit user action ("New session" button in
 * the options page).
 */
export class OpencodeClient {
  private readonly config: OpencodeConfig

  constructor(config: OpencodeConfig) {
    if (!config.baseUrl)
      throw new Error("OpencodeClient: baseUrl is required")
    this.config = config
  }

  // ─── Low-level HTTP ─────────────────────────────────────────────────────

  private authHeader(): Record<string, string> {
    if (!this.config.password) return {}
    const token = btoa(`${this.config.username}:${this.config.password}`)
    return { Authorization: `Basic ${token}` }
  }

  private url(path: string): string {
    return `${this.config.baseUrl.replace(/\/+$/, "")}${path}`
  }

  private async request<T>(
    path: string,
    init?: RequestInit & { timeoutMs?: number }
  ): Promise<T> {
    const ctrl = new AbortController()
    const timeoutMs = init?.timeoutMs ?? 180_000
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    try {
      const res = await fetch(this.url(path), {
        ...init,
        signal: ctrl.signal,
        headers: {
          "Content-Type": "application/json",
          ...this.authHeader(),
          ...(init?.headers ?? {})
        }
      })
      if (!res.ok) {
        const body = await res.text().catch(() => "")
        throw new HttpError(
          `opencode ${init?.method ?? "GET"} ${path} → ${res.status}: ${body.slice(0, 400)}`,
          res.status
        )
      }
      // Some endpoints return 204 No Content
      if (res.status === 204) return undefined as T
      return (await res.json()) as T
    } finally {
      clearTimeout(timer)
    }
  }

  // ─── Health / discovery ────────────────────────────────────────────────

  /** Pings `/global/health`. Returns true if reachable AND auth is valid. */
  async testConnection(): Promise<{
    ok: boolean
    version?: string
    error?: string
  }> {
    try {
      const r = await this.request<{ healthy: boolean; version: string }>(
        "/global/health",
        { method: "GET", timeoutMs: 5_000 }
      )
      return { ok: r.healthy === true, version: r.version }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  }

  /**
   * Fetch a file from the opencode server as raw bytes.
   *
   * The native `/file/content` endpoint mangles binary payloads (it returns
   * them as text/html and corrupts them), so we instead run a `base64`
   * command via `POST /session/:id/shell` and decode the assistant's bash
   * tool-output. The resume-tailor agent already permits `base64 …`
   * against the output directory.
   */
  async fetchFile(absolutePath: string): Promise<{
    contentType: string
    bytes: Uint8Array
  }> {
    const sessionId = await OpencodeClient.requireSessionId()

    // -w 0 (Linux GNU) is not available on macOS' BSD base64; the default
    // wraps at 76 chars, which we strip on receive. Use "base64 < FILE" so
    // the wrapper doesn't print "Foo.pdf: " in front of the data.
    const command = `base64 < ${shellQuote(absolutePath)}`

    const body: Record<string, unknown> = {
      agent: "resume-tailor",
      command
    }

    const res = await this.request<{
      info: { id: string }
      parts: Array<{
        type: string
        tool?: string
        state?: {
          status?: string
          output?: string
          error?: unknown
        }
      }>
    }>(`/session/${encodeURIComponent(sessionId)}/shell`, {
      method: "POST",
      body: JSON.stringify(body),
      timeoutMs: 60_000
    })

    const toolPart = res.parts.find(
      (p) => p.type === "tool" && (p.tool === "bash" || p.state)
    )
    if (!toolPart?.state) {
      throw new Error("opencode /shell returned no tool part")
    }
    if (toolPart.state.status !== "completed") {
      throw new Error(
        `base64 read failed: ${
          typeof toolPart.state.error === "string"
            ? toolPart.state.error
            : JSON.stringify(toolPart.state.error ?? toolPart.state.status)
        }`
      )
    }
    const b64 = (toolPart.state.output ?? "").replace(/\s+/g, "")
    if (!b64) throw new Error("base64 output was empty (file missing?)")

    let bin: string
    try {
      bin = atob(b64)
    } catch (err) {
      throw new Error(`base64 decode failed: ${(err as Error).message}`)
    }

    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)

    return {
      contentType: guessContentType(absolutePath),
      bytes
    }
  }

  /** List provider/model pairs available on this opencode instance. */
  async listProviders(): Promise<
    Array<{ providerId: string; modelId: string; label: string }>
  > {
    const data = await this.request<{
      providers: Array<{ id: string; name?: string; models: Record<string, { id: string; name?: string }> }>
    }>("/config/providers", { method: "GET", timeoutMs: 8_000 })

    const out: Array<{ providerId: string; modelId: string; label: string }> = []
    for (const p of data.providers ?? []) {
      for (const m of Object.values(p.models ?? {})) {
        out.push({
          providerId: p.id,
          modelId: m.id,
          label: `${p.name ?? p.id} / ${m.name ?? m.id}`
        })
      }
    }
    return out
  }

  // ─── Persistent session lifecycle (the only place that mutates it) ──────

  /**
   * The ONE method that creates a brand-new opencode session. Wired only to
   * the user-facing "New session" button in the options page.
   *
   * Persists the new session id as the active id and appends it to history.
   */
  async createSession(title: string): Promise<OpencodeSessionRef> {
    const s = await this.request<{ id: string; title?: string }>("/session", {
      method: "POST",
      body: JSON.stringify({ title })
    })

    const ref: OpencodeSessionRef = {
      id: s.id,
      title: s.title || title,
      createdAt: new Date().toISOString(),
      lastUsedAt: new Date().toISOString()
    }

    const { [STORAGE_KEYS.OPENCODE_SESSION_HISTORY]: prev = [] } =
      await chrome.storage.local.get(STORAGE_KEYS.OPENCODE_SESSION_HISTORY)
    const history: OpencodeSessionRef[] = [
      ref,
      ...(prev as OpencodeSessionRef[]).filter((r) => r.id !== ref.id)
    ].slice(0, 20)

    await chrome.storage.local.set({
      [STORAGE_KEYS.OPENCODE_SESSION_ID]: ref.id,
      [STORAGE_KEYS.OPENCODE_SESSION_HISTORY]: history
    })

    return ref
  }

  /** Get the active session id, or throw NoSessionError if none configured. */
  static async requireSessionId(): Promise<string> {
    const { [STORAGE_KEYS.OPENCODE_SESSION_ID]: id } =
      await chrome.storage.local.get(STORAGE_KEYS.OPENCODE_SESSION_ID)
    if (!id || typeof id !== "string") throw new NoSessionError()
    return id
  }

  /** Verify the configured session still exists on the server. */
  async verifySession(): Promise<{ exists: boolean; title?: string }> {
    const id = await OpencodeClient.requireSessionId()
    try {
      const s = await this.request<{ id: string; title?: string }>(
        `/session/${encodeURIComponent(id)}`,
        { method: "GET", timeoutMs: 8_000 }
      )
      return { exists: true, title: s.title }
    } catch (err) {
      if (err instanceof HttpError && err.status === 404)
        return { exists: false }
      throw err
    }
  }

  /** Update lastUsedAt timestamp for the active session in history. */
  private async touchSession(id: string): Promise<void> {
    const { [STORAGE_KEYS.OPENCODE_SESSION_HISTORY]: prev = [] } =
      await chrome.storage.local.get(STORAGE_KEYS.OPENCODE_SESSION_HISTORY)
    const history = (prev as OpencodeSessionRef[]).map((r) =>
      r.id === id ? { ...r, lastUsedAt: new Date().toISOString() } : r
    )
    await chrome.storage.local.set({
      [STORAGE_KEYS.OPENCODE_SESSION_HISTORY]: history
    })
  }

  // ─── Messaging (always against the persistent session) ─────────────────

  /**
   * Send a single user message into the persistent session and return the
   * assistant's final textual reply (concatenation of all text parts).
   *
   * @param opts.agent  Optional opencode agent name (e.g. "resume-tailor").
   * @param opts.model  Optional provider/model override.
   * @param opts.system Optional per-call system prompt override.
   */
  async sendMessage(opts: {
    text: string
    agent?: string
    model?: string
    system?: string
    /** Override timeout for big LaTeX-generation calls. */
    timeoutMs?: number
  }): Promise<string> {
    const sessionId = await OpencodeClient.requireSessionId()

    const body: Record<string, unknown> = {
      parts: [{ type: "text", text: opts.text }]
    }
    if (opts.agent) body.agent = opts.agent
    if (opts.model) body.model = parseModelString(opts.model)
    if (opts.system) body.system = opts.system

    const res = await this.request<{
      info: { id: string }
      parts: Array<{ type: string; text?: string }>
    }>(`/session/${encodeURIComponent(sessionId)}/message`, {
      method: "POST",
      body: JSON.stringify(body),
      timeoutMs: opts.timeoutMs ?? 300_000
    })

    await this.touchSession(sessionId)

    return (res.parts ?? [])
      .filter((p) => p.type === "text" && typeof p.text === "string")
      .map((p) => p.text as string)
      .join("\n")
      .trim()
  }

  /**
   * Send a message but DON'T wait for the reply — opencode begins processing
   * immediately and the UI consumes results via the SSE event stream. Returns
   * the message id created.
   */
  async sendMessageAsync(opts: {
    text: string
    agent?: string
    model?: string
    system?: string
  }): Promise<void> {
    const sessionId = await OpencodeClient.requireSessionId()

    const body: Record<string, unknown> = {
      parts: [{ type: "text", text: opts.text }]
    }
    if (opts.agent) body.agent = opts.agent
    if (opts.model) body.model = parseModelString(opts.model)
    if (opts.system) body.system = opts.system

    await this.request<void>(
      `/session/${encodeURIComponent(sessionId)}/prompt_async`,
      {
        method: "POST",
        body: JSON.stringify(body),
        timeoutMs: 15_000
      }
    )

    await this.touchSession(sessionId)
  }

  /**
   * Stop the currently running turn in the persistent session, if any.
   * Useful for a "Cancel" button in the dialog.
   */
  async abort(): Promise<void> {
    const sessionId = await OpencodeClient.requireSessionId()
    await this.request<boolean>(
      `/session/${encodeURIComponent(sessionId)}/abort`,
      { method: "POST", timeoutMs: 8_000 }
    )
  }
}

// ─── Error types ────────────────────────────────────────────────────────

export class HttpError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message)
    this.name = "HttpError"
  }
}

export class NoSessionError extends Error {
  constructor() {
    super(
      "No persistent opencode session is configured. Open the extension " +
        "options and click 'New session' to create one."
    )
    this.name = "NoSessionError"
  }
}

/**
 * opencode expects `model` as `{providerID, modelID}`. The extension stores
 * it as the user-friendly "provider/model" string. Split it here.
 */
export function parseModelString(
  model: string | { providerID: string; modelID: string }
): { providerID: string; modelID: string } {
  if (typeof model !== "string") return model
  const idx = model.indexOf("/")
  if (idx <= 0)
    throw new Error(
      `Invalid model "${model}" — expected "providerID/modelID" (e.g. "github-copilot/claude-sonnet-4.6")`
    )
  return {
    providerID: model.slice(0, idx),
    modelID: model.slice(idx + 1)
  }
}

/**
 * Wrap a bash argument safely for single-quoted interpolation.
 *   /Users/vidya/file.pdf  →  '/Users/vidya/file.pdf'
 *   /tmp/it's a file.pdf   →  '/tmp/it'\''s a file.pdf'
 */
function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`
}

function guessContentType(absolutePath: string): string {
  const lower = absolutePath.toLowerCase()
  if (lower.endsWith(".pdf")) return "application/pdf"
  if (lower.endsWith(".tex")) return "text/x-tex"
  if (lower.endsWith(".md")) return "text/markdown"
  if (lower.endsWith(".json")) return "application/json"
  if (lower.endsWith(".txt")) return "text/plain"
  if (lower.endsWith(".png")) return "image/png"
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg"
  return "application/octet-stream"
}
