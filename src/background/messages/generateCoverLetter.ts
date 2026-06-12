import type { PlasmoMessaging } from "@plasmohq/messaging"

import { OpencodeClient, parseModelString } from "~api/opencodeClient"
import { STORAGE_KEYS } from "~storage/keys"
import {
  DEFAULT_MODEL_TAILOR,
  DEFAULT_OPENCODE_AGENT,
  DEFAULT_OPENCODE_CONFIG,
  DEFAULT_OUTPUT_ROOT,
  KNOWLEDGE_DIR_NAME,
  type OpencodeConfig
} from "~types/opencode"
import type { UserProfile } from "~types/userProfile"

export type CoverLetterAngle = "story" | "problem" | "mission"

export interface GenerateCoverLetterRequest {
  companyName: string
  jobTitle: string
  jobDescription: string
  jobUrl?: string
  userProfile: UserProfile
  /** Opening style hint passed to the agent */
  angle?: CoverLetterAngle
  /** Optional name of the hiring manager (used in the greeting) */
  hiringManager?: string
  /** Extra steering text the agent will treat as additional instructions */
  extraInstructions?: string
  /** Use fire-and-forget so the side panel can stream events */
  fireAndForget?: boolean
  model?: string
}

export interface GenerateCoverLetterResponse {
  ok: boolean
  error?: string
  /** Path to the .md source (always present on success) */
  path?: string
  /** Path to the PDF export (best for portal submissions) */
  pdfPath?: string
  /** Path to the DOCX export (some portals require Word) */
  docxPath?: string
  /** Path to the plain-text export (TXT) */
  txtPath?: string
  /** When fireAndForget=false, the rendered Markdown body */
  body?: string
  /** Any non-fatal warnings the agent emitted (e.g. "DOCX export skipped") */
  warnings?: string[]
}

/**
 * Compose and send a `[TASK: cover_letter]` turn against the persistent
 * opencode session. The agent owns the actual writing — this handler just
 * assembles the structured prompt.
 *
 * On fireAndForget=true: returns immediately; the SSE stream drives the UI.
 * On fireAndForget=false: blocks until the agent replies, returns the body.
 */
const handler: PlasmoMessaging.MessageHandler<
  GenerateCoverLetterRequest,
  GenerateCoverLetterResponse
> = async (req, res) => {
  try {
    const body = req.body
    if (!body) {
      res.send({ ok: false, error: "missing request body" })
      return
    }
    if (!body.companyName?.trim() || !body.jobTitle?.trim()) {
      res.send({ ok: false, error: "company and role are required" })
      return
    }
    if (!body.jobDescription || body.jobDescription.length < 50) {
      res.send({
        ok: false,
        error: "job description too short (need ≥50 chars)"
      })
      return
    }

    const storage = await chrome.storage.local.get([
      STORAGE_KEYS.OPENCODE_CONFIG,
      STORAGE_KEYS.OPENCODE_SESSION_ID,
      STORAGE_KEYS.OPENCODE_AGENT,
      STORAGE_KEYS.MODEL_TAILOR,
      STORAGE_KEYS.OUTPUT_ROOT
    ])
    const config: OpencodeConfig =
      storage[STORAGE_KEYS.OPENCODE_CONFIG] ?? DEFAULT_OPENCODE_CONFIG
    if (!config.baseUrl) {
      res.send({ ok: false, error: "opencode server not configured" })
      return
    }
    if (!storage[STORAGE_KEYS.OPENCODE_SESSION_ID]) {
      res.send({ ok: false, error: "no persistent session set" })
      return
    }
    const agent: string =
      storage[STORAGE_KEYS.OPENCODE_AGENT] || DEFAULT_OPENCODE_AGENT
    const model: string =
      body.model ?? storage[STORAGE_KEYS.MODEL_TAILOR] ?? DEFAULT_MODEL_TAILOR
    parseModelString(model)

    const outputRoot: string =
      storage[STORAGE_KEYS.OUTPUT_ROOT] ?? DEFAULT_OUTPUT_ROOT
    const outputDir = `${outputRoot.replace(/\/+$/, "")}/${slug(body.companyName)}-${slug(body.jobTitle)}`
    const knowledgeDir = `${outputRoot.replace(/\/+$/, "")}/${KNOWLEDGE_DIR_NAME}`

    const text = buildPrompt({
      knowledgeDir,
      outputDir,
      job: {
        companyName: body.companyName,
        jobTitle: body.jobTitle,
        jobDescription: body.jobDescription,
        jobUrl: body.jobUrl
      },
      profile: body.userProfile,
      hiringManager: body.hiringManager,
      extraInstructions: body.extraInstructions
    })

    const client = new OpencodeClient(config)
    if (body.fireAndForget) {
      await client.sendMessageAsync({ text, agent, model })
      // We can't know the export paths yet — the SSE stream / next user
      // refresh will surface them. Still return the canonical .md path so
      // the UI has something to anchor.
      res.send({
        ok: true,
        path: `${outputDir}/cover_letter.md`,
        pdfPath: `${outputDir}/cover_letter.pdf`,
        docxPath: `${outputDir}/cover_letter.docx`,
        txtPath: `${outputDir}/cover_letter.txt`
      })
      return
    }
    const reply = await client.sendMessage({ text, agent, model })
    const parsed = parseEnvelope(reply)

    res.send({
      ok: true,
      path: parsed.coverLetter ?? `${outputDir}/cover_letter.md`,
      pdfPath: parsed.pdf ?? `${outputDir}/cover_letter.pdf`,
      docxPath: parsed.docx ?? `${outputDir}/cover_letter.docx`,
      txtPath: parsed.txt ?? `${outputDir}/cover_letter.txt`,
      warnings: parsed.warnings,
      body: undefined
    })
  } catch (err) {
    res.send({ ok: false, error: (err as Error).message })
  }
}

