import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  buildHumanizerSystemPrompt,
  normalizeHumanText,
  normalizeSentenceCaseHeading,
} from '../prompts/humanizerPrompt.ts';
import type {
  DiagramKind,
  DocumentBlueprint,
  DocumentOutlinePlan,
  DocumentSection,
  DocumentTheme,
  GenerateDocumentRequest,
  PlannedChapter,
  TargetAudience,
  WritingTone,
} from '../types/document.ts';

const PRIMARY_MODEL = 'gemini-4-hydrogen';
const MODEL_CHAIN = [
  'gemini-4-hydrogen',
  'gemini-2.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
] as const;

let cachedClient: GoogleGenAI | null = null;
const modelCooldownUntil = new Map<string, number>();
const dailyExhaustedModels = new Set<string>();
let lastApiCallAt = 0;
let lastSuccessfulModel: string | undefined;

export function getLastSuccessfulModel(): string | undefined {
  return lastSuccessfulModel;
}

function resolveServerGeminiKey(): string | undefined {
  const raw = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;
  if (!raw) return undefined;
  const cleaned = raw.trim().replace(/^["']|["']$/g, '');
  if (!cleaned || cleaned === 'MY_GEMINI_API_KEY') {
    return undefined;
  }
  return cleaned;
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = resolveServerGeminiKey();
  if (!apiKey) {
    const isVercel = process.env.VERCEL === '1';
    throw new GeminiServiceError(
      isVercel
        ? 'GEMINI_API_KEY is not set on Vercel. Add GEMINI_API_KEY in Vercel Project Settings → Environment Variables, then click Redeploy.'
        : 'GEMINI_API_KEY is not configured. Add your Gemini API key in Settings > Secrets and restart the server.',
      400,
      'MISSING_API_KEY'
    );
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedClient;
}

export class GeminiServiceError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode = 500, code = 'GEMINI_ERROR') {
    super(message);
    this.name = 'GeminiServiceError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function extractReadableUpstreamMessage(err: unknown): {
  rawMessage: string;
  parsedMessage: string;
  statusCode?: number;
  statusText?: string;
} {
  const rawMessage = err instanceof Error ? err.message : String(err);
  let parsedMessage = rawMessage;
  let statusCode: number | undefined;
  let statusText: string | undefined;

  const jsonStart = rawMessage.indexOf('{');
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(rawMessage.slice(jsonStart)) as {
        error?: { code?: number; message?: string; status?: string };
        message?: string;
      };
      if (parsed.error) {
        statusCode = typeof parsed.error.code === 'number' ? parsed.error.code : undefined;
        statusText = typeof parsed.error.status === 'string' ? parsed.error.status : undefined;
        if (typeof parsed.error.message === 'string' && parsed.error.message.trim()) {
          parsedMessage = parsed.error.message.trim();
        }
      } else if (typeof parsed.message === 'string' && parsed.message.trim()) {
        parsedMessage = parsed.message.trim();
      }
    } catch {
      // Keep rawMessage
    }
  }

  return { rawMessage, parsedMessage, statusCode, statusText };
}

function extractRetryDelayMs(err: unknown): number | null {
  const raw = err instanceof Error ? err.message : String(err);
  const retryDelayMatch = raw.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (retryDelayMatch) {
    const secs = Number(retryDelayMatch[1]);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.min(25_000, Math.max(2_500, Math.ceil(secs * 1000)));
    }
  }
  const textMatch = raw.match(/retry in\s+(\d+(?:\.\d+)?)\s*s/i);
  if (textMatch) {
    const secs = Number(textMatch[1]);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.min(25_000, Math.max(2_500, Math.ceil(secs * 1000)));
    }
  }
  return null;
}

function isNonRetryableAuthError(err: unknown): boolean {
  if (err instanceof GeminiServiceError) {
    return err.statusCode === 400 || err.statusCode === 401 || err.statusCode === 403;
  }
  const { rawMessage, statusCode, statusText } = extractReadableUpstreamMessage(err);
  const lower = `${rawMessage} ${statusText ?? ''}`.toLowerCase();
  return (
    statusCode === 400 ||
    statusCode === 401 ||
    statusCode === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('permission_denied') ||
    lower.includes('missing_api_key')
  );
}

function isRateLimitError(err: unknown): boolean {
  if (err instanceof GeminiServiceError) return err.statusCode === 429;
  const { rawMessage, statusCode, statusText } = extractReadableUpstreamMessage(err);
  const lower = `${rawMessage} ${statusText ?? ''}`.toLowerCase();
  return (
    statusCode === 429 ||
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('rate limit') ||
    lower.includes('quota')
  );
}

function isDailyQuotaExhausted(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err);
  if (/perday/i.test(raw) || /requests per day/i.test(raw)) {
    return true;
  }
  const retryDelayMatch = raw.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (retryDelayMatch && Number(retryDelayMatch[1]) >= 300) {
    return true;
  }
  return false;
}

