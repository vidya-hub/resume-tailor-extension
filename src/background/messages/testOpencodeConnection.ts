import type { PlasmoMessaging } from "@plasmohq/messaging"

import { OpencodeClient } from "~api/opencodeClient"
import type { OpencodeConfig } from "~types/opencode"

export interface TestOpencodeRequest {
  config: OpencodeConfig
}

export interface TestOpencodeResponse {
  ok: boolean
  version?: string
  error?: string
}

const handler: PlasmoMessaging.MessageHandler<
  TestOpencodeRequest,
  TestOpencodeResponse
> = async (req, res) => {
  try {
    const config = req.body?.config
    if (!config?.baseUrl) {
      res.send({ ok: false, error: "baseUrl is required" })
      return
    }
    const client = new OpencodeClient(config)
    res.send(await client.testConnection())
  } catch (err) {
    res.send({ ok: false, error: (err as Error).message })
  }
}

export default handler
