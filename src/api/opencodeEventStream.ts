import type { OpencodeConfig } from "~types/opencode"

/**
 * Live opencode event consumer.
 *
 * Background MV3 service workers can't hold an EventSource open across idle
 * timeouts, so the SSE consumer runs in the side panel itself (panel lifetime
 * is exactly what we want).
 *
 * Browser EventSource ignores `headers` and `credentials` for cross-origin
 * URLs, so we use `fetch` + manual SSE parser to get auth + AbortController.
 */

export type OpencodeEvent =
  | { type: "server.connected"; properties: Record<string, unknown> }
  | { type: "server.heartbeat"; properties: Record<string, unknown> }
  | { type: "session.idle"; properties: { sessionID: string } }
  | { type: "session.busy"; properties: { sessionID: string } }
  | {
      type: "session.status"
      properties: { sessionID: string; status: string }
    }
  | {
      type: "session.updated"
      properties: { sessionID: string; info?: unknown }
    }
  | {
      type: "session.error"
      properties: { sessionID: string; error: unknown }
    }
  | {
      type: "session.diff"
      properties: { sessionID: string; diff: unknown }
    }
  | {
      type: "message.updated"
      properties: {
        sessionID: string
        info: {
          id: string
          role: "user" | "assistant"
          [k: string]: unknown
        }
      }
    }
  | {
      type: "message.part.updated"
      properties: {
        sessionID: string
        part: {
          id: string
          messageID: string
          sessionID: string
          type: string
          [k: string]: unknown
        }
        time?: number
      }
    }
  | {
      type: "message.part.delta"
      properties: {
        sessionID: string
        messageID: string
        partID: string
        field: string
        delta: unknown
      }
    }
  | {
      type: "message.part.removed"
      properties: { sessionID: string; messageID: string; partID: string }
    }
  | {
      type: "permission.requested"
      properties: {
        sessionID: string
        permissionID: string
        [k: string]: unknown
      }
    }
  | {
      type: "permission.replied"
      properties: {
        sessionID: string
        permissionID: string
        response: string
      }
    }
  | { type: string; properties?: Record<string, unknown> }

export interface StreamHandlers {
  onEvent: (ev: OpencodeEvent) => void
  onError?: (err: Error) => void
  onClose?: () => void
}

export class OpencodeEventStream {
  private aborter: AbortController | null = null
  private closed = false

  constructor(
    private readonly config: OpencodeConfig,
    private readonly handlers: StreamHandlers
  ) {}

  start(): void {
    if (this.aborter) return
    this.closed = false
    this.aborter = new AbortController()
    void this.run(this.aborter.signal)
  }

  stop(): void {
    this.closed = true
    this.aborter?.abort()
    this.aborter = null
  }

  private authHeader(): Record<string, string> {
    if (!this.config.password) return {}
    const token = btoa(`${this.config.username}:${this.config.password}`)
    return { Authorization: `Basic ${token}` }
  }

  private async run(signal: AbortSignal): Promise<void> {
    const url = this.config.baseUrl.replace(/\/+$/, "") + "/event"

    try {
      const res = await fetch(url, {
        method: "GET",
        signal,
        headers: {
          Accept: "text/event-stream",
          "Cache-Control": "no-cache",
          ...this.authHeader()
        }
      })
      if (!res.ok || !res.body) {
        this.handlers.onError?.(
          new Error(`opencode /event ${res.status}: ${await res.text()}`)
        )
        return
      }

      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
      let buf = ""

      while (!this.closed) {
        const { value, done } = await reader.read()
        if (done) break
        buf += value
        let idx: number
        while ((idx = buf.indexOf("\n\n")) >= 0) {
          const raw = buf.slice(0, idx)
          buf = buf.slice(idx + 2)
          const ev = parseSseChunk(raw)
          if (ev) this.handlers.onEvent(ev)
        }
      }
    } catch (err) {
      if ((err as DOMException)?.name === "AbortError") return
      this.handlers.onError?.(err as Error)
    } finally {
      this.handlers.onClose?.()
    }
  }
}

function parseSseChunk(raw: string): OpencodeEvent | null {
  const dataLines: string[] = []
  for (const line of raw.split("\n")) {
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).replace(/^ /, ""))
    }
  }
  if (!dataLines.length) return null
  try {
    return JSON.parse(dataLines.join("\n")) as OpencodeEvent
  } catch {
    return null
  }
}
