import type { PlasmoMessaging } from "@plasmohq/messaging"

import { OpencodeClient } from "~api/opencodeClient"
import { STORAGE_KEYS } from "~storage/keys"
import {
  DEFAULT_OPENCODE_CONFIG,
  type OpencodeConfig,
  type OpencodeSessionRef
} from "~types/opencode"

/**
 * Session lifecycle message handler. Three operations:
 *   - create: explicitly POST /session and store the new id as active.
 *   - verify: confirm the active id still exists on the server.
 *   - set:    point the extension at an existing session id without creating
 *             a new one (e.g. user pasted a session id from `opencode session
 *             list`).
 *
 * The extension never auto-rotates; only these explicit ops change the id.
 */
export interface OpencodeSessionRequest {
  op: "create" | "verify" | "set" | "clear"
  title?: string
  sessionId?: string
}

export interface OpencodeSessionResponse {
  ok: boolean
  activeSessionId?: string
  session?: OpencodeSessionRef
  history?: OpencodeSessionRef[]
  error?: string
}

const handler: PlasmoMessaging.MessageHandler<
  OpencodeSessionRequest,
  OpencodeSessionResponse
> = async (req, res) => {
  try {
    const op = req.body?.op
    if (!op) {
      res.send({ ok: false, error: "op is required" })
      return
    }

    const storage = await chrome.storage.local.get([
      STORAGE_KEYS.OPENCODE_CONFIG,
      STORAGE_KEYS.OPENCODE_SESSION_HISTORY
    ])
    const config: OpencodeConfig =
      storage[STORAGE_KEYS.OPENCODE_CONFIG] ?? DEFAULT_OPENCODE_CONFIG
    const history: OpencodeSessionRef[] =
      storage[STORAGE_KEYS.OPENCODE_SESSION_HISTORY] ?? []

    if (op === "clear") {
      await chrome.storage.local.remove(STORAGE_KEYS.OPENCODE_SESSION_ID)
      res.send({ ok: true, history })
      return
    }

    if (op === "set") {
      const id = req.body?.sessionId?.trim()
      if (!id) {
        res.send({ ok: false, error: "sessionId is required for op=set" })
        return
      }
      const client = new OpencodeClient(config)
      try {
        // store first so requireSessionId() inside verifySession() finds it
        await chrome.storage.local.set({
          [STORAGE_KEYS.OPENCODE_SESSION_ID]: id
        })
        const v = await client.verifySession()
        if (!v.exists) {
          // roll back
          await chrome.storage.local.remove(STORAGE_KEYS.OPENCODE_SESSION_ID)
          res.send({ ok: false, error: `session ${id} not found on server` })
          return
        }
        const ref: OpencodeSessionRef = {
          id,
          title: v.title ?? "(imported)",
          createdAt: new Date().toISOString(),
          lastUsedAt: new Date().toISOString()
        }
        const nextHistory = [
          ref,
          ...history.filter((r) => r.id !== id)
        ].slice(0, 20)
        await chrome.storage.local.set({
          [STORAGE_KEYS.OPENCODE_SESSION_HISTORY]: nextHistory
        })
        res.send({
          ok: true,
          activeSessionId: id,
          session: ref,
          history: nextHistory
        })
      } catch (err) {
        await chrome.storage.local.remove(STORAGE_KEYS.OPENCODE_SESSION_ID)
        res.send({ ok: false, error: (err as Error).message })
      }
      return
    }

    if (op === "verify") {
      const client = new OpencodeClient(config)
      const v = await client.verifySession()
      const { [STORAGE_KEYS.OPENCODE_SESSION_ID]: id } =
        await chrome.storage.local.get(STORAGE_KEYS.OPENCODE_SESSION_ID)
      res.send({
        ok: v.exists,
        activeSessionId: typeof id === "string" ? id : undefined,
        history
      })
      return
    }

    // op === "create"
    const client = new OpencodeClient(config)
    const title =
      req.body?.title?.trim() ||
      `Resume Tailor — ${new Date().toISOString().slice(0, 16).replace("T", " ")}`
    const ref = await client.createSession(title)
    const updated = await chrome.storage.local.get(
      STORAGE_KEYS.OPENCODE_SESSION_HISTORY
    )
    res.send({
      ok: true,
      activeSessionId: ref.id,
      session: ref,
      history: updated[STORAGE_KEYS.OPENCODE_SESSION_HISTORY] ?? []
    })
  } catch (err) {
    res.send({ ok: false, error: (err as Error).message })
  }
}

export default handler