function isTransientError(err: unknown): boolean {
  if (isNonRetryableAuthError(err)) return false;
  if (isRateLimitError(err)) return true;

  if (err instanceof GeminiServiceError) {
    return [408, 500, 502, 503, 504].includes(err.statusCode);
  }

  const { rawMessage, statusCode, statusText } = extractReadableUpstreamMessage(err);
  if (statusCode && [408, 500, 502, 503, 504].includes(statusCode)) {
    return true;
  }
  const lower = `${rawMessage} ${statusText ?? ''}`.toLowerCase();
  return (
    lower.includes('503') ||
    lower.includes('500') ||
    lower.includes('502') ||
    lower.includes('504') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('overloaded') ||
    lower.includes('deadline_exceeded') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('fetch failed') ||
    lower.includes('socket')
  );
}

function mapUpstreamError(err: unknown): GeminiServiceError {
  if (err instanceof GeminiServiceError) return err;

  const { rawMessage, parsedMessage, statusCode, statusText } = extractReadableUpstreamMessage(err);
  const lower = `${rawMessage} ${statusText ?? ''}`.toLowerCase();

  const secretLocation =
    process.env.VERCEL === '1'
      ? 'Vercel Project Settings → Environment Variables (and redeploy)'
      : 'Settings > Secrets';

  if (lower.includes('api_key_invalid') || lower.includes('api key not valid') || statusCode === 400) {
    return new GeminiServiceError(
      `The Gemini API key appears invalid. Please verify GEMINI_API_KEY in ${secretLocation}.`,
      400,
      'API_KEY_INVALID'
    );
  }
  if (lower.includes('permission_denied') || statusCode === 403) {
    return new GeminiServiceError(
      `Permission denied by Gemini API. Check your GEMINI_API_KEY permissions in ${secretLocation}.`,
      403,
      'PERMISSION_DENIED'
    );
  }
  if (isRateLimitError(err)) {
    return new GeminiServiceError(
      'Gemini API rate limit reached. Wait ~20 seconds and click Try Again.',
      429,
      'RESOURCE_EXHAUSTED'
    );
  }
  if (statusCode === 503 || lower.includes('unavailable') || lower.includes('high demand')) {
    return new GeminiServiceError(
      'Gemini models are temporarily experiencing high demand. Please wait a few seconds and click Try Again.',
      503,
      'SERVICE_UNAVAILABLE'
    );
  }
  if (lower.includes('not_found') || statusCode === 404) {
    return new GeminiServiceError(
      'The configured Gemini model is currently unavailable.',
      404,
      'MODEL_NOT_FOUND'
    );
  }

  return new GeminiServiceError(
    parsedMessage || 'AI generation failed due to an unexpected upstream error.',
    502,
    'UPSTREAM_ERROR'
  );
}

async function paceApiCalls(): Promise<void> {
  const minGapMs = process.env.VERCEL === '1' ? 500 : 1000;
  const elapsed = Date.now() - lastApiCallAt;
  if (elapsed < minGapMs) {
    await new Promise((resolve) => setTimeout(resolve, minGapMs - elapsed));
  }
  lastApiCallAt = Date.now();
}

function getOrderedCandidates(preferredModel?: string): string[] {
  const now = Date.now();
  const ready: string[] = [];
  const cooling: string[] = [];
  const exhausted: string[] = [];

  for (const model of MODEL_CHAIN) {
    if (dailyExhaustedModels.has(model)) {
      const until = modelCooldownUntil.get(model) ?? 0;
      if (now < until) {
        exhausted.push(model);
        continue;
      }
      dailyExhaustedModels.delete(model);
    }
    const until = modelCooldownUntil.get(model) ?? 0;
    if (now >= until) {
      ready.push(model);
    } else {
      cooling.push(model);
    }
  }

  const ordered = [...ready, ...cooling, ...exhausted];
  if (
    preferredModel &&
    (MODEL_CHAIN as readonly string[]).includes(preferredModel) &&
    ready.includes(preferredModel)
  ) {
    return [preferredModel, ...ordered.filter((m) => m !== preferredModel)];
  }
  return ordered;
}

function markModelCooldown(modelName: string, durationMs: number): void {
  modelCooldownUntil.set(modelName, Date.now() + durationMs);
}

