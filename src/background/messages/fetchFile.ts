import type { PlasmoMessaging } from "@plasmohq/messaging"

import { OpencodeClient } from "~api/opencodeClient"
import { STORAGE_KEYS } from "~storage/keys"
import {
  DEFAULT_OPENCODE_CONFIG,
  type OpencodeConfig
} from "~types/opencode"

export interface FetchFileRequest {
  /** Absolute path on the machine running `opencode serve` */
  path: string
}

export interface FetchFileResponse {
  ok: boolean
  contentType?: string
  /** base64-encoded file body */
  bytesBase64?: string
  /** Original byte length, useful for the UI status line */
  size?: number
  error?: string
}

/**
 * Read a file via opencode's `/file/content` endpoint and ship it back to the
 * caller as base64. Used by the PDF viewer to embed generated documents
 * without ever touching the local filesystem from the extension.
 */
const handler: PlasmoMessaging.MessageHandler<
  FetchFileRequest,
  FetchFileResponse
> = async (req, res) => {
  try {
    const path = req.body?.path?.trim()
    if (!path) {
      res.send({ ok: false, error: "path is required" })
      return
    }
    const data = await chrome.storage.local.get(STORAGE_KEYS.OPENCODE_CONFIG)
    const config: OpencodeConfig =
      data[STORAGE_KEYS.OPENCODE_CONFIG] ?? DEFAULT_OPENCODE_CONFIG
    if (!config.baseUrl) {
      res.send({ ok: false, error: "opencode server not configured" })
      return
    }

    const client = new OpencodeClient(config)
    const { contentType, bytes } = await client.fetchFile(path)
    res.send({
      ok: true,
      contentType,
      size: bytes.byteLength,
      bytesBase64: uint8ToBase64(bytes)
    })
  } catch (err) {
    res.send({ ok: false, error: (err as Error).message })
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000
  let binary = ""
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(
      ...bytes.subarray(i, Math.min(i + CHUNK, bytes.length))
    )
  }
  return btoa(binary)
}

export default handler
