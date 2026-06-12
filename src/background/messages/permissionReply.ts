import type { PlasmoMessaging } from "@plasmohq/messaging"

import { OpencodeClient } from "~api/opencodeClient"
import { STORAGE_KEYS } from "~storage/keys"
import {
  DEFAULT_OPENCODE_CONFIG,
  type OpencodeConfig
} from "~types/opencode"

export interface PermissionReplyRequest {
  permissionId: string
  response: "allow" | "deny" | "ask"
  remember?: boolean
}

export interface PermissionReplyResponse {
  ok: boolean
  error?: string
}

const handler: PlasmoMessaging.MessageHandler<
  PermissionReplyRequest,
  PermissionReplyResponse
> = async (req, res) => {
  try {
    const body = req.body
    if (!body?.permissionId) {
      res.send({ ok: false, error: "permissionId required" })
      return
    }
    const data = await chrome.storage.local.get([
      STORAGE_KEYS.OPENCODE_CONFIG,
      STORAGE_KEYS.OPENCODE_SESSION_ID
    ])
    const config: OpencodeConfig =
      data[STORAGE_KEYS.OPENCODE_CONFIG] ?? DEFAULT_OPENCODE_CONFIG
    const sessionId = data[STORAGE_KEYS.OPENCODE_SESSION_ID]
    if (!config.baseUrl || !sessionId) {
      res.send({ ok: false, error: "no opencode session configured" })
      return
    }

    const url =
      config.baseUrl.replace(/\/+$/, "") +
      `/session/${encodeURIComponent(sessionId)}/permissions/${encodeURIComponent(body.permissionId)}`

    const headers: Record<string, string> = {
      "Content-Type": "application/json"
    }
    if (config.password) {
      headers.Authorization =
        "Basic " + btoa(`${config.username}:${config.password}`)
    }

    const r = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        response: body.response,
        remember: body.remember ?? false
      })
    })
    if (!r.ok) {
      res.send({
        ok: false,
        error: `opencode replied ${r.status}: ${await r.text()}`
      })
      return
    }
    res.send({ ok: true })
  } catch (err) {
    res.send({ ok: false, error: (err as Error).message })
  }
}

// Silence unused import lint
void OpencodeClient

export default handler