async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number, modelName: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new GeminiServiceError(
              `Model ${modelName} timed out after ${Math.round(timeoutMs / 1000)}s.`,
              504,
              'UPSTREAM_TIMEOUT'
            )
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function withModelFallbackAndRetry<T>(
  operation: (modelName: string) => Promise<T>,
  onStatusUpdate?: (message: string) => void,
  preferredModel?: string
): Promise<T> {
  let lastError: unknown;
  const isServerless = process.env.VERCEL === '1';
  const callTimeoutMs = isServerless ? 24_000 : 32_000;
  const maxRounds = 2;

  for (let round = 1; round <= maxRounds; round++) {
    const candidates = getOrderedCandidates(preferredModel).filter(
      (m) => round === 1 || !dailyExhaustedModels.has(m)
    );
    const activePool = candidates.length > 0 ? candidates : [...MODEL_CHAIN];
    let sawTransientInRound = false;

    for (let mIdx = 0; mIdx < activePool.length; mIdx++) {
      const modelName = activePool[mIdx];
      try {
        await paceApiCalls();
        const result = await runWithTimeout(operation(modelName), callTimeoutMs, modelName);
        lastSuccessfulModel = modelName;
        return result;
      } catch (err) {
        lastError = err;

        if (isNonRetryableAuthError(err)) {
          throw mapUpstreamError(err);
        }

        const rateLimited = isRateLimitError(err);
        const dailyExhausted = rateLimited && isDailyQuotaExhausted(err);
        const transient = isTransientError(err);

        if (dailyExhausted) {
          dailyExhaustedModels.add(modelName);
          markModelCooldown(modelName, 30 * 60_000);
        } else if (rateLimited) {
          markModelCooldown(modelName, 90_000);
          sawTransientInRound = true;
        } else if (transient) {
          // Keep transient 503 cooldown brief so healthy models recover on the next pass
          markModelCooldown(modelName, 10_000);
          sawTransientInRound = true;
        }

        if (!rateLimited && !transient) {
          // Non-transient error (e.g., malformed JSON once): try next candidate without long wait
          if (mIdx < activePool.length - 1) {
            onStatusUpdate?.(`Retrying step with ${activePool[mIdx + 1]}...`);
            continue;
          }
          break;
        }

        const nextModel = activePool[mIdx + 1];
        if (nextModel) {
          onStatusUpdate?.(
            rateLimited
              ? `Quota reached on ${modelName}; switching to ${nextModel}...`
              : `${modelName} is busy; switching to ${nextModel}...`
          );
        }
      }
    }

    if (!sawTransientInRound || round === maxRounds) {
      break;
    }

    const roundWaitMs = isServerless ? 1_200 : 2_000;
    onStatusUpdate?.('Models experiencing brief traffic spike; retrying healthy backups...');
    await new Promise((resolve) => setTimeout(resolve, roundWaitMs));
  }

  throw mapUpstreamError(lastError);
}

function safeJsonParse<T>(raw: string | undefined, context: string): T {
  if (!raw || !raw.trim()) {
    throw new GeminiServiceError(`Empty JSON response received during ${context}.`, 502, 'EMPTY_RESPONSE');
  }
  const cleaned = raw
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    throw new GeminiServiceError(`Malformed structured output during ${context}.`, 502, 'INVALID_JSON');
  }
}

export interface PageBudgetPlan {
  targetPages: number;
  bodyPages: number;
  sectionCount: number;
  diagramCount: number;
  totalBodyWords: number;
  wordsPerSection: number;
  paragraphsPerSection: number;
}

export function computePageBudget(targetPages: number, includeDiagrams: boolean): PageBudgetPlan {
  const clampedPages = Math.min(15, Math.max(2, Math.round(targetPages)));
  const bodyPages = clampedPages - 1;

  // Roughly 1 relevant image per 1 to 2 pages (multi-image engine)
  const diagramCount = !includeDiagrams
    ? 0
    : clampedPages === 2
    ? 1
    : Math.min(6, Math.max(1, Math.round(bodyPages * 0.55)));

  // Section count matches body pages so each body page covers 1 focused section without congestion
  const sectionCount =
    clampedPages === 2
      ? 2
      : clampedPages === 3
      ? 2
      : Math.min(10, Math.max(3, bodyPages));

  // Pacing calibrated for ~350-420 words per clean body page, reduced by ~120 words per diagram
  const rawWordTarget = Math.max(220, bodyPages * 350 - diagramCount * 120);
  const wordsPerSection = Math.max(90, Math.round(rawWordTarget / sectionCount));
  const paragraphsPerSection = wordsPerSection < 140 ? 2 : wordsPerSection < 260 ? 3 : 4;

  return {
    targetPages: clampedPages,
    bodyPages,
    sectionCount,
    diagramCount,
    totalBodyWords: rawWordTarget,
    wordsPerSection,
    paragraphsPerSection,
  };
}

