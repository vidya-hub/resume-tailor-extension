import type { PlasmoMessaging } from "@plasmohq/messaging"

import { OpencodeClient, parseModelString } from "~api/opencodeClient"
import { STORAGE_KEYS } from "~storage/keys"
import {
  DEFAULT_MODEL_TAILOR,
  DEFAULT_OPENCODE_AGENT,
  DEFAULT_OPENCODE_CONFIG,
  type OpencodeConfig
} from "~types/opencode"

export interface SendPromptRequest {
  /** Raw text to send. The caller is responsible for prompt assembly. */
  text: string
  /** When true, uses `/prompt_async` (fire-and-forget). When false (default),
   *  uses `/message` and waits for the assistant's final reply. The side
   *  panel uses true so it can stream events. */
  fireAndForget?: boolean
  /** Override the configured tailor model */
  model?: string
}

export interface SendPromptResponse {
  ok: boolean
  error?: string
  /** When fireAndForget=false, the final assistant text */
  reply?: string
}

const handler: PlasmoMessaging.MessageHandler<
  SendPromptRequest,
  SendPromptResponse
> = async (req, res) => {
  try {
    const body = req.body
    if (!body?.text?.trim()) {
      res.send({ ok: false, error: "text is required" })
      return
    }

    const storage = await chrome.storage.local.get([
      STORAGE_KEYS.OPENCODE_CONFIG,
      STORAGE_KEYS.OPENCODE_SESSION_ID,
      STORAGE_KEYS.OPENCODE_AGENT,
      STORAGE_KEYS.MODEL_TAILOR
    ])
    const config: OpencodeConfig =
      storage[STORAGE_KEYS.OPENCODE_CONFIG] ?? DEFAULT_OPENCODE_CONFIG
    if (!config.baseUrl) {
      res.send({ ok: false, error: "opencode server is not configured" })
      return
    }
    if (!storage[STORAGE_KEYS.OPENCODE_SESSION_ID]) {
      res.send({ ok: false, error: "no persistent session" })
      return
    }

    const agent: string =
      storage[STORAGE_KEYS.OPENCODE_AGENT] || DEFAULT_OPENCODE_AGENT
    const model: string =
      body.model ?? storage[STORAGE_KEYS.MODEL_TAILOR] ?? DEFAULT_MODEL_TAILOR
    // Validate now so the user gets a clear error instead of an opencode 400.
    parseModelString(model)

    const client = new OpencodeClient(config)
    if (body.fireAndForget) {
      await client.sendMessageAsync({ text: body.text, agent, model })
      res.send({ ok: true })
    } else {
      const reply = await client.sendMessage({
        text: body.text,
        agent,
        model
      })
      res.send({ ok: true, reply })
    }
  } catch (err) {
    res.send({ ok: false, error: (err as Error).message })
  }
}

export default handler
