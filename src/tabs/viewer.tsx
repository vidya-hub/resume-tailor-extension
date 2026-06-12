import { sendToBackground } from "@plasmohq/messaging"
import {
  AlertCircle,
  CheckCircle2,
  Clipboard,
  Download,
  ExternalLink,
  Folder,
  Loader2,
  RefreshCw,
  X
} from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import "../style.css"

/**
 * Standalone viewer for files the agent generated. Reachable two ways:
 *   - Direct: tabs/viewer.html?path=/abs/path/to.pdf
 *   - Pop-up window via chrome.windows.create({ url: ..., type: "popup" })
 *
 * Two render modes:
 *   - PDF (default, or when mode=pdf): renders via blob URL in an iframe
 *   - Markdown (mode=markdown): renders a sanitized HTML preview with
 *     copy-to-clipboard and an "open the raw text" toggle.
 *
 * Bytes are fetched through the `fetchFile` background message, which
 * proxies to opencode's `/shell base64 < FILE` (binary-safe).
 */

type Mode = "pdf" | "markdown"

interface ViewerState {
  status: "idle" | "loading" | "ready" | "error"
  contentType?: string
  /** PDF only — blob URL for the iframe */
  blobUrl?: string
  /** Markdown only — decoded source text */
  text?: string
  size?: number
  error?: string
}