const BLUEPRINT_DESCRIPTIONS: Record<DocumentBlueprint, string> = {
  'technical-proposal': 'Technical architecture proposal with system design, failure modes, implementation plan, and operational costs.',
  'research-paper': 'Structured analytical study with methodology, empirical observations, trade-off evaluation, and conclusions.',
  'product-strategy': 'Product & go-to-market plan covering user workflow, differentiation, rollout phases, and unit economics.',
  'case-study': 'Deep operational case study detailing baseline problem, interventions, measurable outcomes, and lessons learned.',
  'executive-whitepaper': 'Decision-ready whitepaper analyzing market mechanics, system requirements, risk governance, and execution roadmap.',
};

export interface DraftedDocumentBundle {
  title: string;
  subtitle: string;
  executiveSummary: string;
  coverVisualConcept: string;
  chapters: PlannedChapter[];
  sections: Array<{ heading: string; paragraphs: string[] }>;
}

function normalizeDiagramAssignment(
  chapters: Array<{
    heading: string;
    focusPoints?: string[];
    includeDiagram?: boolean;
    diagramKind?: string;
    diagramBrief?: string;
    diagramCaption?: string;
  }>,
  budget: PageBudgetPlan
): PlannedChapter[] {
  let assignedDiagrams = 0;
  return chapters.slice(0, budget.sectionCount).map((ch, idx) => {
    const canPlace =
      budget.diagramCount > 0 &&
      assignedDiagrams < budget.diagramCount &&
      (ch.includeDiagram || (idx > 0 && idx < chapters.length - 1));

    if (ch.includeDiagram && assignedDiagrams < budget.diagramCount) {
      assignedDiagrams++;
      return {
        heading: normalizeSentenceCaseHeading(ch.heading),
        focusPoints: Array.isArray(ch.focusPoints) ? ch.focusPoints : [],
        includeDiagram: true,
        diagramKind: (['architecture', 'flowchart', 'timeline', 'comparison', 'data-chart'].includes(
          String(ch.diagramKind)
        )
          ? ch.diagramKind
          : 'architecture') as DiagramKind,
        diagramBrief: ch.diagramBrief || `Visual diagram illustrating ${ch.heading}`,
        diagramCaption: ch.diagramCaption || ch.heading,
      };
    }

    if (canPlace && chapters.length - idx <= budget.diagramCount - assignedDiagrams) {
      assignedDiagrams++;
      return {
        heading: normalizeSentenceCaseHeading(ch.heading),
        focusPoints: Array.isArray(ch.focusPoints) ? ch.focusPoints : [],
        includeDiagram: true,
        diagramKind: 'flowchart',
        diagramBrief: `Process flow illustrating ${ch.heading}`,
        diagramCaption: ch.heading,
      };
    }

    return {
      heading: normalizeSentenceCaseHeading(ch.heading),
      focusPoints: Array.isArray(ch.focusPoints) ? ch.focusPoints : [],
      includeDiagram: false,
    };
  });
}

/**
 * Generates the outline and full draft.
 * Uses 1 single API call for <= 8 pages to preserve RPM quota,
 * and 1 outline + up to 2 chapter batches for 9-15 pages.
 */
