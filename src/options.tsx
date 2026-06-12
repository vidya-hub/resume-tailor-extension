import { sendToBackground } from "@plasmohq/messaging"
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Folder,
  HardDriveUpload,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Server,
  Sparkles,
  Upload,
  XCircle
} from "lucide-react"
import { useEffect, useMemo, useState } from "react"

import "./style.css"

import { CertificateEditor } from "~components/CertificateEditor"
import { EducationEditor } from "~components/Education"
import { ExperienceEditor } from "~components/ExperienceEditor"
import { LanguageEditor } from "~components/LanguageEditor"
import { PersonalInfo as PersonalInfoEditor } from "~components/PersonalInfo"
import { ProjectEditor } from "~components/ProjectEditor"
import { SkillEditor } from "~components/SkillEditor"
import { Tabs } from "~components/Tabs"
import { STORAGE_KEYS } from "~storage/keys"
import {
  DEFAULT_MODEL_EXTRACT,
  DEFAULT_MODEL_TAILOR,
  DEFAULT_OPENCODE_AGENT,
  DEFAULT_OPENCODE_CONFIG,
  DEFAULT_OUTPUT_ROOT,
  type OpencodeConfig,
  type OpencodeSessionRef
} from "~types/opencode"
import {
  DEFAULT_USER_PROFILE,
  type Certificate,
  type Education,
  type Language,
  type PersonalInfo as PersonalInfoType,
  type PersonalProject,
  type Skill,
  type UserProfile,
  type WorkExperience
} from "~types/userProfile"

type ProviderEntry = { providerId: string; modelId: string; label: string }