interface PromptCtx {
  knowledgeDir: string
  outputDir: string
  job: {
    companyName: string
    jobTitle: string
    jobDescription: string
    jobUrl?: string
  }
  profile: UserProfile
  hiringManager?: string
  extraInstructions?: string
}

function buildPrompt(ctx: PromptCtx): string {
  const greeting = ctx.hiringManager
    ? `Hi ${ctx.hiringManager.split(/\s+/)[0]},`
    : `Hi ${ctx.job.companyName.trim()} team,`

  return [
    "[TASK: cover_letter]",
    "",
    "[GREETING_OVERRIDE]",
    greeting,
    "",
    "[ABOUT_ME_PATH]",
    `${ctx.knowledgeDir}/about-me.md`,
    "",
    "[LATEST_UPDATES_PATH]",
    `${ctx.knowledgeDir}/latest-updates.md`,
    "",
    "[STRUCTURED_PROFILE]",
    "```json",
    JSON.stringify(ctx.profile, null, 2),
    "```",
    "",
    "[COMPANY]",
    ctx.job.companyName,
    "",
    "[ROLE]",
    ctx.job.jobTitle,
    "",
    "[JOB_DESCRIPTION]",
    ctx.job.jobDescription,
    "",
    "[OUTPUT_DIR]",
    ctx.outputDir,
    "",
    ctx.extraInstructions?.trim()
      ? `[EXTRA_INSTRUCTIONS]\n${ctx.extraInstructions.trim()}\n`
      : "",
    "Read the knowledge files first. Compose the cover letter following ALL",
    "voice rules and the chosen ANGLE in your system prompt. Write the",
    "Markdown to <OUTPUT_DIR>/cover_letter.md via the heredoc bash pattern.",
    "Then export PDF, DOCX, and TXT siblings as documented in the cover",
    "letter workflow. Use the GREETING_OVERRIDE verbatim as the first line.",
    "Reply ONLY with the final JSON envelope including ALL produced paths",
    'as keys (cover_letter, cover_letter_pdf, cover_letter_docx,',
    'cover_letter_txt). Omit a key (or set it to "") if its export failed,',
    'and include a "warnings" array describing what failed.'
  ]
    .filter(Boolean)
    .join("\n")
}

interface ParsedEnvelope {
  status?: string
  coverLetter?: string
  pdf?: string
  docx?: string
  txt?: string
  warnings?: string[]
  reason?: string
}

function parseEnvelope(reply: string): ParsedEnvelope {
  const matches = reply.match(/\{[\s\S]*?\}/g)
  if (!matches) return {}
  for (let i = matches.length - 1; i >= 0; i--) {
    try {
      const obj = JSON.parse(matches[i]) as {
        status?: string
        cover_letter?: string
        coverLetter?: string
        cover_letter_pdf?: string
        cover_letter_docx?: string
        cover_letter_txt?: string
        warnings?: string[]
        reason?: string
      }
      if (
        obj.status ||
        obj.cover_letter ||
        obj.coverLetter ||
        obj.cover_letter_pdf
      ) {
        return {
          status: obj.status,
          coverLetter: obj.cover_letter ?? obj.coverLetter,
          pdf: obj.cover_letter_pdf,
          docx: obj.cover_letter_docx,
          txt: obj.cover_letter_txt,
          warnings: Array.isArray(obj.warnings) ? obj.warnings : undefined,
          reason: obj.reason
        }
      }
    } catch {
      /* try next */
    }
  }
  return {}
}

function slug(value: string): string {
  return value
    .trim()
    .replace(/[\/\\:*?"<>|]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60)
}

export default handler