export async function draftDocumentComplete(
  req: GenerateDocumentRequest,
  budget: PageBudgetPlan,
  onStatusUpdate?: (message: string) => void,
  preferredModel?: string
): Promise<DraftedDocumentBundle> {
  const ai = getGeminiClient();

  if (budget.targetPages <= 8) {
    onStatusUpdate?.(
      `Drafting ${budget.sectionCount}-chapter manuscript for ~${budget.targetPages} pages...`
    );

    return withModelFallbackAndRetry(
      async (modelName) => {
        const response = await ai.models.generateContent({
          model: modelName,
          contents: [
            `Project Title: ${req.title}`,
            `Document Blueprint: ${req.blueprint} (${BLUEPRINT_DESCRIPTIONS[req.blueprint]})`,
            `Target Tone: ${req.tone}`,
            `Target Audience: ${req.audience}`,
            req.submittedBy ? `Submitted By: ${req.submittedBy}` : '',
            req.submittedTo ? `Submitted To: ${req.submittedTo}` : '',
            req.subject ? `Subject: ${req.subject}` : '',
            req.classGrade ? `Class / Grade: ${req.classGrade}` : '',
            req.rollNumber ? `Roll No. / ID: ${req.rollNumber}` : '',
            req.submissionDate ? `Date: ${req.submissionDate}` : '',
            `Target Length: EXACTLY ${budget.targetPages} total pages (${budget.sectionCount} chapters, ${budget.paragraphsPerSection} paragraphs per chapter, ~${budget.wordsPerSection} words per chapter).`,
            `Multi-Visual Figures: Mark ${budget.diagramCount} chapter(s) with includeDiagram: true. For each figure specify diagramKind ('architecture' | 'flowchart' | 'timeline' | 'comparison' | 'data-chart'), descriptive diagramBrief specifying layout and labels, and diagramCaption.`,
            req.customInstructions ? `Custom User Focus / Constraints: ${req.customInstructions}` : '',
            '',
            'Core Project Description:',
            req.description,
            '',
            `Architectural layout requirements:`,
            `- Paragraph Limit: Keep every paragraph strictly to 3-4 lines maximum. Never write walls of text.`,
            `- Visual Variety: Emphasize key principles with structured takeaways, numbered flows, and analytical comparisons.`,
            `- Perfect Density: Produce ${budget.sectionCount} chapters calibrated for ~${budget.wordsPerSection} words per chapter so pages are neither congested nor empty.`,
          ]
            .filter(Boolean)
            .join('\n'),
          config: {
            ...(modelName === PRIMARY_MODEL
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
            systemInstruction:
              'You are an expert Academic Assignment & Document Architect. Produce visually balanced, richly detailed, and strictly formatted publications. Keep paragraphs strictly to 3-4 lines max without markdown bullets, bold markers, or emojis in plain text outputs.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                subtitle: { type: Type.STRING },
                executiveSummary: { type: Type.STRING },
                coverVisualConcept: { type: Type.STRING },
                sections: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      heading: { type: Type.STRING },
                      paragraphs: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                      },
                      includeDiagram: { type: Type.BOOLEAN },
                      diagramKind: { type: Type.STRING },
                      diagramBrief: { type: Type.STRING },
                      diagramCaption: { type: Type.STRING },
                    },
                    required: ['heading', 'paragraphs', 'includeDiagram'],
                  },
                },
              },
              required: ['title', 'subtitle', 'executiveSummary', 'coverVisualConcept', 'sections'],
            },
          },
        });

        const parsed = safeJsonParse<{
          title: string;
          subtitle: string;
          executiveSummary: string;
          coverVisualConcept: string;
          sections: Array<{
            heading: string;
            paragraphs: string[];
            includeDiagram: boolean;
            diagramKind?: string;
            diagramBrief?: string;
            diagramCaption?: string;
          }>;
        }>(response.text, 'unified drafting');

        if (!Array.isArray(parsed.sections) || parsed.sections.length === 0) {
          throw new GeminiServiceError('Drafting returned zero chapters.', 502, 'EMPTY_SECTIONS');
        }

        const validSections = parsed.sections.filter(
          (s) => s && typeof s.heading === 'string' && Array.isArray(s.paragraphs) && s.paragraphs.length > 0
        );
        const chapters = normalizeDiagramAssignment(validSections, budget);

        return {
          title: (parsed.title || req.title).trim(),
          subtitle: (parsed.subtitle || '').trim(),
          executiveSummary: (parsed.executiveSummary || '').trim(),
          coverVisualConcept: (parsed.coverVisualConcept || req.title).trim(),
          chapters,
          sections: validSections.slice(0, budget.sectionCount).map((s, idx) => ({
            heading: chapters[idx]?.heading ?? normalizeSentenceCaseHeading(s.heading),
            paragraphs: s.paragraphs,
          })),
        };
      },
      onStatusUpdate,
      preferredModel
    );
  }

  // Long-form path (9-15 pages): Outline + batched chapter drafting
  onStatusUpdate?.(`Planning ${budget.sectionCount}-chapter outline for ${budget.targetPages} pages...`);
  const plan = await planDocumentOutline(req, budget, onStatusUpdate, preferredModel);

  const batchSize = 6;
  const draftedSections: Array<{ heading: string; paragraphs: string[] }> = [];
  const totalBatches = Math.ceil(plan.chapters.length / batchSize);

  for (let i = 0; i < plan.chapters.length; i += batchSize) {
    const batchIdx = Math.floor(i / batchSize) + 1;
    onStatusUpdate?.(`Drafting chapter batch ${batchIdx} of ${totalBatches}...`);
    const batch = plan.chapters.slice(i, i + batchSize);
    const drafted = await draftChapterBatch(req, plan, batch, budget, onStatusUpdate, preferredModel);
    draftedSections.push(...drafted);
  }

  return {
    title: plan.title,
    subtitle: plan.subtitle,
    executiveSummary: plan.executiveSummary,
    coverVisualConcept: plan.coverVisualConcept,
    chapters: plan.chapters,
    sections: draftedSections,
  };
}

