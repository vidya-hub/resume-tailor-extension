import {
  createContextMenu,
  handleContextMenuClick
} from "~background/context-menu"

// MV3 service worker: register at top-level so listeners survive restarts.
chrome.contextMenus.onClicked.addListener(handleContextMenuClick)

chrome.runtime.onInstalled.addListener(async () => {
  await createContextMenu()
  if (chrome.sidePanel?.setPanelBehavior) {
    try {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
    } catch {
      /* older Chrome: no-op */
    }
  }
})

chrome.runtime.onStartup.addListener(async () => {
  await createContextMenu()
})

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status !== "complete") return
  chrome.sidePanel?.setOptions?.({
    tabId,
    path: "sidepanel.html",
    enabled: true
  })
  if (tab?.url && isCapturablePage(tab.url)) {
    void rememberContentTab(tabId, tab.url)
  }
})

// ─── Last-focused content tab tracking ──────────────────────────────────
// The side panel is its own window from Chrome's POV; `tabs.query({active,
// lastFocusedWindow})` returns the panel's window when the panel has focus.
// We instead remember which page-bearing tab the user last activated and
// expose it via `getLastContentTab()` (used by captureSnapshot).

const LAST_CONTENT_TAB_KEY = "_lastContentTabRef"

interface LastContentTabRef {
  tabId: number
  windowId: number
  url: string
  title?: string
  updatedAt: number
}

/**
 * Pages where Chrome refuses to inject content scripts (the static
 * `<all_urls>` match doesn't help on these either). The side panel uses
 * this to short-circuit with a friendly error instead of triggering the
 * mysterious "Could not establish connection. Receiving end does not
 * exist." runtime error.
 */
export function isCapturablePage(url: string | undefined | null): boolean {
  if (!url) return false
  if (/^https?:\/\//i.test(url)) return true
  return false
}

async function rememberContentTab(tabId: number, url: string): Promise<void> {
  try {
    const tab = await chrome.tabs.get(tabId)
    const ref: LastContentTabRef = {
      tabId,
      windowId: tab.windowId,
      url,
      title: tab.title,
      updatedAt: Date.now()
    }
    await chrome.storage.session.set({ [LAST_CONTENT_TAB_KEY]: ref })
  } catch {
    /* tab was closed between events — ignore */
  }
}

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId)
    if (tab.url && isCapturablePage(tab.url)) {
      void rememberContentTab(tabId, tab.url)
    }
  } catch {
    /* tab gone — ignore */
  }
})

chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return
  try {
    const [tab] = await chrome.tabs.query({ active: true, windowId })
    if (!tab?.id || !tab.url) return
    if (isCapturablePage(tab.url)) {
      void rememberContentTab(tab.id, tab.url)
    }
  } catch {
    /* ignore */
  }
})

// Used by background message handlers
export async function getLastContentTab(): Promise<LastContentTabRef | null> {
  const { [LAST_CONTENT_TAB_KEY]: ref } = await chrome.storage.session.get(
    LAST_CONTENT_TAB_KEY
  )
  if (!ref) return null
  // Confirm the tab still exists
  try {
    const tab = await chrome.tabs.get((ref as LastContentTabRef).tabId)
    if (!tab || !tab.url) return null
    return {
      ...(ref as LastContentTabRef),
      url: tab.url,
      title: tab.title
    }
  } catch {
    await chrome.storage.session.remove(LAST_CONTENT_TAB_KEY)
    return null
  }
}