function Viewer(): JSX.Element {
  const params = useMemo(() => new URLSearchParams(window.location.search), [])
  const initialPath = params.get("path") ?? ""
  const titleParam = params.get("title") ?? ""
  const initialMode: Mode =
    params.get("mode") === "markdown"
      ? "markdown"
      : initialPath.toLowerCase().endsWith(".md")
        ? "markdown"
        : "pdf"

  const [path, setPath] = useState(initialPath)
  const [mode, setMode] = useState<Mode>(initialMode)
  const [state, setState] = useState<ViewerState>({ status: "idle" })
  const [rawOpen, setRawOpen] = useState(false)
  const blobUrlRef = useRef<string | null>(null)

  useEffect(() => {
    document.title = titleParam
      ? `${titleParam} - Resume Tailor`
      : path
        ? `${shortName(path)} - Resume Tailor`
        : `Resume Tailor - ${mode === "markdown" ? "Markdown" : "PDF"} viewer`
  }, [path, titleParam, mode])

  const load = useCallback(
    async (target: string, targetMode: Mode) => {
      if (!target) return
      setState({ status: "loading" })
      setRawOpen(false)
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current)
        blobUrlRef.current = null
      }
      try {
        const r = await sendToBackground({
          name: "fetchFile",
          body: { path: target }
        })
        if (!r.ok || !r.bytesBase64) {
          setState({ status: "error", error: r.error ?? "fetch failed" })
          return
        }
        const bytes = base64ToBytes(r.bytesBase64)

        if (targetMode === "markdown") {
          const text = new TextDecoder("utf-8").decode(bytes)
          setState({
            status: "ready",
            contentType: r.contentType ?? "text/markdown",
            text,
            size: r.size
          })
        } else {
          const blob = new Blob([bytes], {
            type: r.contentType ?? "application/pdf"
          })
          const url = URL.createObjectURL(blob)
          blobUrlRef.current = url
          setState({
            status: "ready",
            contentType: r.contentType,
            blobUrl: url,
            size: r.size
          })
        }
      } catch (err) {
        setState({ status: "error", error: (err as Error).message })
      }
    },
    []
  )

  useEffect(() => {
    if (initialPath) void load(initialPath, initialMode)
    return () => {
      if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current)
    }
  }, [initialPath, initialMode, load])

  function reload() {
    void load(path, mode)
  }

  function downloadCopy() {
    if (mode === "pdf" && state.blobUrl) {
      const a = document.createElement("a")
      a.href = state.blobUrl
      a.download = shortName(path) || "document.pdf"
      a.click()
      return
    }
    if (mode === "markdown" && state.text != null) {
      const blob = new Blob([state.text], { type: "text/markdown" })
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      a.download = shortName(path) || "document.md"
      a.click()
      URL.revokeObjectURL(url)
    }
  }

  function openFolder() {
    if (!path) return
    const dir = path.replace(/\/[^/]+$/, "")
    chrome.tabs.create({ url: `file://${encodeURI(dir)}` })
  }

  async function copyAll() {
    if (state.text == null) return
    try {
      await navigator.clipboard.writeText(state.text)
    } catch {
      /* clipboard may be unavailable in some contexts */
    }
  }

  const renderedHtml = useMemo(() => {
    if (mode !== "markdown" || state.text == null) return ""
    return mdToHtml(state.text)
  }, [mode, state.text])

  const isPdf = mode === "pdf"

  return (
    <div className="flex flex-col h-screen bg-slate-900 text-slate-100">
      <header className="bg-slate-800 border-b border-slate-700 px-3 py-2 flex items-center gap-2 shrink-0">
        <span className="text-xs font-bold text-indigo-300 shrink-0">
          Resume Tailor {isPdf ? "- PDF" : "- Markdown"}
        </span>
        <input
          className="flex-1 min-w-0 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs font-mono text-slate-200 placeholder:text-slate-500"
          value={path}
          onChange={(e) => {
            setPath(e.target.value)
            // Auto-flip mode by extension when the user edits the path
            const v = e.target.value.toLowerCase()
            if (v.endsWith(".md")) setMode("markdown")
            else if (v.endsWith(".pdf")) setMode("pdf")
          }}
          placeholder={
            isPdf
              ? "/Users/.../<Company>-<Role>/vidya_sagar_resume.pdf"
              : "/Users/.../<Company>-<Role>/cover_letter.md"
          }
          spellCheck={false}
        />
        <ViewerButton
          onClick={reload}
          disabled={!path || state.status === "loading"}
          title="Reload from opencode">
          {state.status === "loading" ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <RefreshCw className="w-3.5 h-3.5" />
          )}
        </ViewerButton>
        {!isPdf && (
          <ViewerButton
            onClick={() => void copyAll()}
            disabled={state.status !== "ready"}
            title="Copy markdown to clipboard">
            <Clipboard className="w-3.5 h-3.5" />
          </ViewerButton>
        )}
        <ViewerButton
          onClick={downloadCopy}
          disabled={state.status !== "ready"}
          title="Download a copy">
          <Download className="w-3.5 h-3.5" />
        </ViewerButton>
        <ViewerButton
          onClick={openFolder}
          disabled={!path}
          title="Open containing folder">
          <Folder className="w-3.5 h-3.5" />
        </ViewerButton>
        <ViewerButton onClick={() => window.close()} title="Close window">
          <X className="w-3.5 h-3.5" />
        </ViewerButton>
      </header>

      <main className="flex-1 relative">
        {state.status === "idle" && (
          <CenterCard
            icon={<AlertCircle className="w-5 h-5 text-amber-400" />}>
            Paste a file path above and press reload.
          </CenterCard>
        )}
        {state.status === "loading" && (
          <CenterCard
            icon={
              <Loader2 className="w-5 h-5 animate-spin text-indigo-400" />
            }>
            Fetching from opencode...
          </CenterCard>
        )}
        {state.status === "error" && (
          <CenterCard icon={<AlertCircle className="w-5 h-5 text-rose-400" />}>
            <p className="font-medium mb-1">Could not load file.</p>
            <code className="text-[11px] block break-all text-rose-200">
              {state.error}
            </code>
            <p className="text-[11px] text-slate-400 mt-2">
              Common fixes: confirm <code>opencode serve</code> is running,
              the password matches, and the file exists at the path above.
            </p>
          </CenterCard>
        )}
        {state.status === "ready" && isPdf && state.blobUrl && (
          <iframe
            title="PDF preview"
            src={state.blobUrl}
            className="absolute inset-0 w-full h-full bg-white"
          />
        )}
        {state.status === "ready" && !isPdf && state.text != null && (
          <div className="absolute inset-0 overflow-y-auto bg-slate-50">
            <div className="max-w-2xl mx-auto py-8 px-6">
              <div
                className="md-preview"
                dangerouslySetInnerHTML={{ __html: renderedHtml }}
              />
              <details
                className="mt-6 text-[11px]"
                open={rawOpen}
                onToggle={(e) =>
                  setRawOpen((e.target as HTMLDetailsElement).open)
                }>
                <summary className="cursor-pointer text-slate-500 font-medium">
                  View raw markdown
                </summary>
                <pre className="mt-2 bg-slate-100 text-slate-800 rounded p-3 overflow-x-auto whitespace-pre-wrap font-mono text-[11px]">
                  {state.text}
                </pre>
              </details>
            </div>
          </div>
        )}
      </main>

      <footer className="bg-slate-800 border-t border-slate-700 px-3 py-1.5 flex items-center justify-between text-[10px] text-slate-400 shrink-0">
        <span>
          {state.status === "ready" ? (
            <span className="inline-flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3 text-emerald-400" />
              {state.contentType ?? (isPdf ? "application/pdf" : "text/markdown")}
              {state.size != null && ` - ${formatBytes(state.size)}`}
              {!isPdf && state.text != null && (
                <span className="ml-1 text-slate-500">
                  | {countWords(state.text)} words
                </span>
              )}
            </span>
          ) : (
            "Resume Tailor viewer"
          )}
        </span>
        <a
          className="text-slate-300 hover:text-white inline-flex items-center gap-1"
          href="https://opencode.ai/docs/server/"
          target="_blank"
          rel="noreferrer">
          opencode docs <ExternalLink className="w-3 h-3" />
        </a>
      </footer>
    </div>
  )
}