export async function planDocumentOutline(
  req: GenerateDocumentRequest,
  budget: PageBudgetPlan,
  onStatusUpdate?: (message: string) => void,
  preferredModel?: string
): Promise<DocumentOutlinePlan> {
  const ai = getGeminiClient();

  return withModelFallbackAndRetry(async (modelName) => {
    const response = await ai.models.generateContent({
      model: modelName,
      contents: [
        `Project Title: ${req.title}`,
        `Document Blueprint: ${req.blueprint} (${BLUEPRINT_DESCRIPTIONS[req.blueprint]})`,
        `Target Tone: ${req.tone}`,
        `Target Audience: ${req.audience}`,
        req.submittedBy ? `Submitted By: ${req.submittedBy}` : '',
        req.submittedTo ? `Submitted To: ${req.submittedTo}` : '',
        req.subject ? `Subject: ${req.subject}` : '',
        req.classGrade ? `Class / Grade: ${req.classGrade}` : '',
        req.rollNumber ? `Roll No. / ID: ${req.rollNumber}` : '',
        req.submissionDate ? `Date: ${req.submissionDate}` : '',
        `Target Length: EXACTLY ${budget.targetPages} total pages (${budget.sectionCount} chapters, ~${budget.totalBodyWords} body words).`,
        `Multi-Visual Figures: Mark exactly ${budget.diagramCount} distinct chapters across the document with includeDiagram: true (roughly 1 figure per 1.5-2 pages).`,
        req.customInstructions ? `Custom User Focus / Constraints: ${req.customInstructions}` : '',
        '',
        'Core Project Description:',
        req.description,
        '',
        `Design a sharp, non-repetitive ${budget.sectionCount}-chapter outline tailored strictly to this project.`,
        `Calibrate chapter pacing for exact ${budget.targetPages} pages. Every chapter must maintain 3-4 line paragraph limits.`,
      ]
        .filter(Boolean)
        .join('\n'),
      config: {
        ...(modelName === PRIMARY_MODEL
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {}),
        systemInstruction:
          'You are an expert Academic Assignment & Document Architect. Produce a precise JSON outline with exact chapter count, concrete chapter focus points, and detailed diagram briefs.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            subtitle: { type: Type.STRING },
            executiveSummary: { type: Type.STRING },
            coverVisualConcept: { type: Type.STRING },
            chapters: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  heading: { type: Type.STRING },
                  focusPoints: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  includeDiagram: { type: Type.BOOLEAN },
                  diagramKind: { type: Type.STRING },
                  diagramBrief: { type: Type.STRING },
                  diagramCaption: { type: Type.STRING },
                },
                required: ['heading', 'focusPoints', 'includeDiagram'],
              },
            },
          },
          required: ['title', 'subtitle', 'executiveSummary', 'coverVisualConcept', 'chapters'],
        },
      },
    });

    const parsed = safeJsonParse<DocumentOutlinePlan>(response.text, 'outline planning');
    if (!Array.isArray(parsed.chapters) || parsed.chapters.length === 0) {
      throw new GeminiServiceError('Outline planning produced zero chapters.', 502, 'EMPTY_OUTLINE');
    }

    return {
      title: (parsed.title || req.title).trim(),
      subtitle: (parsed.subtitle || '').trim(),
      executiveSummary: (parsed.executiveSummary || '').trim(),
      coverVisualConcept: (parsed.coverVisualConcept || req.title).trim(),
      chapters: normalizeDiagramAssignment(parsed.chapters, budget),
    };
  }, onStatusUpdate, preferredModel);
}

export async function draftChapterBatch(
  req: GenerateDocumentRequest,
  plan: DocumentOutlinePlan,
  batch: PlannedChapter[],
  budget: PageBudgetPlan,
  onStatusUpdate?: (message: string) => void,
  preferredModel?: string
): Promise<Array<{ heading: string; paragraphs: string[] }>> {
  const ai = getGeminiClient();

  return withModelFallbackAndRetry(async (modelName) => {
    const response = await ai.models.generateContent({
      model: modelName,
      contents: [
        `Document Title: ${plan.title}`,
        `Blueprint: ${req.blueprint} | Tone: ${req.tone} | Audience: ${req.audience}`,
        `Core Project Context: ${req.description}`,
        req.customInstructions ? `Additional User Instructions: ${req.customInstructions}` : '',
        '',
        `Write ONLY the following ${batch.length} chapter(s) in full depth.`,
        `Each chapter must contain ${budget.paragraphsPerSection} substantive paragraphs totaling roughly ${budget.wordsPerSection} words per chapter.`,
        '',
        JSON.stringify(
          batch.map((c) => ({
            heading: c.heading,
            focusPoints: c.focusPoints,
            hasFigureInSection: c.includeDiagram ? c.diagramCaption : undefined,
          }))
        ),
      ]
        .filter(Boolean)
        .join('\n'),
      config: {
        ...(modelName === PRIMARY_MODEL
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {}),
        systemInstruction:
          'You are a domain specialist drafting chapters for a multi-page publication. Write clean prose paragraphs without markdown bullets, bold markers, or emojis.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            sections: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  heading: { type: Type.STRING },
                  paragraphs: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                },
                required: ['heading', 'paragraphs'],
              },
            },
          },
          required: ['sections'],
        },
      },
    });

    const parsed = safeJsonParse<{ sections: Array<{ heading: string; paragraphs: string[] }> }>(
      response.text,
      'chapter drafting'
    );
    if (!Array.isArray(parsed.sections) || parsed.sections.length === 0) {
      throw new GeminiServiceError('Chapter batch returned no sections.', 502, 'EMPTY_BATCH');
    }
    return parsed.sections;
  }, onStatusUpdate, preferredModel);
}

