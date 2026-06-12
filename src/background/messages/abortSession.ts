import type { PlasmoMessaging } from "@plasmohq/messaging"

import { OpencodeClient } from "~api/opencodeClient"
import { STORAGE_KEYS } from "~storage/keys"
import {
  DEFAULT_OPENCODE_CONFIG,
  type OpencodeConfig
} from "~types/opencode"

export interface AbortSessionResponse {
  ok: boolean
  error?: string
}

const handler: PlasmoMessaging.MessageHandler<
  Record<string, never>,
  AbortSessionResponse
> = async (_req, res) => {
  try {
    const data = await chrome.storage.local.get(STORAGE_KEYS.OPENCODE_CONFIG)
    const config: OpencodeConfig =
      data[STORAGE_KEYS.OPENCODE_CONFIG] ?? DEFAULT_OPENCODE_CONFIG
    if (!config.baseUrl) {
      res.send({ ok: false, error: "no opencode config" })
      return
    }
    const client = new OpencodeClient(config)
    await client.abort()
    res.send({ ok: true })
  } catch (err) {
    res.send({ ok: false, error: (err as Error).message })
  }
}

export default handler
