import { STORAGE_KEYS } from "~storage/keys"

export async function createContextMenu(): Promise<void> {
  await chrome.contextMenus.removeAll()
  chrome.contextMenus.create({
    id: "tailorResume",
    title: "Tailor resume for this job",
    contexts: ["selection", "page"]
  })
}

export async function handleContextMenuClick(
  info: chrome.contextMenus.OnClickData,
  tab?: chrome.tabs.Tab
): Promise<void> {
  if (info.menuItemId !== "tailorResume" || !tab?.id) return

  // Stash whatever the user had selected so the side panel can prefer that
  // over the auto-extracted text.
  const selectedText = info.selectionText?.trim() ?? ""
  await chrome.storage.session.set({
    [STORAGE_KEYS.PENDING_JOB_DATA]: {
      tabUrl: tab.url,
      tabId: tab.id,
      userSelection: selectedText || undefined,
      capturedAt: Date.now()
    }
  })

  // Open the side panel for this tab — side panel runs in the panel itself
  // and reads the session storage on mount.
  try {
    await chrome.sidePanel.open({ tabId: tab.id })
  } catch (err) {
    // Some Chrome versions require windowId; fall back.
    if (tab.windowId)
      await chrome.sidePanel.open({ windowId: tab.windowId })
  }
}