export async function humanizeDocumentBatched(
  subtitle: string,
  executiveSummary: string,
  sections: Array<{ heading: string; paragraphs: string[] }>,
  tone: WritingTone,
  audience: TargetAudience,
  onStatusUpdate?: (message: string) => void,
  preferredModel?: string
): Promise<{
  subtitle: string;
  executiveSummary: string;
  sections: DocumentSection[];
  changesSummary: string[];
}> {
  const ai = getGeminiClient();
  const systemPrompt = buildHumanizerSystemPrompt(tone, audience);

  // Batch up to 8 chapters in 1 single API call to preserve RPM quota
  const chunkSize = 8;
  const batches: Array<Array<{ heading: string; paragraphs: string[] }>> = [];
  for (let i = 0; i < sections.length; i += chunkSize) {
    batches.push(sections.slice(i, i + chunkSize));
  }

  const batchResults: Array<{
    subtitle?: string;
    executiveSummary?: string;
    sections: Array<{ heading: string; paragraphs: string[] }>;
    changesSummary: string[];
  }> = [];

  for (let batchIdx = 0; batchIdx < batches.length; batchIdx++) {
    const batch = batches[batchIdx];
    if (batches.length > 1) {
      onStatusUpdate?.(`Humanizing batch ${batchIdx + 1} of ${batches.length}...`);
    }
    const res = await withModelFallbackAndRetry(async (modelName) => {
      const includeMeta = batchIdx === 0;
      const response = await ai.models.generateContent({
        model: modelName,
        contents: [
          'Rewrite and humanize these document sections so they read completely naturally and score under 10% on AI writing detectors.',
          'Preserve every concrete fact, mechanism, number, and project detail, and keep roughly the same total word count.',
          'Aggressively vary sentence lengths (mix 5-word observations with 20-word explanations). Eliminate every banned AI word, trailing -ing clause, em dash, rule-of-three triplet, and formulaic transition.',
          '',
          JSON.stringify({
            ...(includeMeta ? { subtitle, executiveSummary } : {}),
            sections: batch,
          }),
        ].join('\n'),
        config: {
          ...(modelName === PRIMARY_MODEL
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {}),
          systemInstruction: systemPrompt,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              ...(includeMeta
                ? {
                    subtitle: { type: Type.STRING },
                    executiveSummary: { type: Type.STRING },
                  }
                : {}),
              sections: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    heading: { type: Type.STRING },
                    paragraphs: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                  },
                  required: ['heading', 'paragraphs'],
                },
              },
              changesSummary: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: ['sections', 'changesSummary'],
          },
        },
      });

      return safeJsonParse<{
        subtitle?: string;
        executiveSummary?: string;
        sections: Array<{ heading: string; paragraphs: string[] }>;
        changesSummary: string[];
      }>(response.text, 'humanization');
    }, onStatusUpdate, preferredModel);

    batchResults.push(res);
  }

  const finalSubtitle = normalizeHumanText(batchResults[0]?.subtitle || subtitle);
  const finalSummary = normalizeHumanText(batchResults[0]?.executiveSummary || executiveSummary);

  const mergedSections: DocumentSection[] = batchResults
    .flatMap((res) => res.sections ?? [])
    .map((sec) => ({
      heading: normalizeSentenceCaseHeading(sec.heading),
      paragraphs: (sec.paragraphs ?? [])
        .map((p) => normalizeHumanText(p))
        .filter(Boolean),
    }))
    .filter((s) => s.paragraphs.length > 0);

  const collectedChanges = new Set<string>();
  for (const res of batchResults) {
    for (const note of res.changesSummary ?? []) {
      const cleanNote = normalizeHumanText(note);
      if (cleanNote) collectedChanges.add(cleanNote);
    }
  }

  return {
    subtitle: finalSubtitle,
    executiveSummary: finalSummary,
    sections: mergedSections,
    changesSummary: Array.from(collectedChanges).slice(0, 6),
  };
}

