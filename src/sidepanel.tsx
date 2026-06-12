import { sendToBackground } from "@plasmohq/messaging"
import {
  AlertCircle,
  CheckCircle2,
  Cog,
  ExternalLink,
  FileText,
  Folder,
  Hammer,
  KeyRound,
  Loader2,
  Pause,
  PlayCircle,
  Plus,
  RefreshCw,
  Send,
  Server,
  Settings2,
  Sparkles,
  SquareDashedMousePointer,
  Trash2,
  X
} from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import "./style.css"

import {
  OpencodeEventStream,
  type OpencodeEvent
} from "~api/opencodeEventStream"
import {
  emptyTranscript,
  reduceEvent,
  type TranscriptEntry,
  type TranscriptState
} from "~api/transcriptReducer"
import { STORAGE_KEYS } from "~storage/keys"
import {
  DEFAULT_MODEL_TAILOR,
  DEFAULT_OPENCODE_AGENT,
  DEFAULT_OPENCODE_CONFIG,
  DEFAULT_OUTPUT_ROOT,
  DEFAULT_ROLE_FLAVOUR,
  type OpencodeConfig,
  type OpencodeSessionRef,
  type RoleFlavour
} from "~types/opencode"
import {
  DEFAULT_USER_PROFILE,
  type UserProfile
} from "~types/userProfile"

// ─── Page snapshot type (mirrors content script return) ──────────────────

