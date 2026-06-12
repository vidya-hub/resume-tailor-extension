import type { PlasmoMessaging } from "@plasmohq/messaging"

import { getLastContentTab, isCapturablePage } from "~background"

export interface CaptureSnapshotRequest {
  /** When set, prefer this tab over the last-focused content tab tracker. */
  tabId?: number
  /** Optional CSS selector. When set, returns innerText of that node only. */
  selector?: string
}

export interface CaptureSnapshotResponse {
  ok: boolean
  /** When ok=true with a snapshot (no selector) */
  snapshot?: {
    url: string
    title: string
    hostname: string
    visibleText: string
    visibleTextOriginalLength: number
    jsonLd?: {
      companyName?: string
      jobTitle?: string
      description?: string
      location?: string
      employmentType?: string
      url?: string
    }
    hints: { company?: string; role?: string }
  }
  /** When a selector was supplied */
  selectorText?: string
  /** Human-readable reason the capture failed */
  error?: string
  /** When the error is "no capturable tab" we surface what we know about
   *  the current tab so the UI can render a useful banner. */
  unsupportedUrl?: string
  unsupportedTitle?: string
}

const handler: PlasmoMessaging.MessageHandler<
  CaptureSnapshotRequest,
  CaptureSnapshotResponse
> = async (req, res) => {
  try {
    // Resolve target tab
    let tab: chrome.tabs.Tab | undefined
    if (req.body?.tabId) {
      try {
        tab = await chrome.tabs.get(req.body.tabId)
      } catch {
        /* fall through to ref */
      }
    }
    if (!tab) {
      const ref = await getLastContentTab()
      if (ref?.tabId) {
        try {
          tab = await chrome.tabs.get(ref.tabId)
        } catch {
          /* tab was closed */
        }
      }
    }
    // Final fallback: the active tab in any normal window (filters out the
    // panel-popup window since side panels don't appear in tabs.query).
    if (!tab) {
      const candidates = await chrome.tabs.query({
        active: true,
        windowType: "normal"
      })
      tab = candidates.find((t) => isCapturablePage(t.url)) ?? candidates[0]
    }

    if (!tab?.id) {
      res.send({
        ok: false,
        error:
          "No active page tab. Open a job posting in a regular window and try again."
      })
      return
    }

    if (!isCapturablePage(tab.url)) {
      res.send({
        ok: false,
        unsupportedUrl: tab.url,
        unsupportedTitle: tab.title,
        error: tab.url
          ? `Can't capture this page (${labelForRestrictedUrl(tab.url)}). Open a regular http(s) page first.`
          : "This tab has no URL yet."
      })
      return
    }

    // Make sure the content script is loaded. The static <all_urls> match
    // only injects on subsequent navigations — tabs that were already open
    // when the extension was installed/updated need a programmatic kick.
    const injected = await ensureContentScriptLoaded(tab.id)
    if (!injected.ok) {
      res.send({
        ok: false,
        error: `Could not inject content script: ${injected.error}`
      })
      return
    }

    if (req.body?.selector) {
      const r = await sendOnce(tab.id, {
        action: "captureSelector",
        selector: req.body.selector
      })
      if (r?.ok) {
        res.send({ ok: true, selectorText: r.text })
      } else {
        res.send({
          ok: false,
          error: r?.error ?? "selector capture returned no result"
        })
      }
      return
    }

    const snapshot = await sendOnce(tab.id, { action: "captureSnapshot" })
    if (!snapshot) {
      res.send({
        ok: false,
        error:
          "Content script did not respond. Reload the page and try again."
      })
      return
    }
    res.send({ ok: true, snapshot })
  } catch (err) {
    res.send({ ok: false, error: (err as Error).message })
  }
}

async function sendOnce(
  tabId: number,
  message: Record<string, unknown>
): Promise<any> {
  // Wrap in a promise so we can surface lastError as a real Error and not
  // leak unhandled chrome.runtime errors into the console.
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, message, (response) => {
        const err = chrome.runtime.lastError
        if (err) {
          resolve({ ok: false, error: err.message })
          return
        }
        resolve(response)
      })
    } catch (err) {
      resolve({ ok: false, error: (err as Error).message })
    }
  })
}

async function ensureContentScriptLoaded(
  tabId: number
): Promise<{ ok: true } | { ok: false; error: string }> {
  // First, ping — if the script answers, we're good.
  const ping = await sendOnce(tabId, { action: "__ping" })
  if (ping?.ok || ping?.pong) return { ok: true }

  // Otherwise, inject programmatically. The hashed filename Plasmo emits
  // (e.g. "jobScrapper.98c9aa1c.js") changes every build, so we resolve it
  // from the manifest at runtime.
  const files = resolveContentScriptFiles()
  if (!files.length) {
    return {
      ok: false,
      error: "content script not declared in manifest"
    }
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: false },
      files
    })
    return { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

function resolveContentScriptFiles(): string[] {
  const manifest = chrome.runtime.getManifest() as chrome.runtime.ManifestV3
  const scripts = manifest.content_scripts ?? []
  const files = new Set<string>()
  for (const entry of scripts) {
    for (const f of entry.js ?? []) files.add(f)
  }
  return [...files]
}

function labelForRestrictedUrl(url: string): string {
  if (url.startsWith("chrome://")) return "chrome:// internal page"
  if (url.startsWith("chrome-extension://")) return "extension page"
  if (url.startsWith("edge://")) return "edge:// internal page"
  if (url.startsWith("about:")) return "about: page"
  if (url.startsWith("file://")) return "local file"
  if (url.startsWith("devtools://")) return "devtools window"
  if (url.startsWith("view-source:")) return "view-source page"
  return "unsupported URL scheme"
}

export default handler