export async function humanizeRawText(
  text: string,
  tone: WritingTone = 'direct-editorial',
  audience: TargetAudience = 'practitioners'
): Promise<{
  humanizedText: string;
  changesSummary: string[];
}> {
  const ai = getGeminiClient();

  return withModelFallbackAndRetry(async (modelName) => {
    const response = await ai.models.generateContent({
      model: modelName,
      contents: [
        'Rewrite and humanize the following text completely so it reads like a human author with varied sentence rhythm and zero AI tells:',
        '',
        text,
      ].join('\n'),
      config: {
        ...(modelName === PRIMARY_MODEL
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {}),
        systemInstruction: buildHumanizerSystemPrompt(tone, audience),
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            humanizedText: { type: Type.STRING },
            changesSummary: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
          },
          required: ['humanizedText', 'changesSummary'],
        },
      },
    });

    const parsed = safeJsonParse<{ humanizedText: string; changesSummary: string[] }>(
      response.text,
      'text humanization'
    );

    return {
      humanizedText: normalizeHumanText(parsed.humanizedText || text),
      changesSummary: (parsed.changesSummary ?? []).map((c) => normalizeHumanText(c)).filter(Boolean),
    };
  });
}

const THEME_PALETTES: Record<DocumentTheme, { primary: string; accent: string; bg: string; muted: string }> = {
  editorial: { primary: '#0F172A', accent: '#2563EB', bg: '#F8FAFC', muted: '#64748B' },
  swiss: { primary: '#18181B', accent: '#DC2626', bg: '#FAFAFA', muted: '#71717A' },
  monograph: { primary: '#1E293B', accent: '#0F766E', bg: '#F8FAFC', muted: '#475569' },
};

export interface VisualArtworkBundle {
  coverSvg?: string;
  diagrams: Array<{ sectionIndex: number; svg: string }>;
}

/**
 * Generates both the cover illustration SVG (if needed) and all inline chapter diagram SVGs
 * in ONE single structured API call to prevent RPM rate-limit exhaustion.
 */
export async function generateCoverAndDiagramsInSingleCall(params: {
  title: string;
  visualConcept: string;
  theme: DocumentTheme;
  needCoverSvg: boolean;
  diagramRequests: Array<{
    sectionIndex: number;
    heading: string;
    kind: DiagramKind;
    brief: string;
  }>;
  onStatusUpdate?: (message: string) => void;
  preferredModel?: string;
}): Promise<VisualArtworkBundle> {
  if (!params.needCoverSvg && params.diagramRequests.length === 0) {
    return { diagrams: [] };
  }

  const ai = getGeminiClient();
  const palette = THEME_PALETTES[params.theme];

  return withModelFallbackAndRetry(
    async (modelName) => {
      const promptLines = [
        `Publication Title: "${params.title}"`,
        `Palette: ink ${palette.primary}, accent ${palette.accent}, paper ${palette.bg}, muted ${palette.muted}.`,
        '',
      ];

      if (params.needCoverSvg) {
        promptLines.push(
          '1) coverSvg:',
          `- Visual concept: ${params.visualConcept}`,
          '- Standalone SVG with viewBox="0 0 1200 720" width="1200" height="720" xmlns="http://www.w3.org/2000/svg".',
          '- ZERO <text>, <tspan>, <script>, <foreignObject>, or <image> tags. Use layered geometric shapes, curves, and gradients.',
          ''
        );
      }

      if (params.diagramRequests.length > 0) {
        promptLines.push(
          '2) diagrams (one entry per requested sectionIndex):',
          '- Each diagram must be standalone SVG with viewBox="0 0 1120 560" width="1120" height="560" xmlns="http://www.w3.org/2000/svg".',
          '- Start with <rect width="1120" height="560" fill="#FFFFFF"/>, use crisp rounded boxes (rx="8"), connectors, or chart bars inside x: 40..1080 and y: 40..520.',
          '- Every <text> label must use font-family="Liberation Sans, DejaVu Sans, sans-serif" with short 2-5 word labels.',
          '- ZERO <script>, <foreignObject>, or <image> tags.',
          JSON.stringify(params.diagramRequests)
        );
      }

      const response = await ai.models.generateContent({
        model: modelName,
        contents: promptLines.join('\n'),
        config: {
          ...(modelName === PRIMARY_MODEL
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : {}),
          systemInstruction:
            'You are an editorial illustrator and information designer returning clean standalone SVG strings inside JSON.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              ...(params.needCoverSvg
                ? {
                    coverSvg: {
                      type: Type.STRING,
                      description: 'Valid standalone <svg ...>...</svg> string for the cover.',
                    },
                  }
                : {}),
              diagrams: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    sectionIndex: { type: Type.INTEGER },
                    svg: { type: Type.STRING },
                  },
                  required: ['sectionIndex', 'svg'],
                },
              },
            },
            required: params.needCoverSvg ? ['coverSvg', 'diagrams'] : ['diagrams'],
          },
        },
      });

      const parsed = safeJsonParse<VisualArtworkBundle>(response.text, 'visual artwork');
      return {
        coverSvg: parsed.coverSvg,
        diagrams: Array.isArray(parsed.diagrams) ? parsed.diagrams : [],
      };
    },
    params.onStatusUpdate,
    params.preferredModel
  );
}