interface PageSnapshot {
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

interface JobDraft {
  company: string
  role: string
  description: string
  url?: string
}

type ProviderEntry = { providerId: string; modelId: string; label: string }

// ─── Top-level component ────────────────────────────────────────────────

function SidePanel(): JSX.Element {
  const [tab, setTab] = useState<"run" | "config">("run")

  // ── Shared state pulled from chrome.storage ────────────────────────
  const [config, setConfig] = useState<OpencodeConfig>(DEFAULT_OPENCODE_CONFIG)
  const [sessionId, setSessionId] = useState<string>("")
  const [model, setModel] = useState<string>(DEFAULT_MODEL_TAILOR)
  const [profile, setProfile] = useState<UserProfile>(DEFAULT_USER_PROFILE)

  useEffect(() => {
    void refreshStorage()
    const listener = (
      _changes: { [key: string]: chrome.storage.StorageChange },
      area: chrome.storage.AreaName
    ) => {
      if (area === "local" || area === "session") void refreshStorage()
    }
    chrome.storage.onChanged.addListener(listener)
    return () => chrome.storage.onChanged.removeListener(listener)
  }, [])

  async function refreshStorage() {
    const data = await chrome.storage.local.get([
      STORAGE_KEYS.OPENCODE_CONFIG,
      STORAGE_KEYS.OPENCODE_SESSION_ID,
      STORAGE_KEYS.MODEL_TAILOR,
      STORAGE_KEYS.USER_PROFILE
    ])
    setConfig(data[STORAGE_KEYS.OPENCODE_CONFIG] ?? DEFAULT_OPENCODE_CONFIG)
    setSessionId(data[STORAGE_KEYS.OPENCODE_SESSION_ID] ?? "")
    setModel(data[STORAGE_KEYS.MODEL_TAILOR] ?? DEFAULT_MODEL_TAILOR)
    setProfile(data[STORAGE_KEYS.USER_PROFILE] ?? DEFAULT_USER_PROFILE)
  }

  return (
    <div className="flex flex-col h-screen bg-slate-50 text-slate-900 text-sm">
      <Header
        tab={tab}
        onTab={setTab}
        sessionId={sessionId}
        baseUrl={config.baseUrl}
        ready={Boolean(config.baseUrl && sessionId && profile.personalInfo.fullName)}
      />
      <div className="flex-1 overflow-y-auto">
        {tab === "run" && (
          <RunPage
            config={config}
            sessionId={sessionId}
            model={model}
            profile={profile}
          />
        )}
        {tab === "config" && (
          <ConfigPage
            config={config}
            sessionId={sessionId}
            model={model}
            onAnyChange={refreshStorage}
          />
        )}
      </div>
    </div>
  )
}

// ─── Header ─────────────────────────────────────────────────────────────

function Header(props: {
  tab: "run" | "config"
  onTab: (t: "run" | "config") => void
  sessionId: string
  baseUrl: string
  ready: boolean
}): JSX.Element {
  return (
    <header className="bg-white border-b border-slate-200">
      <div className="px-3 py-2 flex items-center gap-2">
        <Sparkles className="w-4 h-4 text-indigo-600" />
        <div className="flex-1">
          <h1 className="text-sm font-bold leading-none">Resume Tailor</h1>
          <p className="text-[10px] text-slate-500 mt-0.5 truncate">
            {props.ready ? (
              <>
                <span className="text-emerald-600">●</span> {props.baseUrl}
                {" · "}
                <code>{props.sessionId.slice(0, 14)}…</code>
              </>
            ) : (
              <>
                <span className="text-amber-500">●</span> Configure to enable
              </>
            )}
          </p>
        </div>
      </div>
      <nav className="px-3 flex gap-1 border-t border-slate-100">
        <TabButton
          active={props.tab === "run"}
          onClick={() => props.onTab("run")}
          icon={<PlayCircle className="w-3 h-3" />}
          label="Run"
        />
        <TabButton
          active={props.tab === "config"}
          onClick={() => props.onTab("config")}
          icon={<Cog className="w-3 h-3" />}
          label="Config"
        />
      </nav>
    </header>
  )
}

function TabButton(props: {
  active: boolean
  onClick: () => void
  icon: React.ReactNode
  label: string
}): JSX.Element {
  return (
    <button
      onClick={props.onClick}
      className={`px-3 py-1.5 text-xs font-medium border-b-2 inline-flex items-center gap-1 ${
        props.active
          ? "border-indigo-600 text-indigo-700"
          : "border-transparent text-slate-500 hover:text-slate-700"
      }`}>
      {props.icon}
      {props.label}
    </button>
  )
}

// ─── Run page (the workhorse) ──────────────────────────────────────────

function RunPage(props: {
  config: OpencodeConfig
  sessionId: string
  model: string
  profile: UserProfile
}): JSX.Element {
  // Job capture / draft state ──
  const [snapshot, setSnapshot] = useState<PageSnapshot | null>(null)
  const [capturing, setCapturing] = useState(false)
  const [snapshotError, setSnapshotError] = useState<string | null>(null)
  const [unsupported, setUnsupported] = useState<{
    url?: string
    title?: string
  } | null>(null)
  const [draft, setDraft] = useState<JobDraft>({
    company: "",
    role: "",
    description: "",
    url: undefined
  })
  const [editing, setEditing] = useState<"description" | null>(null)
  const [extractWithAi, setExtractWithAi] = useState(false)
  const [hintSelector, setHintSelector] = useState("")

  // Run state ──
  const [phase, setPhase] = useState<
    "idle" | "extracting" | "tailoring" | "done" | "error"
  >("idle")
  const [error, setError] = useState<string | null>(null)
  const [transcript, setTranscript] = useState<TranscriptState>(
    emptyTranscript()
  )
  const [includeCoverLetter, setIncludeCoverLetter] = useState(true)
  const [includeMatchScore, setIncludeMatchScore] = useState(true)
  const [roleFlavour, setRoleFlavour] = useState<RoleFlavour>(
    DEFAULT_ROLE_FLAVOUR
  )
  const [hiringManager, setHiringManager] = useState("")
  const [coverLetter, setCoverLetter] = useState<{
    md?: string
    pdf?: string
    docx?: string
    txt?: string
    warnings?: string[]
  } | null>(null)
  const [coverLetterBusy, setCoverLetterBusy] = useState(false)
  const [coverLetterError, setCoverLetterError] = useState<string | null>(null)
  const [extraInstructions, setExtraInstructions] = useState("")
  const [midRunInput, setMidRunInput] = useState("")
  const [midRunPending, setMidRunPending] = useState(false)
  const [outputRoot, setOutputRoot] = useState<string>(DEFAULT_OUTPUT_ROOT)
  const [result, setResult] = useState<{
    texPath?: string
    pdfPath?: string
    outputDir?: string
  } | null>(null)

  useEffect(() => {
    void chrome.storage.local
      .get([STORAGE_KEYS.OUTPUT_ROOT, STORAGE_KEYS.ROLE_FLAVOUR])
      .then((d) => {
        setOutputRoot(d[STORAGE_KEYS.OUTPUT_ROOT] ?? DEFAULT_OUTPUT_ROOT)
        setRoleFlavour(
          (d[STORAGE_KEYS.ROLE_FLAVOUR] as RoleFlavour) ??
            DEFAULT_ROLE_FLAVOUR
        )
      })
  }, [])

  // Persist preset choices the user actually changes
  useEffect(() => {
    void chrome.storage.local.set({
      [STORAGE_KEYS.ROLE_FLAVOUR]: roleFlavour
    })
  }, [roleFlavour])

  // ── SSE stream wiring ───────────────────────────────────────────────
  const streamRef = useRef<OpencodeEventStream | null>(null)
  const sessionRef = useRef(props.sessionId)
  useEffect(() => {
    sessionRef.current = props.sessionId
  }, [props.sessionId])

  useEffect(() => {
    if (!props.config.baseUrl || !props.sessionId) return
    const stream = new OpencodeEventStream(props.config, {
      onEvent: (ev) =>
        setTranscript((prev) =>
          reduceEvent(prev, ev, { sessionId: sessionRef.current })
        ),
      onError: (err) =>
        setTranscript((prev) =>
          reduceEvent(
            prev,
            {
              type: "session.error",
              properties: {
                sessionID: sessionRef.current,
                error: err.message
              }
            } as OpencodeEvent,
            { sessionId: sessionRef.current }
          )
        )
    })
    stream.start()
    streamRef.current = stream
    return () => {
      stream.stop()
      streamRef.current = null
    }
  }, [props.config.baseUrl, props.config.password, props.sessionId])

  // ── Auto-capture on mount + when tab URL changes ────────────────────
  useEffect(() => {
    void captureSnapshot(false)
  }, [])

  const captureSnapshot = useCallback(async (resetDraft: boolean) => {
    setCapturing(true)
    setSnapshotError(null)
    setUnsupported(null)
    try {
      const r = await sendToBackground({
        name: "captureSnapshot",
        body: {}
      })
      if (r.ok && r.snapshot) {
        setSnapshot(r.snapshot)
        // Pre-fill the draft from JSON-LD/hints (cheap, no LLM cost)
        if (resetDraft || !draft.company) {
          setDraft({
            company:
              r.snapshot.jsonLd?.companyName ??
              r.snapshot.hints.company ??
              "",
            role:
              r.snapshot.jsonLd?.jobTitle ??
              r.snapshot.hints.role ??
              "",
            description: r.snapshot.jsonLd?.description ?? "",
            url: r.snapshot.url
          })
        }
      } else {
        setSnapshotError(r.error ?? "snapshot failed")
        if (r.unsupportedUrl)
          setUnsupported({
            url: r.unsupportedUrl,
            title: r.unsupportedTitle
          })
      }
    } catch (err) {
      setSnapshotError((err as Error).message)
    } finally {
      setCapturing(false)
    }
  }, [draft.company])

  // ── User-supplied selector capture ─────────────────────────────────
  async function captureSelector() {
    if (!hintSelector.trim()) return
    setCapturing(true)
    try {
      const r = await sendToBackground({
        name: "captureSnapshot",
        body: { selector: hintSelector.trim() }
      })
      if (r.ok && r.selectorText) {
        setDraft((d) => ({ ...d, description: r.selectorText! }))
      } else {
        setSnapshotError(r.error ?? "selector capture failed")
      }
    } finally {
      setCapturing(false)
    }
  }

  // ── Agent-driven JD extraction (fire-and-forget; stream renders it) ─
  async function extractWithAgent() {
    if (!snapshot) return
    setPhase("extracting")
    setError(null)
    const userHint =
      hintSelector.trim().length > 0
        ? `\n\nUser hint: focus on text that matches CSS selector \`${hintSelector.trim()}\` if you can see it.`
        : ""
    const text = [
      "[TASK: extract_job]",
      "",
      "Use the page snapshot below to identify the company name, role title,",
      "and job description. Reply with ONLY a JSON object:",
      `{"companyName":"…","jobTitle":"…","jobDescription":"…"}`,
      "Do not write any files. Do not run any shell commands." + userHint,
      "",
      "[PAGE_URL]",
      snapshot.url,
      "",
      "[PAGE_TITLE]",
      snapshot.title,
      "",
      "[HINTS]",
      `company-css-hint: ${snapshot.hints.company ?? "(none)"}`,
      `role-css-hint: ${snapshot.hints.role ?? "(none)"}`,
      "",
      "[VISIBLE_TEXT]",
      snapshot.visibleText
    ].join("\n")

    const r = await sendToBackground({
      name: "sendPrompt",
      body: { text, fireAndForget: false }
    })
    if (!r.ok) {
      setPhase("error")
      setError(r.error ?? "extract failed")
      return
    }
    // Parse the JSON object out of the reply
    const reply = r.reply ?? ""
    const matches = reply.match(/\{[\s\S]*?\}/g)
    if (!matches) {
      setPhase("error")
      setError("agent reply contained no JSON")
      return
    }
    for (let i = matches.length - 1; i >= 0; i--) {
      try {
        const obj = JSON.parse(matches[i]) as {
          companyName?: string
          jobTitle?: string
          jobDescription?: string
        }
        if (obj.companyName || obj.jobTitle || obj.jobDescription) {
          setDraft({
            company: obj.companyName ?? draft.company,
            role: obj.jobTitle ?? draft.role,
            description: obj.jobDescription ?? draft.description,
            url: snapshot.url
          })
          setPhase("idle")
          return
        }
      } catch {
        // try the next match
      }
    }
    setPhase("error")
    setError("no parseable extraction JSON")
  }

  // ── Tailor run (fire-and-forget; SSE drives the UI) ────────────────
  async function startTailor() {
    if (!draft.company || !draft.role || draft.description.length < 50) {
      setError("Fill in company, role, and a job description (50+ chars).")
      return
    }
    setPhase("tailoring")
    setError(null)
    setResult(null)
    // Reset transcript for the run (keep status/error appended later)
    setTranscript(emptyTranscript())

    const outputDir = `${outputRoot.replace(/\/+$/, "")}/${slug(draft.company)}-${slug(draft.role)}`
    const knowledgeDir = `${outputRoot.replace(/\/+$/, "")}/_knowledge`
    const templatePath = `${outputRoot.replace(/\/+$/, "")}/_template/preamble.tex`

    const extras: string[] = []
    if (includeCoverLetter) {
      const greeting = hiringManager.trim()
        ? `Hi ${hiringManager.trim().split(/\s+/)[0]},`
        : `Hi ${draft.company.trim()} team,`
      extras.push(
        [
          "Then immediately do [TASK: cover_letter] for the same job. Follow",
          "the plain-style rubric in your system prompt strictly: three",
          "paragraphs, 180-260 words, plain English, metrics quoted verbatim",
          "from the resume, no narrative openers, no metaphors. Export the",
          "PDF + DOCX + TXT siblings as documented. Use the greeting",
          `"${greeting}" verbatim as the first line.`
        ].join(" ")
      )
    }
    if (includeMatchScore)
      extras.push(
        "Then immediately do [TASK: match_score] for the same job — write to <OUTPUT_DIR>/match_score.json and ALSO include the JSON inline in your reply."
      )
    if (extraInstructions.trim())
      extras.push(
        `ADDITIONAL STYLE INSTRUCTIONS: ${extraInstructions.trim()}`
      )

    const text = [
      "[TASK: resume]",
      "",
      `[ROLE_FLAVOUR] ${roleFlavour}`,
      "",
      "[ABOUT_ME_PATH]",
      `${knowledgeDir}/about-me.md`,
      "",
      "[FRONTEND_PROFILE_PATH]",
      `${knowledgeDir}/frontend-profile.md`,
      "",
      "[LATEST_UPDATES_PATH]",
      `${knowledgeDir}/latest-updates.md`,
      "",
      "[RESUME_TEMPLATE_PATH]",
      templatePath,
      "",
      "[STRUCTURED_PROFILE]",
      "```json",
      JSON.stringify(props.profile, null, 2),
      "```",
      "",
      "[COMPANY]",
      draft.company,
      "",
      "[ROLE]",
      draft.role,
      "",
      "[JOB_DESCRIPTION]",
      draft.description,
      "",
      "[OUTPUT_DIR]",
      outputDir,
      "",
      ...extras,
      "",
      "Read the knowledge files. Author the .tex following all rules in your",
      "system prompt. Write it via the heredoc bash pattern. Compile with",
      "xelatex. End with the final JSON status object."
    ].join("\n")

    const r = await sendToBackground({
      name: "sendPrompt",
      body: { text, fireAndForget: true }
    })
    if (!r.ok) {
      setPhase("error")
      setError(r.error ?? "send failed")
      return
    }
    // We don't await the reply — the SSE stream drives the UI from here on.
    // The transcript reducer will flip session.busy → idle; we watch for
    // the final status JSON in the assistant text parts.
  }

  // Watch the transcript for the final status JSON when a run completes
  useEffect(() => {
    if (phase !== "tailoring") return
    if (transcript.busy) return
    // Session just went idle — look for the final {"status":"ok",...} envelope
    // in the most recent assistant text part.
    const last = [...transcript.entries].reverse().find(
      (e) => e.kind === "text" && e.role === "assistant"
    ) as Extract<TranscriptEntry, { kind: "text" }> | undefined
    if (!last) return
    const matches = last.text.match(/\{[\s\S]*?\}/g)
    if (!matches) return
    for (let i = matches.length - 1; i >= 0; i--) {
      try {
        const env = JSON.parse(matches[i]) as {
          status?: string
          tex?: string
          pdf?: string
          reason?: string
        }
        if (env.status === "ok" && env.tex && env.pdf) {
          setResult({
            texPath: env.tex,
            pdfPath: env.pdf,
            outputDir: env.tex.replace(/\/[^/]+$/, "")
          })
          setPhase("done")
          return
        }
        if (env.status === "error") {
          setError(env.reason ?? "agent reported error")
          setPhase("error")
          return
        }
      } catch {
        /* try next match */
      }
    }
  }, [transcript.busy, transcript.entries, phase])

  // ── Abort + mid-run instruction ─────────────────────────────────────
  async function abort() {
    await sendToBackground({ name: "abortSession", body: {} })
  }

  async function sendMidRun() {
    if (!midRunInput.trim()) return
    setMidRunPending(true)
    try {
      const r = await sendToBackground({
        name: "sendPrompt",
        body: { text: midRunInput.trim(), fireAndForget: true }
      })
      if (r.ok) setMidRunInput("")
      else setError(r.error ?? "send failed")
    } finally {
      setMidRunPending(false)
    }
  }

  // ── Standalone cover letter regenerate ─────────────────────────────
  async function regenerateCoverLetter() {
    if (!draft.company || !draft.role || draft.description.length < 50) {
      setCoverLetterError("Fill in company, role, and a job description.")
      return
    }
    setCoverLetterBusy(true)
    setCoverLetterError(null)
    try {
      const r = await sendToBackground({
        name: "generateCoverLetter",
        body: {
          companyName: draft.company,
          jobTitle: draft.role,
          jobDescription: draft.description,
          jobUrl: draft.url,
          userProfile: props.profile,
          hiringManager: hiringManager.trim() || undefined,
          extraInstructions: extraInstructions.trim() || undefined,
          fireAndForget: true,
          model: props.model
        }
      })
      if (r.ok) {
        setCoverLetter({
          md: r.path,
          pdf: r.pdfPath,
          docx: r.docxPath,
          txt: r.txtPath,
          warnings: r.warnings
        })
      } else {
        setCoverLetterError(r.error ?? "failed")
      }
    } finally {
      setCoverLetterBusy(false)
    }
  }

  // ── Render ──────────────────────────────────────────────────────────

  const blocker = useMemo(() => {
    if (!props.config.baseUrl) return "OpenCode server not configured."
    if (!props.sessionId) return "No persistent session selected."
    if (!props.profile.personalInfo.fullName)
      return "Profile is empty — fill it in from the global options page."
    return null
  }, [props.config, props.sessionId, props.profile])

  return (
    <div className="px-3 py-3 space-y-3">
      {blocker && (
        <Banner kind="warn" icon={<AlertCircle className="w-3 h-3" />}>
          {blocker}
        </Banner>
      )}

      {/* ── Captured job ─────────────────────────────────────────── */}
      <Card title="Job" actions={
        <button
          onClick={() => void captureSnapshot(true)}
          disabled={capturing}
          className="btn-mini">
          {capturing ? (
            <Loader2 className="w-3 h-3 animate-spin" />
          ) : (
            <RefreshCw className="w-3 h-3" />
          )}
          recapture
        </button>
      }>
        {snapshotError && !unsupported && (
          <Banner kind="error" icon={<AlertCircle className="w-3 h-3" />}>
            {snapshotError}
          </Banner>
        )}
        {unsupported && (
          <Banner kind="warn" icon={<AlertCircle className="w-3 h-3" />}>
            <div className="space-y-1">
              <p>{snapshotError}</p>
              {unsupported.title && (
                <p className="text-[10px] text-amber-700 truncate">
                  Current: <strong>{unsupported.title}</strong>
                </p>
              )}
              {unsupported.url && (
                <code className="block text-[10px] text-amber-700 break-all">
                  {unsupported.url}
                </code>
              )}
              <p className="text-[10px] text-amber-800 mt-1">
                Tip: open a job posting (LinkedIn, Greenhouse, Lever…) in a
                regular tab, then click <em>recapture</em>.
              </p>
            </div>
          </Banner>
        )}
        {snapshot && (
          <p className="text-[10px] text-slate-500 truncate mb-2">
            {snapshot.hostname} · {snapshot.title}
            {snapshot.visibleTextOriginalLength > snapshot.visibleText.length && (
              <>
                {" · "}
                {snapshot.visibleText.length.toLocaleString()} / {snapshot.visibleTextOriginalLength.toLocaleString()} chars captured
              </>
            )}
          </p>
        )}

        <Field label="Company">
          <input
            className="input-mini"
            value={draft.company}
            onChange={(e) =>
              setDraft((d) => ({ ...d, company: e.target.value }))
            }
            placeholder="Anthropic"
          />
        </Field>
        <Field label="Role">
          <input
            className="input-mini"
            value={draft.role}
            onChange={(e) =>
              setDraft((d) => ({ ...d, role: e.target.value }))
            }
            placeholder="Senior AI Engineer"
          />
        </Field>

        <div className="flex items-center justify-between mt-2 mb-1">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            Job description
          </span>
          <button
            className="text-[11px] text-indigo-600 hover:underline"
            onClick={() =>
              setEditing(editing === "description" ? null : "description")
            }>
            {editing === "description" ? "preview" : "edit"}
          </button>
        </div>
        {editing === "description" ? (
          <textarea
            className="input-mini font-mono text-[11px] h-32"
            value={draft.description}
            onChange={(e) =>
              setDraft((d) => ({ ...d, description: e.target.value }))
            }
          />
        ) : (
          <pre className="text-[11px] bg-slate-100 rounded p-1.5 max-h-24 overflow-y-auto whitespace-pre-wrap leading-tight">
            {draft.description.slice(0, 600) || "(empty)"}
            {draft.description.length > 600 && "…"}
          </pre>
        )}
        <p className="text-[10px] text-slate-500 mt-1">
          {draft.description.length} chars
        </p>
      </Card>

      {/* ── Smart capture controls ──────────────────────────────── */}
      <Card title="Smart capture" icon={<SquareDashedMousePointer className="w-3 h-3" />}>
        <button
          onClick={() => void extractWithAgent()}
          disabled={!snapshot || phase === "extracting" || phase === "tailoring"}
          className="btn-secondary w-full justify-center">
          {phase === "extracting" ? (
            <Loader2 className="w-3 h-3 animate-spin" />
          ) : (
            <Sparkles className="w-3 h-3" />
          )}
          Ask agent to extract from page
        </button>
        <p className="text-[10px] text-slate-500 mt-2 mb-1">
          Or pass a CSS selector for the description block:
        </p>
        <div className="flex gap-1">
          <input
            className="input-mini flex-1 font-mono text-[11px]"
            value={hintSelector}
            onChange={(e) => setHintSelector(e.target.value)}
            placeholder=".job-description, #content-main"
          />
          <button
            onClick={() => void captureSelector()}
            disabled={!hintSelector.trim() || capturing}
            className="btn-mini">
            grab
          </button>
        </div>
      </Card>

      {/* ── Tailor options ──────────────────────────────────────── */}
      <Card title="Resume framing" icon={<FileText className="w-3 h-3" />}>
        <Field label="Role flavour">
          <SegmentPicker
            value={roleFlavour}
            onChange={(v) => setRoleFlavour(v as RoleFlavour)}
            options={[
              { value: "auto", label: "Auto" },
              { value: "gen-ai", label: "Gen AI" },
              { value: "frontend", label: "Frontend" }
            ]}
          />
        </Field>
        <p className="text-[10px] text-slate-500">
          <strong>Auto</strong> picks between Gen AI and frontend framing
          based on the JD. Force one if the agent guesses wrong.
        </p>
        <div className="flex flex-wrap gap-3 text-[11px] pt-1">
          <Checkbox
            checked={includeCoverLetter}
            onChange={setIncludeCoverLetter}
            label="Cover letter"
          />
          <Checkbox
            checked={includeMatchScore}
            onChange={setIncludeMatchScore}
            label="Match score"
          />
        </div>
        <Field label="Extra style instructions (optional)">
          <textarea
            className="input-mini h-12 text-[11px]"
            placeholder="e.g. emphasise design systems; mention QuickRTC"
            value={extraInstructions}
            onChange={(e) => setExtraInstructions(e.target.value)}
          />
        </Field>
      </Card>

      {/* ── Cover letter knobs ─────────────────────────────────────── */}
      {includeCoverLetter && (
        <Card
          title="Cover letter"
          icon={<Send className="w-3 h-3" />}
          actions={
            <button
              onClick={() => void regenerateCoverLetter()}
              disabled={coverLetterBusy || phase === "tailoring"}
              className="btn-mini"
              title="Generate just the cover letter (no resume re-tailor)">
              {coverLetterBusy ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Sparkles className="w-3 h-3" />
              )}
              regenerate
            </button>
          }>
          <p className="text-[10px] text-slate-500">
            Plain-style cover letter: three short paragraphs, concrete
            metrics from your resume, one specific reference to the company.
            180-260 words.
          </p>
          <Field label="Hiring manager (optional)">
            <input
              className="input-mini text-[11px]"
              placeholder="Leave blank for 'Hi <Company> team,'"
              value={hiringManager}
              onChange={(e) => setHiringManager(e.target.value)}
            />
          </Field>
          {coverLetterError && (
            <Banner kind="error" icon={<AlertCircle className="w-3 h-3" />}>
              {coverLetterError}
            </Banner>
          )}
          {coverLetter && (
            <div className="rounded border border-emerald-200 bg-emerald-50 p-2 text-[11px] space-y-2">
              <p className="font-medium text-emerald-800 inline-flex items-center gap-1">
                <CheckCircle2 className="w-3 h-3" />
                Cover letter written
              </p>
              <p className="text-[10px] text-emerald-900">
                Submit the <strong>PDF</strong> to most job portals
                (Greenhouse, Lever, Workday, LinkedIn). Use <strong>DOCX</strong>{" "}
                only when a portal specifically asks for Word. <strong>MD</strong>{" "}
                and <strong>TXT</strong> are for your records or email body.
              </p>
              <div className="space-y-1">
                {coverLetter.pdf && (
                  <FormatRow
                    label="PDF"
                    description="Best for portal upload"
                    path={coverLetter.pdf}
                    onPreview={() => openPdfPreview(coverLetter.pdf!)}
                  />
                )}
                {coverLetter.docx && (
                  <FormatRow
                    label="DOCX"
                    description="When portal requires Word"
                    path={coverLetter.docx}
                    onPreview={() =>
                      chrome.tabs.create({
                        url: `file://${encodeURI(coverLetter.docx!)}`
                      })
                    }
                  />
                )}
                {coverLetter.md && (
                  <FormatRow
                    label="MD"
                    description="Editable source"
                    path={coverLetter.md}
                    onPreview={() => openMarkdownPreview(coverLetter.md!)}
                  />
                )}
                {coverLetter.txt && (
                  <FormatRow
                    label="TXT"
                    description="Paste into email body"
                    path={coverLetter.txt}
                  />
                )}
              </div>
              {coverLetter.warnings && coverLetter.warnings.length > 0 && (
                <Banner kind="warn" icon={<AlertCircle className="w-3 h-3" />}>
                  <ul className="list-disc list-inside space-y-0.5">
                    {coverLetter.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </Banner>
              )}
            </div>
          )}
        </Card>
      )}

      {/* ── Action buttons ───────────────────────────────────────── */}
      {phase === "tailoring" ? (
        <button
          onClick={() => void abort()}
          className="btn-danger w-full justify-center">
          <Pause className="w-4 h-4" />
          Abort current turn
        </button>
      ) : (
        <button
          onClick={() => void startTailor()}
          disabled={Boolean(blocker) || phase === "extracting"}
          className="btn-primary w-full justify-center">
          <Hammer className="w-4 h-4" />
          Tailor &amp; compile
        </button>
      )}

      {error && (
        <Banner kind="error" icon={<AlertCircle className="w-3 h-3" />}>
          {error}
        </Banner>
      )}
      {result && phase === "done" && (
        <ResultBlock result={result} />
      )}

      {/* ── Live transcript ──────────────────────────────────────── */}
      {transcript.entries.length > 0 && (
        <Card title={`Activity ${transcript.busy ? "(running…)" : ""}`}>
          <Transcript transcript={transcript} />
        </Card>
      )}

      {/* ── Mid-run instruction box ─────────────────────────────── */}
      <Card title="Send extra instruction" icon={<Send className="w-3 h-3" />}>
        <p className="text-[10px] text-slate-500 mb-1">
          Queues a follow-up message into the same session. The agent will
          pick it up after the current turn completes — or you can abort
          first and let this one drive.
        </p>
        <div className="flex gap-1">
          <textarea
            className="input-mini flex-1 text-[11px] h-14"
            placeholder="e.g. focus more on Python infra; the JD is at .description-section"
            value={midRunInput}
            onChange={(e) => setMidRunInput(e.target.value)}
          />
          <button
            onClick={() => void sendMidRun()}
            disabled={!midRunInput.trim() || midRunPending}
            className="btn-mini">
            {midRunPending ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Send className="w-3 h-3" />
            )}
          </button>
        </div>
      </Card>
    </div>
  )
}

