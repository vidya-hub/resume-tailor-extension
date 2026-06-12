export const STORAGE_KEYS = {
  // ── OpenCode connection ───────────────────────────────────────────────
  OPENCODE_CONFIG: "opencodeConfig", // { baseUrl, username, password }
  /** Persistent session ID. Set once by the user; never auto-rotated. */
  OPENCODE_SESSION_ID: "opencodeSessionId",
  /** History of sessions the extension has ever used (for the picker UI). */
  OPENCODE_SESSION_HISTORY: "opencodeSessionHistory",

  // ── Model selection ───────────────────────────────────────────────────
  /** Default model for tailoring + cover letter (e.g. github-copilot/claude-sonnet-4.6) */
  MODEL_TAILOR: "modelTailor",
  /** Cheap/fast model for job-data extraction (e.g. github-copilot/gpt-5-mini) */
  MODEL_EXTRACT: "modelExtract",
  /** Agent name registered in ~/.config/opencode/agent/ */
  OPENCODE_AGENT: "opencodeAgent",

  // ── User data ─────────────────────────────────────────────────────────
  USER_PROFILE: "userProfile",
  CUSTOM_PROMPTS: "customPrompts",
  LLM_TUNING: "llmTuning",
  SAVED_APPLICATIONS: "savedApplications",

  // ── Tailoring defaults ────────────────────────────────────────────────
  /** "auto" | "gen-ai" | "frontend" — picks which knowledge profile the agent leans on */
  ROLE_FLAVOUR: "roleFlavour",
  /** "story" | "problem" | "mission" — default cover-letter opening style */
  COVER_LETTER_ANGLE: "coverLetterAngle",

  // ── Output folder ─────────────────────────────────────────────────────
  /** Absolute path to ~/Documents/Tailored-Resumes/ (or wherever the user picks) */
  OUTPUT_ROOT: "outputRoot",
  /** Knowledge files (about-me.md, latest-updates.md) live inside _knowledge/ here */
  KNOWLEDGE_DIR_NAME: "knowledgeDirName",

  // ── Transient job-data handoff ────────────────────────────────────────
  PENDING_JOB_DATA: "pendingJobData",

  // ── Legacy (kept so the old Drive-sync code compiles; will be removed) ─
  PROVIDER: "provider",
  OLLAMA_CONFIG: "ollamaConfig",
  LAST_SELECTED_MODEL: "lastSelectedModel",
  SYNC_CONFIG: "syncConfig"
} as const

export type StorageKey = (typeof STORAGE_KEYS)[keyof typeof STORAGE_KEYS]

/** Keys we still expose for Google Drive backup (now narrowed) */
export const SYNC_KEYS = [
  STORAGE_KEYS.USER_PROFILE,
  STORAGE_KEYS.CUSTOM_PROMPTS,
  STORAGE_KEYS.LLM_TUNING,
  STORAGE_KEYS.SAVED_APPLICATIONS
] as const

export type SyncKey = (typeof SYNC_KEYS)[number]