function Options(): JSX.Element {
  // ─── State ────────────────────────────────────────────────────────────
  const [tab, setTab] = useState<
    "connection" | "profile" | "knowledge" | "advanced"
  >("connection")

  const [opencodeConfig, setOpencodeConfig] = useState<OpencodeConfig>(
    DEFAULT_OPENCODE_CONFIG
  )
  const [sessionId, setSessionId] = useState<string>("")
  const [sessionHistory, setSessionHistory] = useState<OpencodeSessionRef[]>(
    []
  )
  const [modelTailor, setModelTailor] = useState<string>(DEFAULT_MODEL_TAILOR)
  const [modelExtract, setModelExtract] = useState<string>(
    DEFAULT_MODEL_EXTRACT
  )
  const [agentName, setAgentName] = useState<string>(DEFAULT_OPENCODE_AGENT)
  const [outputRoot, setOutputRoot] = useState<string>(DEFAULT_OUTPUT_ROOT)
  const [providers, setProviders] = useState<ProviderEntry[]>([])

  const [profile, setProfile] = useState<UserProfile>(DEFAULT_USER_PROFILE)

  const [knowledge, setKnowledge] = useState<{
    aboutMePath?: string
    latestUpdatesPath?: string
    aboutMe?: string
    latestUpdates?: string
    loaded: boolean
    error?: string
  }>({ loaded: false })

  const [connectionStatus, setConnectionStatus] = useState<{
    state: "idle" | "checking" | "ok" | "error"
    message?: string
    version?: string
  }>({ state: "idle" })
  const [sessionBusy, setSessionBusy] = useState(false)
  const [sessionMessage, setSessionMessage] = useState<string | null>(null)
  const [importingResume, setImportingResume] = useState(false)
  const [importedFromTexAt, setImportedFromTexAt] = useState<string | null>(
    null
  )
  const [pasteSessionId, setPasteSessionId] = useState("")
  const [savedAt, setSavedAt] = useState<string | null>(null)

  // ─── Load from storage on mount ───────────────────────────────────────
  useEffect(() => {
    void (async () => {
      const data = await chrome.storage.local.get([
        STORAGE_KEYS.OPENCODE_CONFIG,
        STORAGE_KEYS.OPENCODE_SESSION_ID,
        STORAGE_KEYS.OPENCODE_SESSION_HISTORY,
        STORAGE_KEYS.MODEL_TAILOR,
        STORAGE_KEYS.MODEL_EXTRACT,
        STORAGE_KEYS.OPENCODE_AGENT,
        STORAGE_KEYS.OUTPUT_ROOT,
        STORAGE_KEYS.USER_PROFILE
      ])
      setOpencodeConfig(
        data[STORAGE_KEYS.OPENCODE_CONFIG] ?? DEFAULT_OPENCODE_CONFIG
      )
      setSessionId(data[STORAGE_KEYS.OPENCODE_SESSION_ID] ?? "")
      setSessionHistory(data[STORAGE_KEYS.OPENCODE_SESSION_HISTORY] ?? [])
      setModelTailor(data[STORAGE_KEYS.MODEL_TAILOR] ?? DEFAULT_MODEL_TAILOR)
      setModelExtract(
        data[STORAGE_KEYS.MODEL_EXTRACT] ?? DEFAULT_MODEL_EXTRACT
      )
      setAgentName(data[STORAGE_KEYS.OPENCODE_AGENT] ?? DEFAULT_OPENCODE_AGENT)
      setOutputRoot(data[STORAGE_KEYS.OUTPUT_ROOT] ?? DEFAULT_OUTPUT_ROOT)
      setProfile(data[STORAGE_KEYS.USER_PROFILE] ?? DEFAULT_USER_PROFILE)
    })()
  }, [])

  // ─── Auto-save profile changes ────────────────────────────────────────
  useEffect(() => {
    const t = setTimeout(() => {
      void chrome.storage.local.set({ [STORAGE_KEYS.USER_PROFILE]: profile })
      setSavedAt(new Date().toISOString())
    }, 600)
    return () => clearTimeout(t)
  }, [profile])

  // ─── Connection actions ──────────────────────────────────────────────
  async function persistConnection(next: Partial<OpencodeConfig>) {
    const merged = { ...opencodeConfig, ...next }
    setOpencodeConfig(merged)
    await chrome.storage.local.set({
      [STORAGE_KEYS.OPENCODE_CONFIG]: merged
    })
  }

  async function testConnection() {
    setConnectionStatus({ state: "checking" })
    const r = await sendToBackground({
      name: "testOpencodeConnection",
      body: { config: opencodeConfig }
    })
    if (r.ok) {
      setConnectionStatus({ state: "ok", version: r.version })
      await persistConnection({ enabled: true })
      void refreshProviders()
    } else {
      setConnectionStatus({ state: "error", message: r.error })
      await persistConnection({ enabled: false })
    }
  }

  async function refreshProviders() {
    const r = await sendToBackground({
      name: "listProviders",
      body: { config: opencodeConfig }
    })
    if (r.ok && r.providers) setProviders(r.providers)
  }

  // ─── Session actions ─────────────────────────────────────────────────
  async function createSession() {
    setSessionBusy(true)
    setSessionMessage(null)
    try {
      const r = await sendToBackground({
        name: "opencodeSession",
        body: {
          op: "create",
          title: `Resume Tailor — ${new Date().toISOString().slice(0, 10)}`
        }
      })
      if (r.ok && r.session) {
        setSessionId(r.session.id)
        setSessionHistory(r.history ?? [])
        setSessionMessage(`Created session ${r.session.id.slice(0, 14)}…`)
      } else {
        setSessionMessage(r.error ?? "Failed to create session")
      }
    } finally {
      setSessionBusy(false)
    }
  }

  async function verifySession() {
    if (!sessionId) return
    setSessionBusy(true)
    setSessionMessage(null)
    try {
      const r = await sendToBackground({
        name: "opencodeSession",
        body: { op: "verify" }
      })
      setSessionMessage(
        r.ok
          ? `Session ${sessionId.slice(0, 14)}… exists on server.`
          : `Session not found: ${r.error ?? "unknown"}`
      )
    } finally {
      setSessionBusy(false)
    }
  }

  async function adoptSession(id: string) {
    setSessionBusy(true)
    setSessionMessage(null)
    try {
      const r = await sendToBackground({
        name: "opencodeSession",
        body: { op: "set", sessionId: id }
      })
      if (r.ok && r.activeSessionId) {
        setSessionId(r.activeSessionId)
        setSessionHistory(r.history ?? sessionHistory)
        setSessionMessage(`Now using session ${r.activeSessionId.slice(0, 14)}…`)
        setPasteSessionId("")
      } else {
        setSessionMessage(r.error ?? "Failed to set session")
      }
    } finally {
      setSessionBusy(false)
    }
  }

  async function clearSession() {
    setSessionBusy(true)
    setSessionMessage(null)
    try {
      await sendToBackground({
        name: "opencodeSession",
        body: { op: "clear" }
      })
      setSessionId("")
      setSessionMessage("Cleared active session.")
    } finally {
      setSessionBusy(false)
    }
  }

  // ─── Model / agent / output root persistence ────────────────────────
  async function persistModels() {
    await chrome.storage.local.set({
      [STORAGE_KEYS.MODEL_TAILOR]: modelTailor,
      [STORAGE_KEYS.MODEL_EXTRACT]: modelExtract,
      [STORAGE_KEYS.OPENCODE_AGENT]: agentName,
      [STORAGE_KEYS.OUTPUT_ROOT]: outputRoot
    })
    setSavedAt(new Date().toISOString())
  }

  // ─── Knowledge files ─────────────────────────────────────────────────
  async function loadKnowledge() {
    setKnowledge((k) => ({ ...k, loaded: false, error: undefined }))
    const r = await sendToBackground({
      name: "knowledgeFiles",
      body: { op: "read" }
    })
    if (r.ok) {
      setKnowledge({
        loaded: true,
        aboutMePath: r.aboutMePath,
        latestUpdatesPath: r.latestUpdatesPath,
        aboutMe: r.aboutMe,
        latestUpdates: r.latestUpdates
      })
    } else {
      setKnowledge({ loaded: true, error: r.error })
    }
  }

  // ─── Import resume (paste .tex contents) ────────────────────────────
  async function importTexResume(text: string) {
    setImportingResume(true)
    try {
      // Naive parser: pull the name from \scshape, contact line, summary,
      // experience subheadings, projects. Mostly we just stash the raw text
      // into a synthetic field so the agent can read it; structured editing
      // happens here in the UI.
      const next = parseTexResume(text)
      if (next) setProfile((p) => mergeProfileFromTex(p, next))
      setImportedFromTexAt(new Date().toISOString())
    } finally {
      setImportingResume(false)
    }
  }

  // ─── Render ───────────────────────────────────────────────────────────
  const profileFilled = useMemo(
    () => Boolean(profile.personalInfo.fullName),
    [profile]
  )

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 font-sans">
      <header className="sticky top-0 bg-white border-b border-slate-200 z-10">
        <div className="max-w-5xl mx-auto px-6 py-3 flex items-center justify-between">
          <div>
            <h1 className="text-lg font-bold">Resume Tailor</h1>
            <p className="text-xs text-slate-500">
              opencode serve · Copilot models · persistent session
            </p>
          </div>
          {savedAt && (
            <span className="text-xs text-slate-500">
              Saved {new Date(savedAt).toLocaleTimeString()}
            </span>
          )}
        </div>
        <div className="max-w-5xl mx-auto px-6">
          <Tabs
            tabs={[
              { id: "connection", label: "Connection" },
              { id: "profile", label: "Profile" },
              { id: "knowledge", label: "Knowledge" },
              { id: "advanced", label: "Advanced" }
            ]}
            active={tab}
            onChange={(id) =>
              setTab(id as "connection" | "profile" | "knowledge" | "advanced")
            }
          />
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-6 py-6">
        {tab === "connection" && (
          <ConnectionTab
            config={opencodeConfig}
            onConfigChange={persistConnection}
            connectionStatus={connectionStatus}
            onTest={testConnection}
            providers={providers}
            onRefreshProviders={refreshProviders}
            sessionId={sessionId}
            sessionHistory={sessionHistory}
            sessionBusy={sessionBusy}
            sessionMessage={sessionMessage}
            onCreateSession={createSession}
            onVerifySession={verifySession}
            onAdoptSession={adoptSession}
            onClearSession={clearSession}
            pasteSessionId={pasteSessionId}
            onPasteSessionIdChange={setPasteSessionId}
            modelTailor={modelTailor}
            modelExtract={modelExtract}
            agentName={agentName}
            outputRoot={outputRoot}
            onModelTailorChange={setModelTailor}
            onModelExtractChange={setModelExtract}
            onAgentNameChange={setAgentName}
            onOutputRootChange={setOutputRoot}
            onPersistModels={persistModels}
          />
        )}

        {tab === "profile" && (
          <ProfileTab
            profile={profile}
            onChange={setProfile}
            onImportTex={importTexResume}
            importing={importingResume}
            importedAt={importedFromTexAt}
          />
        )}

        {tab === "knowledge" && (
          <KnowledgeTab
            knowledge={knowledge}
            onLoad={loadKnowledge}
            outputRoot={outputRoot}
          />
        )}

        {tab === "advanced" && (
          <AdvancedTab
            outputRoot={outputRoot}
            agentName={agentName}
            sessionId={sessionId}
            profileFilled={profileFilled}
          />
        )}
      </main>
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────
// Connection tab
// ─────────────────────────────────────────────────────────────────────────

function ConnectionTab(props: {
  config: OpencodeConfig
  onConfigChange: (next: Partial<OpencodeConfig>) => void | Promise<void>
  connectionStatus: {
    state: "idle" | "checking" | "ok" | "error"
    message?: string
    version?: string
  }
  onTest: () => void | Promise<void>
  providers: ProviderEntry[]
  onRefreshProviders: () => void | Promise<void>
  sessionId: string
  sessionHistory: OpencodeSessionRef[]
  sessionBusy: boolean
  sessionMessage: string | null
  onCreateSession: () => void | Promise<void>
  onVerifySession: () => void | Promise<void>
  onAdoptSession: (id: string) => void | Promise<void>
  onClearSession: () => void | Promise<void>
  pasteSessionId: string
  onPasteSessionIdChange: (v: string) => void
  modelTailor: string
  modelExtract: string
  agentName: string
  outputRoot: string
  onModelTailorChange: (v: string) => void
  onModelExtractChange: (v: string) => void
  onAgentNameChange: (v: string) => void
  onOutputRootChange: (v: string) => void
  onPersistModels: () => void | Promise<void>
}): JSX.Element {
  return (
    <div className="space-y-6">
      {/* ── Server ───────────────────────────────────────────────────── */}
      <Card
        title="OpenCode server"
        icon={<Server className="w-4 h-4" />}
        description="Run `opencode serve` locally. The extension talks to it over HTTP basic auth."
      >
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <Field label="Base URL">
            <input
              type="text"
              className="input"
              value={props.config.baseUrl}
              onChange={(e) => props.onConfigChange({ baseUrl: e.target.value })}
              placeholder="http://127.0.0.1:4096"
            />
          </Field>
          <Field label="Username">
            <input
              type="text"
              className="input"
              value={props.config.username}
              onChange={(e) =>
                props.onConfigChange({ username: e.target.value })
              }
              placeholder="opencode"
            />
          </Field>
          <Field label="Password">
            <input
              type="password"
              className="input"
              value={props.config.password}
              onChange={(e) =>
                props.onConfigChange({ password: e.target.value })
              }
              placeholder="OPENCODE_SERVER_PASSWORD"
            />
          </Field>
        </div>

        <div className="flex items-center gap-3 mt-4">
          <button
            onClick={() => void props.onTest()}
            disabled={props.connectionStatus.state === "checking"}
            className="btn-primary"
          >
            {props.connectionStatus.state === "checking" ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <CheckCircle2 className="w-4 h-4" />
            )}
            Test connection
          </button>
          <StatusBadge status={props.connectionStatus} />
        </div>

        <pre className="mt-4 text-xs bg-slate-100 text-slate-700 rounded p-3 overflow-x-auto">
          OPENCODE_SERVER_PASSWORD=your-password \{"\n"}
          opencode serve --hostname 127.0.0.1 --port 4096 \{"\n"}
          {"  --cors chrome-extension://*"}
        </pre>
      </Card>

      {/* ── Persistent session ───────────────────────────────────────── */}
      <Card
        title="Persistent session"
        icon={<KeyRound className="w-4 h-4" />}
        description="One opencode session is reused for every tailor request. It is never auto-rotated — only changed when you click below."
      >
        <div className="flex items-center gap-2 mb-3">
          <code className="px-2 py-1 bg-slate-100 rounded text-sm font-mono truncate flex-1">
            {props.sessionId || "(none)"}
          </code>
          {props.sessionId && (
            <span className="text-xs text-emerald-700 font-medium">active</span>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => void props.onCreateSession()}
            disabled={
              props.sessionBusy || props.connectionStatus.state !== "ok"
            }
            className="btn-primary"
          >
            <Plus className="w-4 h-4" />
            New session
          </button>
          <button
            onClick={() => void props.onVerifySession()}
            disabled={
              !props.sessionId ||
              props.sessionBusy ||
              props.connectionStatus.state !== "ok"
            }
            className="btn-secondary"
          >
            <RefreshCw className="w-4 h-4" />
            Verify
          </button>
          <button
            onClick={() => void props.onClearSession()}
            disabled={!props.sessionId || props.sessionBusy}
            className="btn-secondary"
          >
            <XCircle className="w-4 h-4" />
            Clear
          </button>
        </div>

        <div className="mt-4 flex gap-2 items-center">
          <input
            className="input flex-1 font-mono"
            placeholder="ses_… (paste a session id to adopt it)"
            value={props.pasteSessionId}
            onChange={(e) => props.onPasteSessionIdChange(e.target.value)}
          />
          <button
            onClick={() =>
              void props.onAdoptSession(props.pasteSessionId.trim())
            }
            disabled={!props.pasteSessionId.trim() || props.sessionBusy}
            className="btn-secondary"
          >
            Use this id
          </button>
        </div>

        {props.sessionMessage && (
          <p className="text-sm mt-3 text-slate-600">{props.sessionMessage}</p>
        )}

        {props.sessionHistory.length > 0 && (
          <details className="mt-4">
            <summary className="text-sm text-slate-600 cursor-pointer">
              Session history ({props.sessionHistory.length})
            </summary>
            <ul className="mt-2 space-y-1 text-xs">
              {props.sessionHistory.map((s) => (
                <li
                  key={s.id}
                  className="flex items-center justify-between gap-2 py-1 px-2 hover:bg-slate-50 rounded"
                >
                  <code className="truncate flex-1">{s.id}</code>
                  <span className="text-slate-500">{s.title}</span>
                  <button
                    onClick={() => void props.onAdoptSession(s.id)}
                    className="text-indigo-600 hover:underline"
                  >
                    use
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </Card>

      {/* ── Models & agent ───────────────────────────────────────────── */}
      <Card
        title="Models & agent"
        icon={<Sparkles className="w-4 h-4" />}
        description="Pick which Copilot model the tailor agent uses. Hit refresh after connecting to load the live list."
      >
        <div className="flex items-center justify-between mb-3">
          <span className="text-xs text-slate-500">
            {props.providers.length
              ? `${props.providers.length} models from opencode`
              : "Press refresh after testing the connection"}
          </span>
          <button
            onClick={() => void props.onRefreshProviders()}
            disabled={props.connectionStatus.state !== "ok"}
            className="btn-secondary"
          >
            <RefreshCw className="w-3 h-3" />
            Refresh models
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Tailor model (resume + cover letter)">
            <ModelDropdown
              value={props.modelTailor}
              onChange={props.onModelTailorChange}
              providers={props.providers}
            />
          </Field>
          <Field label="Extract model (JD parsing, fast)">
            <ModelDropdown
              value={props.modelExtract}
              onChange={props.onModelExtractChange}
              providers={props.providers}
            />
          </Field>
          <Field label="Agent name (in ~/.config/opencode/agent/)">
            <input
              type="text"
              className="input font-mono"
              value={props.agentName}
              onChange={(e) => props.onAgentNameChange(e.target.value)}
            />
          </Field>
          <Field label="Output root">
            <input
              type="text"
              className="input font-mono"
              value={props.outputRoot}
              onChange={(e) => props.onOutputRootChange(e.target.value)}
            />
          </Field>
        </div>

        <button
          onClick={() => void props.onPersistModels()}
          className="btn-primary mt-4"
        >
          <Save className="w-4 h-4" />
          Save
        </button>
      </Card>
    </div>
  )
}

function ModelDropdown(props: {
  value: string
  onChange: (v: string) => void
  providers: ProviderEntry[]
}): JSX.Element {
  if (props.providers.length === 0) {
    return (
      <input
        type="text"
        className="input font-mono"
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        placeholder="provider/model"
      />
    )
  }
  const known = props.providers.some(
    (p) => `${p.providerId}/${p.modelId}` === props.value
  )
  return (
    <select
      className="input"
      value={props.value}
      onChange={(e) => props.onChange(e.target.value)}
    >
      {!known && <option value={props.value}>{props.value} (custom)</option>}
      {props.providers.map((p) => (
        <option
          key={`${p.providerId}/${p.modelId}`}
          value={`${p.providerId}/${p.modelId}`}
        >
          {p.label}
        </option>
      ))}
    </select>
  )
}

function StatusBadge(props: {
  status: {
    state: "idle" | "checking" | "ok" | "error"
    version?: string
    message?: string
  }
}): JSX.Element | null {
  if (props.status.state === "idle") return null
  if (props.status.state === "checking")
    return <span className="text-sm text-slate-500">Checking…</span>
  if (props.status.state === "ok")
    return (
      <span className="text-sm text-emerald-700 inline-flex items-center gap-1">
        <CheckCircle2 className="w-4 h-4" />
        Connected (opencode {props.status.version ?? "?"})
      </span>
    )
  return (
    <span className="text-sm text-rose-700 inline-flex items-center gap-1">
      <AlertCircle className="w-4 h-4" />
      {props.status.message ?? "Failed"}
    </span>
  )
}

// ─────────────────────────────────────────────────────────────────────────
// Profile tab
// ─────────────────────────────────────────────────────────────────────────

function ProfileTab(props: {
  profile: UserProfile
  onChange: (p: UserProfile) => void
  onImportTex: (text: string) => void | Promise<void>
  importing: boolean
  importedAt: string | null
}): JSX.Element {
  const [importOpen, setImportOpen] = useState(false)
  const [texPaste, setTexPaste] = useState("")

  function setPersonal(personalInfo: PersonalInfoType) {
    props.onChange({ ...props.profile, personalInfo })
  }
  function setSkills(skills: Skill[]) {
    props.onChange({ ...props.profile, skills })
  }
  function setExperience(workExperience: WorkExperience[]) {
    props.onChange({ ...props.profile, workExperience })
  }
  function setProjects(personalProjects: PersonalProject[]) {
    props.onChange({ ...props.profile, personalProjects })
  }
  function setEducation(education: Education[]) {
    props.onChange({ ...props.profile, education })
  }
  function setCerts(certificates: Certificate[]) {
    props.onChange({ ...props.profile, certificates })
  }
  function setLanguages(languages: Language[]) {
    props.onChange({ ...props.profile, languages })
  }

  return (
    <div className="space-y-6">
      <Card
        title="Import from your existing .tex"
        icon={<Upload className="w-4 h-4" />}
        description="Paste the contents of ~/vidya_sagar_resume.tex once. The structured profile below is what the agent works from on every tailor call."
      >
        <button
          onClick={() => setImportOpen((v) => !v)}
          className="btn-secondary"
        >
          {importOpen ? "Hide importer" : "Open importer"}
        </button>
        {importOpen && (
          <div className="mt-3 space-y-3">
            <textarea
              className="input font-mono text-xs h-48"
              placeholder="Paste .tex contents…"
              value={texPaste}
              onChange={(e) => setTexPaste(e.target.value)}
            />
            <button
              onClick={() => void props.onImportTex(texPaste)}
              disabled={!texPaste.trim() || props.importing}
              className="btn-primary"
            >
              {props.importing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Upload className="w-4 h-4" />
              )}
              Import &amp; merge into profile
            </button>
            {props.importedAt && (
              <p className="text-xs text-emerald-700">
                Merged at {new Date(props.importedAt).toLocaleTimeString()}
              </p>
            )}
          </div>
        )}
      </Card>

      <Card title="Personal info">
        <PersonalInfoEditor
          personalInfo={props.profile.personalInfo}
          onChange={setPersonal}
        />
      </Card>

      <Card title="Projects (featured first)">
        <ProjectEditor
          projects={props.profile.personalProjects}
          onChange={setProjects}
        />
      </Card>

      <Card title="Work experience">
        <ExperienceEditor
          experiences={props.profile.workExperience}
          onChange={setExperience}
        />
      </Card>

      <Card title="Skills">
        <SkillEditor skills={props.profile.skills} onChange={setSkills} />
      </Card>

      <Card title="Education">
        <EducationEditor
          education={props.profile.education}
          onChange={setEducation}
        />
      </Card>

      <Card title="Certificates">
        <CertificateEditor
          certificates={props.profile.certificates}
          onChange={setCerts}
        />
      </Card>

      <Card title="Languages">
        <LanguageEditor
          languages={props.profile.languages}
          onChange={setLanguages}
        />
      </Card>
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────
// Knowledge tab
// ─────────────────────────────────────────────────────────────────────────

function KnowledgeTab(props: {
  knowledge: {
    aboutMePath?: string
    latestUpdatesPath?: string
    aboutMe?: string
    latestUpdates?: string
    loaded: boolean
    error?: string
  }
  onLoad: () => void | Promise<void>
  outputRoot: string
}): JSX.Element {
  return (
    <div className="space-y-6">
      <Card
        title="Knowledge files"
        icon={<HardDriveUpload className="w-4 h-4" />}
        description="The agent reads these two markdown files at the start of every tailor request. Edit them in your normal editor — they live on disk, not in extension storage."
      >
        <button onClick={() => void props.onLoad()} className="btn-primary">
          <RefreshCw className="w-4 h-4" />
          {props.knowledge.loaded ? "Reload" : "Load contents"}
        </button>

        {props.knowledge.error && (
          <p className="mt-3 text-sm text-rose-700">{props.knowledge.error}</p>
        )}

        {props.knowledge.aboutMePath && (
          <PathRow path={props.knowledge.aboutMePath} label="about-me.md" />
        )}
        {props.knowledge.latestUpdatesPath && (
          <PathRow
            path={props.knowledge.latestUpdatesPath}
            label="latest-updates.md"
          />
        )}

        {props.knowledge.aboutMe !== undefined && (
          <details className="mt-4" open>
            <summary className="font-medium text-sm">about-me.md preview</summary>
            <pre className="text-xs bg-slate-100 rounded p-3 overflow-x-auto mt-2 whitespace-pre-wrap">
              {props.knowledge.aboutMe}
            </pre>
          </details>
        )}
        {props.knowledge.latestUpdates !== undefined && (
          <details className="mt-4">
            <summary className="font-medium text-sm">
              latest-updates.md preview
            </summary>
            <pre className="text-xs bg-slate-100 rounded p-3 overflow-x-auto mt-2 whitespace-pre-wrap">
              {props.knowledge.latestUpdates}
            </pre>
          </details>
        )}
      </Card>
    </div>
  )
}

function PathRow(props: { path: string; label: string }): JSX.Element {
  return (
    <div className="mt-3 flex items-center gap-2 text-sm">
      <Folder className="w-4 h-4 text-slate-500" />
      <span className="font-medium">{props.label}</span>
      <code className="text-xs text-slate-500 truncate flex-1">
        {props.path}
      </code>
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────
// Advanced tab
// ─────────────────────────────────────────────────────────────────────────

function AdvancedTab(props: {
  outputRoot: string
  agentName: string
  sessionId: string
  profileFilled: boolean
}): JSX.Element {
  return (
    <div className="space-y-6">
      <Card title="Status">
        <ul className="text-sm space-y-1">
          <li>
            Output root: <code className="text-xs">{props.outputRoot}</code>
          </li>
          <li>
            Agent: <code className="text-xs">{props.agentName}</code>
          </li>
          <li>
            Active session:{" "}
            <code className="text-xs">{props.sessionId || "(none)"}</code>
          </li>
          <li>
            Profile filled in: {props.profileFilled ? "yes" : "no"}
          </li>
        </ul>
      </Card>

      <Card title="How the persistent session works">
        <p className="text-sm text-slate-700">
          Every request the extension sends — JD extraction, resume tailoring,
          cover letter, match score, knowledge file reads — uses the same
          opencode session id stored above. The id is never rotated
          automatically.
        </p>
        <p className="text-sm text-slate-700 mt-2">
          Use <strong>New session</strong> to start fresh (e.g. when context
          gets noisy after many runs). Use <strong>Use this id</strong> to
          adopt an id you copied from{" "}
          <code className="text-xs">opencode session list</code> in your
          terminal. That way you can review the full conversation in the TUI
          while the extension keeps writing into it.
        </p>
      </Card>

      <Card title="Open docs">
        <ul className="text-sm space-y-1">
          <li>
            <a
              className="text-indigo-600 hover:underline inline-flex items-center gap-1"
              href="https://opencode.ai/docs/server/"
              target="_blank"
              rel="noreferrer"
            >
              opencode server API <ExternalLink className="w-3 h-3" />
            </a>
          </li>
          <li>
            <a
              className="text-indigo-600 hover:underline inline-flex items-center gap-1"
              href="https://opencode.ai/docs/agents/"
              target="_blank"
              rel="noreferrer"
            >
              opencode agents <ExternalLink className="w-3 h-3" />
            </a>
          </li>
        </ul>
      </Card>
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────
// Shared layout primitives
// ─────────────────────────────────────────────────────────────────────────

function Card(props: {
  title: string
  icon?: React.ReactNode
  description?: string
  children: React.ReactNode
}): JSX.Element {
  return (
    <section className="bg-white border border-slate-200 rounded-lg p-5">
      <div className="flex items-center gap-2 mb-1">
        {props.icon}
        <h2 className="font-semibold">{props.title}</h2>
      </div>
      {props.description && (
        <p className="text-xs text-slate-500 mb-4">{props.description}</p>
      )}
      {props.children}
    </section>
  )
}

function Field(props: {
  label: string
  children: React.ReactNode
}): JSX.Element {
  return (
    <label className="block">
      <span className="block text-xs font-medium text-slate-600 mb-1">
        {props.label}
      </span>
      {props.children}
    </label>
  )
}

// ─────────────────────────────────────────────────────────────────────────
// .tex parsing helpers
// ─────────────────────────────────────────────────────────────────────────

interface ParsedTexResume {
  fullName?: string
  email?: string
  phone?: string
  linkedin?: string
  github?: string
  website?: string
  summary?: string
  skills?: string[]
  experience?: WorkExperience[]
  projects?: PersonalProject[]
  education?: Education[]
}

function parseTexResume(text: string): ParsedTexResume | null {
  if (!text.trim()) return null

  const out: ParsedTexResume = {}

  const nameMatch = text.match(
    /\\textbf\{\\Huge \\scshape\s+([^\}]+?)\s*\}/
  )
  if (nameMatch) out.fullName = nameMatch[1].trim()

  const emailMatch = text.match(/mailto:([^\}]+)\}/)
  if (emailMatch) out.email = emailMatch[1].trim()

  const phoneMatch = text.match(/\\small\s+([+\d\-\s]+)\s*\$/)
  if (phoneMatch) out.phone = phoneMatch[1].trim()

  const linkedinMatch = text.match(/linkedin\.com\/in\/([^}]+)\}/)
  if (linkedinMatch)
    out.linkedin = `https://linkedin.com/in/${linkedinMatch[1].trim()}`

  const githubMatch = text.match(/github\.com\/([^}\/]+)\}/)
  if (githubMatch) out.github = `https://github.com/${githubMatch[1].trim()}`

  const summaryMatch = text.match(
    /\\section\{Summary\}\s*\\small\{([\s\S]+?)\}\s*(?:%|\\section)/
  )
  if (summaryMatch) {
    out.summary = stripTex(summaryMatch[1])
  }

  // Skills (Technical Skills section) — extract the inner blob then split on
  // commas after stripping latex commands.
  const skillsMatch = text.match(
    /\\section\{Technical Skills\}[\s\S]*?\\small\{\\item\{([\s\S]+?)\}\}\s*\\end\{itemize\}/
  )
  if (skillsMatch) {
    out.skills = stripTex(skillsMatch[1])
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  }

  // Experience subheadings
  const experiences: WorkExperience[] = []
  const expRegex =
    /\\resumeSubheading\s*\{([^\}]+)\}\{([^\}]+)\}\s*\{([^\}]+)\}\{([^\}]+)\}([\s\S]*?)(?=\\resumeSubheading|\\resumeSubHeadingListEnd)/g
  let m: RegExpExecArray | null
  while ((m = expRegex.exec(text))) {
    const [, company, , title, dates, body] = m
    const bullets = [...body.matchAll(/\\resumeItem\{([\s\S]+?)\}\s*(?=\\resumeItem|\\resumeItemListEnd)/g)].map(
      (mm) => stripTex(mm[1])
    )
    const [startDate, endDate] = dates.split(/\s*-{1,2}\s*/).map((s) => s.trim())
    experiences.push({
      id: crypto.randomUUID(),
      jobTitle: title.trim(),
      company: company.trim(),
      startDate,
      endDate: endDate && endDate.toLowerCase() !== "present" ? endDate : null,
      achievements: bullets
    })
  }
  if (experiences.length) out.experience = experiences

  // Projects
  const projects: PersonalProject[] = []
  const projRegex =
    /\\resumeProjectHeading\s*\{\\textbf\{([^\}]+)\}\s*\$\|\$\s*\\emph\{([^\}]+)\}\}\{([\s\S]*?)\}\s*\\resumeItemListStart\s*\\resumeItem\{([\s\S]+?)\}\s*\\resumeItemListEnd/g
  let pm: RegExpExecArray | null
  while ((pm = projRegex.exec(text))) {
    const [, title, tech, links, desc] = pm
    projects.push({
      id: crypto.randomUUID(),
      title: title.trim(),
      description: `${stripTex(desc)} — ${tech.trim()}`,
      liveDemoUrl: firstUrl(links),
      githubRepoUrl: undefined
    })
  }
  if (projects.length) out.projects = projects

  // Education
  const eduRegex =
    /\\resumeSubheading\s*\{([^\}]+)\}\{([^\}]+)\}\s*\{([^\}]+)\}\{([^\}]+)\}/g
  const edus: Education[] = []
  let em: RegExpExecArray | null
  while ((em = eduRegex.exec(text))) {
    // we only want matches that come AFTER the Education section header
    const idx = text.lastIndexOf("\\section{Education}", em.index)
    if (idx >= 0 && idx < em.index) {
      const [, institution, , degree, dates] = em
      const [startDate, endDate] = dates
        .split(/\s*-{1,2}\s*/)
        .map((s) => s.trim())
      edus.push({
        id: crypto.randomUUID(),
        degree: degree.trim(),
        institution: institution.trim(),
        startDate,
        endDate: endDate || null
      })
    }
  }
  if (edus.length) out.education = edus

  return out
}