// ─── Result block ──────────────────────────────────────────────────────

function ResultBlock(props: {
  result: { texPath?: string; pdfPath?: string; outputDir?: string }
}): JSX.Element {
  return (
    <div className="rounded border border-emerald-200 bg-emerald-50 p-2 text-[11px] space-y-2">
      <p className="font-semibold text-emerald-800 inline-flex items-center gap-1">
        <CheckCircle2 className="w-3 h-3" />
        Tailored and compiled.
      </p>
      <ul className="space-y-0.5 text-emerald-900 break-all font-mono text-[10px]">
        {props.result.pdfPath && (
          <li>
            <strong>PDF:</strong> {props.result.pdfPath}
          </li>
        )}
        {props.result.texPath && (
          <li>
            <strong>.tex:</strong> {props.result.texPath}
          </li>
        )}
      </ul>
      <div className="flex flex-wrap gap-1">
        {props.result.pdfPath && (
          <button
            onClick={() => openPdfPreview(props.result.pdfPath!)}
            className="btn-primary"
            title="Open the PDF in a floating preview window">
            <FileText className="w-3 h-3" />
            Preview PDF
          </button>
        )}
        {props.result.pdfPath && (
          <button
            onClick={() =>
              chrome.tabs.create({
                url: `file://${encodeURI(props.result.pdfPath!)}`
              })
            }
            className="btn-mini"
            title="Open the file:// URL directly (uses Chrome's built-in viewer)">
            <ExternalLink className="w-3 h-3" />
            Open in tab
          </button>
        )}
        {props.result.outputDir && (
          <button
            onClick={() =>
              chrome.tabs.create({
                url: `file://${encodeURI(props.result.outputDir!)}`
              })
            }
            className="btn-mini">
            <Folder className="w-3 h-3" />
            Folder
          </button>
        )}
      </div>
    </div>
  )
}

