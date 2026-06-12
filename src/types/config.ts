import type { UserProfile } from "./userProfile"

/**
 * LLM-tuning knobs surfaced in the options UI. These are advisory hints baked
 * into the user prompt — the actual sampling parameters live on the agent
 * frontmatter (model + temperature) on the opencode side.
 */
export interface LLMTuningConfig {
  /** Creativity hint, 0.1 (deterministic) – 1.5 (very creative). Default 0.7 */
  temperature: number
  /** How rigorously the match score penalises gaps */
  matchStrictness: "strict" | "balanced" | "generous"
  /** Tone hint injected into resume/cover-letter prompts */
  writingTone: "formal" | "professional" | "conversational"
  /** Which profile section the resume should lead with */
  resumeFocus: "skills" | "experience" | "balanced"
}

export const DEFAULT_LLM_TUNING: LLMTuningConfig = {
  temperature: 0.4,
  matchStrictness: "balanced",
  writingTone: "professional",
  resumeFocus: "experience"
}

/**
 * Editable prompts. The system prompt that actually drives the agent lives
 * in ~/.config/opencode/agent/resume-tailor.md. These overrides are appended
 * to the user message ("ADDITIONAL STYLE INSTRUCTIONS:") so they tweak tone
 * without competing with the structural rules.
 */
export interface CustomPrompts {
  /** Free-form additional instructions appended to every tailor request */
  additionalInstructions: string
}

export const DEFAULT_PROMPTS: CustomPrompts = {
  additionalInstructions: ""
}

/**
 * Request shape passed from the dialog to the background message handler.
 * The actual generation lives in api/tailorService.ts.
 */
export interface GenerateRequest {
  jobDescription: string
  companyName: string
  jobTitle: string
  jobUrl?: string
  model?: string
  userProfile: UserProfile
  prompts?: CustomPrompts
  llmTuning?: LLMTuningConfig
}