function stripTex(input: string): string {
  return input
    .replace(/\\textbf\{([^}]+)\}/g, "$1")
    .replace(/\\emph\{([^}]+)\}/g, "$1")
    .replace(/\\href\{[^}]+\}\{\\underline\{([^}]+)\}\}/g, "$1")
    .replace(/\\href\{[^}]+\}\{([^}]+)\}/g, "$1")
    .replace(/\\underline\{([^}]+)\}/g, "$1")
    .replace(/\\&/g, "&")
    .replace(/\\%/g, "%")
    .replace(/\\_/g, "_")
    .replace(/\\#/g, "#")
    .replace(/\\\\/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function firstUrl(text: string): string | undefined {
  const m = text.match(/href\{([^}]+)\}/)
  return m?.[1]
}

function mergeProfileFromTex(
  prev: UserProfile,
  parsed: ParsedTexResume
): UserProfile {
  return {
    personalInfo: {
      ...prev.personalInfo,
      fullName: parsed.fullName ?? prev.personalInfo.fullName,
      email: parsed.email ?? prev.personalInfo.email,
      phone: parsed.phone ?? prev.personalInfo.phone,
      linkedin: parsed.linkedin ?? prev.personalInfo.linkedin,
      github: parsed.github ?? prev.personalInfo.github,
      website: parsed.website ?? prev.personalInfo.website,
      location: prev.personalInfo.location,
      summary: parsed.summary ?? prev.personalInfo.summary
    },
    skills:
      parsed.skills && parsed.skills.length
        ? parsed.skills.map((name) => ({
            id: crypto.randomUUID(),
            name,
            yearsOfExperience: 0
          }))
        : prev.skills,
    workExperience: parsed.experience ?? prev.workExperience,
    personalProjects: parsed.projects ?? prev.personalProjects,
    education: parsed.education ?? prev.education,
    certificates: prev.certificates,
    languages: prev.languages
  }
}

export default Options