// ─── Transcript ────────────────────────────────────────────────────────

function Transcript(props: { transcript: TranscriptState }): JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [props.transcript.entries.length])

  return (
    <div
      ref={scrollRef}
      className="max-h-72 overflow-y-auto space-y-1.5 text-[11px] font-mono">
      {props.transcript.entries.map((e) => (
        <TranscriptRow key={e.id} entry={e} />
      ))}
    </div>
  )
}

function TranscriptRow(props: { entry: TranscriptEntry }): JSX.Element {
  const e = props.entry
  switch (e.kind) {
    case "status":
      return (
        <div
          className={`px-1.5 py-1 rounded text-[10px] ${
            e.level === "error"
              ? "bg-rose-100 text-rose-800"
              : e.level === "warn"
                ? "bg-amber-100 text-amber-800"
                : "text-slate-500"
          }`}>
          {e.text}
        </div>
      )
    case "text":
      return (
        <div className="px-1.5 py-1 rounded bg-slate-100 text-slate-800 whitespace-pre-wrap break-words">
          {e.text}
        </div>
      )
    case "tool":
      return (
        <details className="border border-slate-200 rounded">
          <summary className="px-1.5 py-1 cursor-pointer inline-flex items-center gap-1.5 text-[10px]">
            {e.status === "running" && (
              <Loader2 className="w-3 h-3 animate-spin text-indigo-600" />
            )}
            {e.status === "completed" && (
              <CheckCircle2 className="w-3 h-3 text-emerald-600" />
            )}
            {e.status === "error" && (
              <X className="w-3 h-3 text-rose-600" />
            )}
            {e.status === "pending" && (
              <span className="w-3 h-3 rounded-full bg-slate-300" />
            )}
            <code className="font-semibold">{e.tool}</code>
            <span className="text-slate-500">— {e.status}</span>
          </summary>
          {(e.input != null || e.output != null) && (
            <div className="px-1.5 py-1 border-t border-slate-200 space-y-1">
              {e.input != null && (
                <pre className="text-[10px] bg-slate-50 rounded p-1 overflow-x-auto whitespace-pre-wrap">
                  {typeof e.input === "string"
                    ? e.input
                    : JSON.stringify(e.input, null, 2)}
                </pre>
              )}
              {e.output != null && (
                <pre className="text-[10px] bg-emerald-50 rounded p-1 overflow-x-auto whitespace-pre-wrap">
                  {e.output}
                </pre>
              )}
            </div>
          )}
        </details>
      )
    case "permission":
      return (
        <div className="border border-amber-300 bg-amber-50 rounded p-1.5 space-y-1">
          <p className="text-[10px] font-semibold">{e.title}</p>
          <div className="flex gap-1">
            <button
              onClick={() =>
                void sendToBackground({
                  name: "permissionReply",
                  body: { permissionId: e.permissionId, response: "allow" }
                })
              }
              className="btn-mini">
              allow
            </button>
            <button
              onClick={() =>
                void sendToBackground({
                  name: "permissionReply",
                  body: { permissionId: e.permissionId, response: "deny" }
                })
              }
              className="btn-mini">
              deny
            </button>
          </div>
        </div>
      )
  }
}

