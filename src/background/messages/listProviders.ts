import type { PlasmoMessaging } from "@plasmohq/messaging"

import { OpencodeClient } from "~api/opencodeClient"
import type { OpencodeConfig } from "~types/opencode"

export interface ListProvidersRequest {
  config: OpencodeConfig
}

export interface ListProvidersResponse {
  ok: boolean
  providers?: Array<{ providerId: string; modelId: string; label: string }>
  error?: string
}

const handler: PlasmoMessaging.MessageHandler<
  ListProvidersRequest,
  ListProvidersResponse
> = async (req, res) => {
  try {
    const config = req.body?.config
    if (!config?.baseUrl) {
      res.send({ ok: false, error: "baseUrl is required" })
      return
    }
    const providers = await new OpencodeClient(config).listProviders()
    res.send({ ok: true, providers })
  } catch (err) {
    res.send({ ok: false, error: (err as Error).message })
  }
}

export default handler
