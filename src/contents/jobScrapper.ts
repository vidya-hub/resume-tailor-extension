import type { PlasmoCSConfig } from "plasmo"

export const config: PlasmoCSConfig = {
  matches: ["<all_urls>"],
  all_frames: false,
  run_at: "document_idle"
}

// ─── Public message API ─────────────────────────────────────────────────
// The side panel pulls page context via runtime messages. Two operations:
//   - "captureSnapshot"  → grab visible text, JSON-LD JobPosting, page meta
//   - "captureSelector"  → grab .innerText of a user-supplied CSS selector

interface SnapshotResponse {
  url: string
  title: string
  hostname: string
  /** Visible-text rendering of the page (innerText), trimmed and capped */
  visibleText: string
  /** Length before truncation, for the UI to surface */
  visibleTextOriginalLength: number
  /** Structured JobPosting if found in <script type="application/ld+json"> */
  jsonLd?: {
    companyName?: string
    jobTitle?: string
    description?: string
    location?: string
    employmentType?: string
    url?: string
  }
  /** Cheap CSS-selector best guesses (used as hints, not source of truth) */
  hints: {
    company?: string
    role?: string
  }
}

const VISIBLE_TEXT_CAP = 12_000

chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  if (request?.action === "__ping") {
    sendResponse({ ok: true, pong: true })
    return false
  }
  if (request?.action === "captureSnapshot") {
    sendResponse(buildSnapshot())
    return false
  }
  if (request?.action === "captureSelector") {
    sendResponse(captureBySelector(String(request.selector ?? "")))
    return false
  }
  return false
})

// ─── Snapshot ───────────────────────────────────────────────────────────

function buildSnapshot(): SnapshotResponse {
  const visible = collectVisibleText()
  const jsonLd = extractFromJsonLd()
  const hints = scrapeHints()

  return {
    url: location.href,
    title: document.title,
    hostname: location.hostname,
    visibleText: visible.text,
    visibleTextOriginalLength: visible.originalLength,
    jsonLd,
    hints
  }
}

interface VisibleText {
  text: string
  originalLength: number
}

/**
 * `innerText` (NOT `textContent`) honours CSS visibility — script tags,
 * display:none nav, ARIA-hidden chrome are dropped automatically by the
 * browser, which is exactly what we want for JD extraction.
 *
 * Prefer <main> or [role=main] when present, falling back to <body>.
 */
function collectVisibleText(): VisibleText {
  const root =
    (document.querySelector("main, [role=main], article") as HTMLElement) ??
    document.body
  const raw = (root.innerText ?? "").replace(/\u00a0/g, " ")
  const collapsed = raw.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim()
  return {
    text: collapsed.slice(0, VISIBLE_TEXT_CAP),
    originalLength: collapsed.length
  }
}

// ─── JSON-LD JobPosting (highest-confidence source when present) ─────

interface JsonLdJob {
  companyName?: string
  jobTitle?: string
  description?: string
  location?: string
  employmentType?: string
  url?: string
}

function extractFromJsonLd(): JsonLdJob | undefined {
  const scripts = document.querySelectorAll(
    'script[type="application/ld+json"]'
  )
  for (const script of scripts) {
    try {
      const data = JSON.parse(script.textContent || "")
      const jp = findJobPosting(data)
      if (jp) {
        return {
          companyName: stringify(jp.hiringOrganization?.name),
          jobTitle: stringify(jp.title || jp.name),
          description: stripHtml(stringify(jp.description) ?? ""),
          location: stringify(
            jp.jobLocation?.address?.addressLocality ??
              jp.jobLocation?.name ??
              jp.applicantLocationRequirements?.name
          ),
          employmentType: stringify(jp.employmentType),
          url: stringify(jp.url)
        }
      }
    } catch {
      // skip invalid JSON
    }
  }
  return undefined
}

function findJobPosting(value: unknown): Record<string, any> | null {
  if (!value || typeof value !== "object") return null
  if (Array.isArray(value)) {
    for (const item of value) {
      const jp = findJobPosting(item)
      if (jp) return jp
    }
    return null
  }
  const obj = value as Record<string, any>
  const rawTypes = Array.isArray(obj["@type"]) ? obj["@type"] : [obj["@type"]]
  const types = rawTypes.map((t) => String(t).split("/").pop())
  if (types.includes("JobPosting")) return obj
  for (const nested of Object.values(obj)) {
    const jp = findJobPosting(nested)
    if (jp) return jp
  }
  return null
}

// ─── CSS-selector hints (cheap, opportunistic) ───────────────────────

const COMPANY_HINT_SELECTORS = [
  ".job-details-jobs-unified-top-card__company-name a",
  ".jobs-unified-top-card__company-name a",
  "[data-testid='inlineHeader-companyName'] a",
  "[itemprop='hiringOrganization']",
  "[class*='company-name']"
]
const ROLE_HINT_SELECTORS = [
  ".job-details-jobs-unified-top-card__job-title h1",
  ".jobs-unified-top-card__job-title h1",
  "[data-testid='jobsearch-JobInfoHeader-title']",
  "[data-automation-id='jobPostingHeader']",
  "h1[itemprop='title']",
  "h1"
]

function scrapeHints(): { company?: string; role?: string } {
  return {
    company: firstText(COMPANY_HINT_SELECTORS),
    role: firstText(ROLE_HINT_SELECTORS)
  }
}

function firstText(selectors: string[]): string | undefined {
  for (const sel of selectors) {
    const el = document.querySelector(sel)
    const t = (el as HTMLElement | null)?.innerText?.trim()
    if (t) return t.replace(/\s+/g, " ")
  }
  return undefined
}

// ─── User-supplied selector ──────────────────────────────────────────

function captureBySelector(selector: string):
  | { ok: true; text: string; selector: string }
  | { ok: false; error: string } {
  try {
    const el = document.querySelector(selector) as HTMLElement | null
    if (!el) return { ok: false, error: `no element matches ${selector}` }
    const text = (el.innerText ?? "")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
    return { ok: true, text: text.slice(0, VISIBLE_TEXT_CAP), selector }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

// ─── Utils ───────────────────────────────────────────────────────────

function stringify(value: unknown): string | undefined {
  if (value == null) return undefined
  const s = String(value).trim()
  return s ? s : undefined
}

function stripHtml(html: string): string {
  if (!html.includes("<")) return html
  const div = document.createElement("div")
  div.innerHTML = html
  return (div.textContent ?? "").trim()
}