// ─── Config page (compact embedded version of options.tsx) ──────────

function ConfigPage(props: {
  config: OpencodeConfig
  sessionId: string
  model: string
  onAnyChange: () => void
}): JSX.Element {
  const [config, setConfig] = useState(props.config)
  const [status, setStatus] = useState<{
    state: "idle" | "checking" | "ok" | "error"
    version?: string
    error?: string
  }>({ state: "idle" })
  const [providers, setProviders] = useState<ProviderEntry[]>([])
  const [sessionHistory, setSessionHistory] = useState<OpencodeSessionRef[]>(
    []
  )
  const [sessionBusy, setSessionBusy] = useState(false)
  const [sessionMsg, setSessionMsg] = useState<string | null>(null)
  const [pasteId, setPasteId] = useState("")
  const [model, setModel] = useState(props.model)
  const [agent, setAgent] = useState(DEFAULT_OPENCODE_AGENT)
  const [outputRoot, setOutputRoot] = useState(DEFAULT_OUTPUT_ROOT)

  useEffect(() => {
    setConfig(props.config)
    setModel(props.model)
  }, [props.config, props.model])

  useEffect(() => {
    void chrome.storage.local
      .get([
        STORAGE_KEYS.OPENCODE_SESSION_HISTORY,
        STORAGE_KEYS.OPENCODE_AGENT,
        STORAGE_KEYS.OUTPUT_ROOT
      ])
      .then((d) => {
        setSessionHistory(d[STORAGE_KEYS.OPENCODE_SESSION_HISTORY] ?? [])
        setAgent(d[STORAGE_KEYS.OPENCODE_AGENT] ?? DEFAULT_OPENCODE_AGENT)
        setOutputRoot(d[STORAGE_KEYS.OUTPUT_ROOT] ?? DEFAULT_OUTPUT_ROOT)
      })
  }, [])

  async function saveConfig(next: Partial<OpencodeConfig>) {
    const merged = { ...config, ...next }
    setConfig(merged)
    await chrome.storage.local.set({
      [STORAGE_KEYS.OPENCODE_CONFIG]: merged
    })
    props.onAnyChange()
  }

  async function testConnection() {
    setStatus({ state: "checking" })
    const r = await sendToBackground({
      name: "testOpencodeConnection",
      body: { config }
    })
    if (r.ok) {
      setStatus({ state: "ok", version: r.version })
      await saveConfig({ enabled: true })
      void refreshProviders()
    } else {
      setStatus({ state: "error", error: r.error })
      await saveConfig({ enabled: false })
    }
  }

  async function refreshProviders() {
    const r = await sendToBackground({
      name: "listProviders",
      body: { config }
    })
    if (r.ok && r.providers) setProviders(r.providers)
  }

  async function createSession() {
    setSessionBusy(true)
    setSessionMsg(null)
    try {
      const r = await sendToBackground({
        name: "opencodeSession",
        body: { op: "create" }
      })
      if (r.ok && r.session) {
        setSessionHistory(r.history ?? [])
        setSessionMsg(`Active: ${r.session.id.slice(0, 14)}…`)
        props.onAnyChange()
      } else {
        setSessionMsg(r.error ?? "create failed")
      }
    } finally {
      setSessionBusy(false)
    }
  }

  async function adoptSession(id: string) {
    setSessionBusy(true)
    setSessionMsg(null)
    try {
      const r = await sendToBackground({
        name: "opencodeSession",
        body: { op: "set", sessionId: id }
      })
      if (r.ok && r.activeSessionId) {
        setSessionHistory(r.history ?? sessionHistory)
        setSessionMsg(`Active: ${r.activeSessionId.slice(0, 14)}…`)
        setPasteId("")
        props.onAnyChange()
      } else {
        setSessionMsg(r.error ?? "adopt failed")
      }
    } finally {
      setSessionBusy(false)
    }
  }

  async function clearSession() {
    await sendToBackground({
      name: "opencodeSession",
      body: { op: "clear" }
    })
    setSessionMsg("Session cleared.")
    props.onAnyChange()
  }

  async function saveModelEtc() {
    await chrome.storage.local.set({
      [STORAGE_KEYS.MODEL_TAILOR]: model,
      [STORAGE_KEYS.OPENCODE_AGENT]: agent,
      [STORAGE_KEYS.OUTPUT_ROOT]: outputRoot
    })
    props.onAnyChange()
  }

  return (
    <div className="px-3 py-3 space-y-3">
      <Card title="Server" icon={<Server className="w-3 h-3" />}>
        <Field label="Base URL">
          <input
            className="input-mini"
            value={config.baseUrl}
            onChange={(e) => void saveConfig({ baseUrl: e.target.value })}
            placeholder="http://127.0.0.1:4096"
          />
        </Field>
        <Field label="Username">
          <input
            className="input-mini"
            value={config.username}
            onChange={(e) => void saveConfig({ username: e.target.value })}
          />
        </Field>
        <Field label="Password">
          <input
            type="password"
            className="input-mini"
            value={config.password}
            onChange={(e) => void saveConfig({ password: e.target.value })}
          />
        </Field>
        <button
          onClick={() => void testConnection()}
          className="btn-primary mt-2 w-full justify-center">
          {status.state === "checking" ? (
            <Loader2 className="w-3 h-3 animate-spin" />
          ) : (
            <CheckCircle2 className="w-3 h-3" />
          )}
          Test connection
        </button>
        {status.state === "ok" && (
          <p className="text-[10px] text-emerald-700 mt-1.5 inline-flex items-center gap-1">
            <CheckCircle2 className="w-3 h-3" />
            Connected ({status.version})
          </p>
        )}
        {status.state === "error" && (
          <p className="text-[10px] text-rose-700 mt-1.5">{status.error}</p>
        )}
      </Card>

      <Card title="Persistent session" icon={<KeyRound className="w-3 h-3" />}>
        <div className="text-[10px] font-mono bg-slate-100 rounded p-1.5 break-all mb-2">
          {props.sessionId || "(none)"}
        </div>
        <div className="flex flex-wrap gap-1 mb-2">
          <button
            onClick={() => void createSession()}
            disabled={sessionBusy || status.state !== "ok"}
            className="btn-primary">
            <Plus className="w-3 h-3" />
            New
          </button>
          <button
            onClick={() => void clearSession()}
            disabled={sessionBusy || !props.sessionId}
            className="btn-secondary">
            <Trash2 className="w-3 h-3" />
            Clear
          </button>
        </div>
        <div className="flex gap-1">
          <input
            className="input-mini flex-1 font-mono text-[10px]"
            placeholder="ses_… paste id"
            value={pasteId}
            onChange={(e) => setPasteId(e.target.value)}
          />
          <button
            onClick={() => void adoptSession(pasteId.trim())}
            disabled={!pasteId.trim() || sessionBusy}
            className="btn-mini">
            use
          </button>
        </div>
        {sessionMsg && (
          <p className="text-[10px] text-slate-600 mt-1.5">{sessionMsg}</p>
        )}
        {sessionHistory.length > 0 && (
          <details className="mt-2">
            <summary className="text-[10px] cursor-pointer text-slate-600">
              History ({sessionHistory.length})
            </summary>
            <ul className="mt-1 space-y-0.5">
              {sessionHistory.map((s) => (
                <li
                  key={s.id}
                  className="flex items-center justify-between gap-1 px-1.5 py-0.5 rounded hover:bg-slate-50">
                  <code className="text-[10px] truncate flex-1">{s.id}</code>
                  <button
                    onClick={() => void adoptSession(s.id)}
                    className="text-[10px] text-indigo-600">
                    use
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </Card>

      <Card title="Model & agent" icon={<Settings2 className="w-3 h-3" />}>
        <Field label="Tailor model">
          {providers.length > 0 ? (
            <select
              className="input-mini"
              value={model}
              onChange={(e) => setModel(e.target.value)}>
              {providers.some(
                (p) => `${p.providerId}/${p.modelId}` === model
              ) ? null : (
                <option value={model}>{model} (custom)</option>
              )}
              {providers.map((p) => (
                <option
                  key={`${p.providerId}/${p.modelId}`}
                  value={`${p.providerId}/${p.modelId}`}>
                  {p.label}
                </option>
              ))}
            </select>
          ) : (
            <input
              className="input-mini font-mono"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
          )}
        </Field>
        <Field label="Agent">
          <input
            className="input-mini font-mono"
            value={agent}
            onChange={(e) => setAgent(e.target.value)}
          />
        </Field>
        <Field label="Output root">
          <input
            className="input-mini font-mono text-[11px]"
            value={outputRoot}
            onChange={(e) => setOutputRoot(e.target.value)}
          />
        </Field>
        <div className="flex gap-1 mt-2">
          <button
            onClick={() => void refreshProviders()}
            disabled={status.state !== "ok"}
            className="btn-secondary">
            <RefreshCw className="w-3 h-3" />
            Refresh
          </button>
          <button onClick={() => void saveModelEtc()} className="btn-primary">
            Save
          </button>
        </div>
      </Card>

      <Card title="Profile">
        <p className="text-[11px] text-slate-600 mb-2">
          Profile editing lives on the full options page (it's a big form).
          Click below to open it in a new tab.
        </p>
        <button
          onClick={() => chrome.runtime.openOptionsPage()}
          className="btn-secondary w-full justify-center">
          <ExternalLink className="w-3 h-3" />
          Open profile editor
        </button>
      </Card>
    </div>
  )
}

// ─── Tiny shared layout primitives ─────────────────────────────────────

function Card(props: {
  title: string
  icon?: React.ReactNode
  actions?: React.ReactNode
  children: React.ReactNode
}): JSX.Element {
  return (
    <section className="bg-white border border-slate-200 rounded-md">
      <header className="px-2.5 py-1.5 border-b border-slate-100 flex items-center justify-between">
        <div className="inline-flex items-center gap-1.5">
          {props.icon}
          <h2 className="text-[11px] font-semibold uppercase tracking-wide text-slate-700">
            {props.title}
          </h2>
        </div>
        {props.actions}
      </header>
      <div className="p-2.5 space-y-2">{props.children}</div>
    </section>
  )
}

function Field(props: { label: string; children: React.ReactNode }): JSX.Element {
  return (
    <label className="block">
      <span className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500 mb-0.5">
        {props.label}
      </span>
      {props.children}
    </label>
  )
}

function Checkbox(props: {
  checked: boolean
  onChange: (b: boolean) => void
  label: string
}): JSX.Element {
  return (
    <label className="inline-flex items-center gap-1 cursor-pointer">
      <input
        type="checkbox"
        checked={props.checked}
        onChange={(e) => props.onChange(e.target.checked)}
      />
      <span>{props.label}</span>
    </label>
  )
}

function Banner(props: {
  kind: "info" | "warn" | "error"
  icon?: React.ReactNode
  children: React.ReactNode
}): JSX.Element {
  const cls =
    props.kind === "error"
      ? "bg-rose-50 text-rose-800 border-rose-200"
      : props.kind === "warn"
        ? "bg-amber-50 text-amber-800 border-amber-200"
        : "bg-indigo-50 text-indigo-800 border-indigo-200"
  return (
    <div
      className={`rounded border px-2 py-1.5 text-[11px] inline-flex items-start gap-1.5 ${cls}`}>
      {props.icon}
      <span className="flex-1">{props.children}</span>
    </div>
  )
}

// ─── helpers ───────────────────────────────────────────────────────────

function slug(value: string): string {
  return value
    .trim()
    .replace(/[\/\\:*?"<>|]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60)
}

/**
 * Open the dedicated PDF viewer in a floating popup window. The viewer page
 * fetches bytes via opencode's shell endpoint and renders them in an iframe
 * blob URL - no file:// permission required.
 */
function openPdfPreview(absPath: string): void {
  const params = new URLSearchParams({ path: absPath })
  const title = absPath.split("/").pop() ?? ""
  if (title) params.set("title", title)
  const url = chrome.runtime.getURL(
    `tabs/viewer.html?${params.toString()}`
  )
  chrome.windows.create({
    url,
    type: "popup",
    width: 820,
    height: 1040,
    focused: true
  })
}

/**
 * Open the viewer in markdown mode. Reuses the same window so we don't
 * spawn extra popups when the user clicks Preview repeatedly.
 */
function openMarkdownPreview(absPath: string): void {
  const params = new URLSearchParams({ path: absPath, mode: "markdown" })
  const title = absPath.split("/").pop() ?? ""
  if (title) params.set("title", title)
  const url = chrome.runtime.getURL(
    `tabs/viewer.html?${params.toString()}`
  )
  chrome.windows.create({
    url,
    type: "popup",
    width: 720,
    height: 900,
    focused: true
  })
}

// ─── Multi-format row for the cover-letter card ─────────────────────────

function FormatRow(props: {
  label: string
  description: string
  path: string
  /** Optional click handler. When omitted, "Preview" reveals in a new tab. */
  onPreview?: () => void
}): JSX.Element {
  return (
    <div className="flex items-center gap-1.5 px-1.5 py-1 rounded bg-white border border-emerald-100">
      <span className="font-bold text-[10px] text-emerald-700 w-9 shrink-0">
        {props.label}
      </span>
      <div className="flex-1 min-w-0">
        <p className="text-[10px] text-slate-600 truncate">
          {props.description}
        </p>
        <code className="block text-[9px] text-slate-500 truncate font-mono">
          {props.path}
        </code>
      </div>
      <button
        onClick={
          props.onPreview ??
          (() => chrome.tabs.create({ url: `file://${encodeURI(props.path)}` }))
        }
        className="btn-mini shrink-0"
        title="Preview / open">
        Open
      </button>
      <button
        onClick={() =>
          chrome.tabs.create({ url: `file://${encodeURI(props.path)}` })
        }
        className="btn-mini shrink-0"
        title="Download via Chrome's file:// handler">
        <ExternalLink className="w-2.5 h-2.5" />
      </button>
    </div>
  )
}

// ─── Tiny segment picker (3-way pill toggle used in run page) ───────────

function SegmentPicker(props: {
  value: string
  onChange: (next: string) => void
  options: Array<{ value: string; label: string }>
}): JSX.Element {
  return (
    <div
      role="radiogroup"
      className="inline-flex rounded-md border border-slate-300 bg-white p-0.5">
      {props.options.map((opt) => {
        const active = opt.value === props.value
        return (
          <button
            key={opt.value}
            role="radio"
            aria-checked={active}
            onClick={() => props.onChange(opt.value)}
            className={`px-2 py-0.5 text-[10px] font-medium rounded transition-colors ${
              active
                ? "bg-indigo-600 text-white"
                : "text-slate-600 hover:bg-slate-100"
            }`}>
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}

export default SidePanel