// ─── UI primitives ─────────────────────────────────────────────────────

function ViewerButton(props: {
  onClick: () => void
  disabled?: boolean
  title?: string
  children: React.ReactNode
}): JSX.Element {
  return (
    <button
      type="button"
      onClick={props.onClick}
      disabled={props.disabled}
      title={props.title}
      className="shrink-0 inline-flex items-center justify-center rounded border border-slate-600 bg-slate-700 hover:bg-slate-600 active:bg-slate-500 disabled:opacity-40 disabled:cursor-not-allowed text-slate-100 w-7 h-7">
      {props.children}
    </button>
  )
}

function CenterCard(props: {
  icon: React.ReactNode
  children: React.ReactNode
}): JSX.Element {
  return (
    <div className="absolute inset-0 flex items-center justify-center p-6">
      <div className="max-w-sm w-full rounded-md border border-slate-700 bg-slate-800 p-4 text-sm text-slate-200">
        <div className="flex items-center gap-2 mb-2">{props.icon}</div>
        <div className="text-slate-100">{props.children}</div>
      </div>
    </div>
  )
}

// ─── Helpers ───────────────────────────────────────────────────────────

function shortName(path: string): string {
  const i = path.lastIndexOf("/")
  return i >= 0 ? path.slice(i + 1) : path
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function countWords(text: string): number {
  return (text.trim().match(/\S+/g) ?? []).length
}

// ─── Tiny markdown → HTML (cover letters only need a handful of features) ─

function mdToHtml(md: string): string {
  // Escape HTML first
  const esc = (s: string) =>
    s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;")

  const inline = (s: string) =>
    s
      .replace(
        /\[([^\]]+)\]\(([^)]+)\)/g,
        (_, t, u) => `<a href="${esc(u)}" target="_blank" rel="noreferrer">${esc(t)}</a>`
      )
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|\s)\*([^*]+)\*/g, "$1<em>$2</em>")
      .replace(/`([^`]+)`/g, "<code>$1</code>")

  const lines = md.replace(/\r\n?/g, "\n").split("\n")
  const out: string[] = []
  let buf: string[] = []
  let listType: "ul" | "ol" | null = null

  const flushPara = () => {
    if (!buf.length) return
    const joined = buf.join(" ").trim()
    if (joined) out.push(`<p>${inline(esc(joined))}</p>`)
    buf = []
  }
  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`)
      listType = null
    }
  }

  for (const raw of lines) {
    const line = raw.replace(/\s+$/g, "")

    // Blank → paragraph break
    if (!line.trim()) {
      flushPara()
      closeList()
      continue
    }

    // Headings
    const h = line.match(/^(#{1,6})\s+(.+)$/)
    if (h) {
      flushPara()
      closeList()
      const level = h[1].length
      out.push(`<h${level}>${inline(esc(h[2]))}</h${level}>`)
      continue
    }

    // Unordered list
    if (/^[-*]\s+/.test(line)) {
      flushPara()
      if (listType !== "ul") {
        closeList()
        out.push("<ul>")
        listType = "ul"
      }
      out.push(`<li>${inline(esc(line.replace(/^[-*]\s+/, "")))}</li>`)
      continue
    }

    // Ordered list
    if (/^\d+\.\s+/.test(line)) {
      flushPara()
      if (listType !== "ol") {
        closeList()
        out.push("<ol>")
        listType = "ol"
      }
      out.push(`<li>${inline(esc(line.replace(/^\d+\.\s+/, "")))}</li>`)
      continue
    }

    // Default: accumulate into a paragraph
    closeList()
    buf.push(line.trim())
  }
  flushPara()
  closeList()
  return out.join("\n")
}

export default Viewer
