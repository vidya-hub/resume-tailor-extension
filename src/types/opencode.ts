/**
 * Configuration for talking to a local `opencode serve` instance.
 *
 * The extension never auto-rotates the session ID. A session is reused for
 * every request until the user explicitly chooses "New session" in the
 * options page.
 */
export interface OpencodeConfig {
  /** Base URL of opencode serve, e.g. http://127.0.0.1:4096 */
  baseUrl: string
  /** HTTP Basic username — defaults to "opencode" */
  username: string
  /** HTTP Basic password — empty string disables auth */
  password: string
  /** true once the user has verified /global/health */
  enabled: boolean
}

export const DEFAULT_OPENCODE_CONFIG: OpencodeConfig = {
  baseUrl: "http://127.0.0.1:4096",
  username: "opencode",
  password: "",
  enabled: false
}

/**
 * Default model identifiers used by the extension. These are *provider/model*
 * strings as exposed by `GET /config/providers`.
 */
export const DEFAULT_MODEL_TAILOR = "github-copilot/claude-sonnet-4.6"
export const DEFAULT_MODEL_EXTRACT = "github-copilot/gpt-5-mini"

/** Agent name registered under ~/.config/opencode/agent/ */
export const DEFAULT_OPENCODE_AGENT = "resume-tailor"

/** Default output root inside the user's home directory */
export const DEFAULT_OUTPUT_ROOT = "/Users/vidyasagar/Documents/Tailored-Resumes"
export const KNOWLEDGE_DIR_NAME = "_knowledge"
export const TEMPLATE_DIR_NAME = "_template"

/** A session that the extension has previously used. Persisted in storage. */
export interface OpencodeSessionRef {
  /** opencode session id, e.g. "ses_..." */
  id: string
  /** Human-readable label (e.g. "Resume - primary") */
  title: string
  /** ISO timestamp when first used */
  createdAt: string
  /** ISO timestamp of the most recent message */
  lastUsedAt: string
}

// ─── Tailoring presets ─────────────────────────────────────────────────

/**
 * Which knowledge-file persona the agent should lean on. `auto` lets the
 * agent decide by scanning the JD for frontend vs Gen-AI signals.
 */
export type RoleFlavour = "auto" | "gen-ai" | "frontend"
export const DEFAULT_ROLE_FLAVOUR: RoleFlavour = "auto"

/** Opening hook style for cover letters. */
export type CoverLetterAngle = "story" | "problem" | "mission"
export const DEFAULT_COVER_LETTER_ANGLE: CoverLetterAngle = "story"
