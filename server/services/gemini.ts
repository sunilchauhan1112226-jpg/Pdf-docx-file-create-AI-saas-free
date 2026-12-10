import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  buildHumanizerSystemPrompt,
  normalizeHumanText,
  normalizeSentenceCaseHeading,
} from '../prompts/humanizerPrompt.ts';
import type {
  DesignBlueprint,
  DiagramKind,
  DocumentBlueprint,
  DocumentOutlinePlan,
  DocumentSection,
  DocumentTheme,
  GenerateDocumentRequest,
  PlannedChapter,
  SectionCallout,
  SectionTable,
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

export function computePageBudget(
  targetPages: number,
  includeDiagrams: boolean,
  diagramCountOverride?: number
): PageBudgetPlan {
  const clampedPages = Math.min(15, Math.max(2, Math.round(targetPages)));
  const bodyPages = clampedPages - 1;

  // Section count scales smoothly with body pages so pages feel balanced (never congested, never empty)
  const sectionCount =
    clampedPages === 2
      ? 2
      : clampedPages === 3
      ? 2
      : Math.min(10, Math.max(3, bodyPages));

  // Roughly 1 relevant image per 1.5 to 2 pages, or user-customized count capped safely at sectionCount (max 7)
  const autoDiagrams =
    clampedPages === 2 ? 1 : Math.min(7, Math.max(1, Math.round(bodyPages * 0.55)));
  const requestedDiagrams = !includeDiagrams
    ? 0
    : typeof diagramCountOverride === 'number' && Number.isFinite(diagramCountOverride)
    ? Math.min(7, Math.max(0, Math.round(diagramCountOverride)))
    : autoDiagrams;
  const diagramCount = Math.min(sectionCount, requestedDiagrams);

  // Account for visual figures + enterprise tables/callouts so PDF/DOCX page count hits targetPages cleanly
  const estimatedStructuredBlocks = clampedPages <= 3 ? 1 : Math.min(4, Math.ceil(bodyPages * 0.4));
  const rawWordTarget = Math.max(
    220,
    bodyPages * 340 - diagramCount * 110 - estimatedStructuredBlocks * 45
  );
  const wordsPerSection = Math.max(95, Math.round(rawWordTarget / sectionCount));
  const paragraphsPerSection = wordsPerSection < 140 ? 2 : wordsPerSection < 250 ? 3 : 4;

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

const THEME_PALETTES: Record<DocumentTheme, { primary: string; accent: string; bg: string; muted: string }> = {
  editorial: { primary: '#1B365D', accent: '#2563EB', bg: '#F8FAFC', muted: '#595959' },
  swiss: { primary: '#18181B', accent: '#DC2626', bg: '#FAFAFA', muted: '#595959' },
  monograph: { primary: '#134E4A', accent: '#0F766E', bg: '#F8FAFC', muted: '#595959' },
  executive: { primary: '#1E293B', accent: '#B45309', bg: '#FFFBEB', muted: '#475569' },
  'modern-tech': { primary: '#0F172A', accent: '#0284C7', bg: '#F0F9FF', muted: '#475569' },
};

function sanitizeHexColor(raw: string | undefined, fallbackNoHash: string): string {
  if (!raw) return fallbackNoHash;
  const cleaned = raw.trim().replace(/^#/, '').toUpperCase();
  if (!/^[0-9A-F]{6}$/.test(cleaned)) return fallbackNoHash;
  // Reject near-white colors so headings/headers remain crisp and high contrast on white paper
  const r = parseInt(cleaned.slice(0, 2), 16);
  const g = parseInt(cleaned.slice(2, 4), 16);
  const b = parseInt(cleaned.slice(4, 6), 16);
  const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
  if (luminance > 205 || cleaned === '000000') {
    return fallbackNoHash;
  }
  return cleaned;
}

function buildDesignBlueprint(
  raw: Partial<DesignBlueprint> | undefined,
  theme: DocumentTheme,
  blueprint: DocumentBlueprint
): DesignBlueprint {
  const themePalette = THEME_PALETTES[theme];
  const defaultPrimary = themePalette.primary.replace('#', '');
  const defaultSecondary = themePalette.accent.replace('#', '');
  const fontDefaults: Record<DocumentTheme, { heading: string; body: string }> = {
    editorial: { heading: 'Georgia', body: 'Calibri' },
    swiss: { heading: 'Arial', body: 'Arial' },
    monograph: { heading: 'Georgia', body: 'Georgia' },
    executive: { heading: 'Georgia', body: 'Calibri' },
    'modern-tech': { heading: 'Segoe UI', body: 'Segoe UI' },
  };
  const fonts = fontDefaults[theme];
  const archetypeDefaults: Record<DocumentBlueprint, string> = {
    'technical-proposal': 'Technical Architecture Proposal',
    'research-paper': 'Empirical Research Monograph',
    'product-strategy': 'Strategic Execution & Product Plan',
    'case-study': 'Operational Case Study Report',
    'executive-whitepaper': 'Executive Whitepaper & Brief',
  };

  return {
    archetype: (raw?.archetype && raw.archetype.trim()) || archetypeDefaults[blueprint],
    primaryHex: sanitizeHexColor(raw?.primaryHex, defaultPrimary),
    secondaryHex: sanitizeHexColor(raw?.secondaryHex, defaultSecondary),
    neutralTextHex: '222222',
    headingFont: (raw?.headingFont && raw.headingFont.trim()) || fonts.heading,
    bodyFont: (raw?.bodyFont && raw.bodyFont.trim()) || fonts.body,
    domainVisualIdentity:
      (raw?.domainVisualIdentity && raw.domainVisualIdentity.trim()) ||
      'Structured geometric diagrams on clean white grids with authoritative typography',
    confidentialityLabel:
      raw?.confidentialityLabel && raw.confidentialityLabel.trim()
        ? raw?.confidentialityLabel.trim().slice(0, 48).toUpperCase()
        : undefined,
  };
}

function stripMarkdownFormatting(text: string): string {
  return text
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*[-*•]\s+/gm, '')
    .trim();
}

function sanitizeSectionCallout(raw: SectionCallout | undefined): SectionCallout | undefined {
  if (!raw || typeof raw.title !== 'string' || typeof raw.body !== 'string') return undefined;
  const title = stripMarkdownFormatting(normalizeHumanText(raw.title)).slice(0, 90);
  const body = stripMarkdownFormatting(normalizeHumanText(raw.body)).slice(0, 420);
  if (!title || !body) return undefined;
  return { title, body };
}

function sanitizeSectionTable(raw: SectionTable | undefined): SectionTable | undefined {
  if (!raw || !Array.isArray(raw.headers) || !Array.isArray(raw.rows)) return undefined;
  const headers = raw.headers
    .map((h) => stripMarkdownFormatting(normalizeHumanText(String(h))))
    .filter(Boolean)
    .slice(0, 5);
  if (headers.length < 2) return undefined;

  const rows = raw.rows
    .filter((r) => Array.isArray(r) && r.length > 0)
    .slice(0, 6)
    .map((r) =>
      headers.map((_, colIdx) =>
        stripMarkdownFormatting(normalizeHumanText(String(r[colIdx] ?? '-')))
      )
    );
  if (rows.length === 0) return undefined;

  const caption =
    typeof raw.caption === 'string' && raw.caption.trim()
      ? stripMarkdownFormatting(normalizeHumanText(raw.caption)).slice(0, 140)
      : undefined;

  return { caption, headers, rows };
}

export interface DraftedDocumentBundle {
  title: string;
  subtitle: string;
  executiveSummary: string;
  coverVisualConcept: string;
  designBlueprint: DesignBlueprint;
  chapters: PlannedChapter[];
  sections: Array<{
    heading: string;
    subheading?: string;
    paragraphs: string[];
    callout?: SectionCallout;
    table?: SectionTable;
  }>;
}

const DIVERSE_DIAGRAM_KINDS: DiagramKind[] = [
  'architecture',
  'flowchart',
  'data-chart',
  'comparison',
  'timeline',
];

function pickDiagramKind(rawKind: string | undefined, slotIdx: number, heading: string): DiagramKind {
  const normalized = String(rawKind ?? '').toLowerCase().trim() as DiagramKind;
  if (DIVERSE_DIAGRAM_KINDS.includes(normalized)) {
    return normalized;
  }
  const lower = heading.toLowerCase();
  if (/roadmap|phase|timeline|rollout|milestone|schedule|history/.test(lower)) return 'timeline';
  if (/compar|versus|trade-?off|matrix|benchmark|option/.test(lower)) return 'comparison';
  if (/metric|cost|econom|budget|data|performance|result|statistic/.test(lower)) return 'data-chart';
  if (/workflow|process|pipeline|step|decision|protocol/.test(lower)) return 'flowchart';
  return DIVERSE_DIAGRAM_KINDS[slotIdx % DIVERSE_DIAGRAM_KINDS.length];
}

function normalizeDiagramAssignment(
  chapters: Array<{
    heading: string;
    subheading?: string;
    focusPoints?: string[];
    includeDiagram?: boolean;
    diagramKind?: string;
    diagramBrief?: string;
    diagramCaption?: string;
    includeCallout?: boolean;
    includeTable?: boolean;
  }>,
  budget: PageBudgetPlan
): PlannedChapter[] {
  const sliced = chapters.slice(0, budget.sectionCount);
  const totalChapters = sliced.length;
  const targetDiagrams = Math.min(totalChapters, budget.diagramCount);

  // Pick stratified target slots evenly across the entire document
  const selectedIndices = new Set<number>();
  if (targetDiagrams > 0) {
    // First collect AI-preferred indices evenly without exceeding targetDiagrams
    for (let i = 0; i < sliced.length && selectedIndices.size < targetDiagrams; i++) {
      if (sliced[i].includeDiagram) {
        selectedIndices.add(i);
      }
    }
    // Fill any remaining diagram quota at evenly spaced indices across the document
    if (selectedIndices.size < targetDiagrams) {
      for (let k = 0; k < targetDiagrams && selectedIndices.size < targetDiagrams; k++) {
        const idealIdx = Math.min(
          totalChapters - 1,
          Math.floor(((k + 0.5) * totalChapters) / targetDiagrams)
        );
        if (!selectedIndices.has(idealIdx)) {
          selectedIndices.add(idealIdx);
        } else {
          // Find nearest unoccupied chapter slot
          for (let offset = 1; offset < totalChapters; offset++) {
            const forward = idealIdx + offset;
            const backward = idealIdx - offset;
            if (forward < totalChapters && !selectedIndices.has(forward)) {
              selectedIndices.add(forward);
              break;
            }
            if (backward >= 0 && !selectedIndices.has(backward)) {
              selectedIndices.add(backward);
              break;
            }
          }
        }
      }
    }
  }

  // Track used diagram kinds so consecutive diagrams vary visually
  let slotNum = 0;
  const usedKinds = new Set<DiagramKind>();

  return sliced.map((ch, idx) => {
    const cleanHeading = normalizeSentenceCaseHeading(stripMarkdownFormatting(ch.heading));
    const cleanSubheading =
      typeof ch.subheading === 'string' && ch.subheading.trim()
        ? stripMarkdownFormatting(normalizeHumanText(ch.subheading))
        : undefined;

    if (!selectedIndices.has(idx)) {
      return {
        heading: cleanHeading,
        subheading: cleanSubheading,
        focusPoints: Array.isArray(ch.focusPoints) ? ch.focusPoints : [],
        includeDiagram: false,
        includeCallout: Boolean(ch.includeCallout),
        includeTable: Boolean(ch.includeTable),
      };
    }

    let kind = pickDiagramKind(ch.diagramKind, slotNum, cleanHeading);
    if (usedKinds.has(kind) && usedKinds.size < DIVERSE_DIAGRAM_KINDS.length) {
      const alt = DIVERSE_DIAGRAM_KINDS.find((k) => !usedKinds.has(k));
      if (alt) kind = alt;
    }
    usedKinds.add(kind);
    slotNum++;

    return {
      heading: cleanHeading,
      subheading: cleanSubheading,
      focusPoints: Array.isArray(ch.focusPoints) ? ch.focusPoints : [],
      includeDiagram: true,
      diagramKind: kind,
      diagramBrief:
        (ch.diagramBrief && stripMarkdownFormatting(ch.diagramBrief).trim()) ||
        `Detailed ${kind} diagram illustrating "${cleanHeading}" with concrete domain components, metrics, and relationships.`,
      diagramCaption:
        (ch.diagramCaption && stripMarkdownFormatting(ch.diagramCaption).trim()) || cleanHeading,
      includeCallout: Boolean(ch.includeCallout),
      includeTable: Boolean(ch.includeTable),
    };
  });
}

const DESIGN_BLUEPRINT_PROMPT_GUIDE = [
  'PRE-GENERATION DESIGN BLUEPRINT & DOMAIN INTELLIGENCE:',
  '- First, synthesize domainResearchNotes (5-7 dense, factual anchor notes covering real-world technical mechanisms, named protocols/frameworks/standards, quantitative benchmarks or ranges, empirical trade-offs, and historical/operational failure modes relevant to this exact topic).',
  '- Never invent vague fluff or generic filler. Every chapter must weave these concrete mechanisms, specs, comparisons, and practical evidence into crisp prose.',
  '- Define designBlueprint:',
  '  * archetype: crisp formal genre (e.g., "Technical Architecture Proposal", "Clinical Systems Report", "Strategic Investment Memo", "Academic Research Assignment").',
  '  * primaryHex & secondaryHex: domain-matched corporate hex colors (NO leading #, never #000000 or pale colors).',
  '  * domainVisualIdentity: 1 sentence describing the exact visual aesthetic, icon motifs, and diagram conventions authentic to this topic.',
  '  * coverVisualConcept: detailed topic-specific abstract geometric artwork brief (layered circuits, waveforms, isometric tiers, grid architectures, ledger matrices—never generic blobs).',
  '  * confidentialityLabel: brief label like "ACADEMIC SUBMISSION", "TECHNICAL BRIEF", or "EXECUTIVE REPORT".',
  '',
  'ENTERPRISE CONTENT FORMATTING RULES:',
  '- ZERO raw markdown tokens (never output **, ##, ###, backticks, or "- " bullets in any string).',
  '- Keep every paragraph strictly 3-4 lines max (~42-60 words). Never write dense walls of text.',
  '- Visual Variety: Include optional concise subheading (H2), strategic callout boxes ({ title, body }) for key takeaways/risks on 1-3 pivotal chapters, and clean comparison/metrics tables ({ caption, headers, rows }) on 1-2 chapters where numbers, specs, or milestones apply.',
].join('\n');

/**
 * Expands a short topic title or brief notes into a deeply researched, structured project brief
 * using Gemini domain synthesis (and Google Search grounding when supported by the model).
 */
export async function enrichTopicBrief(params: {
  title: string;
  description?: string;
  blueprint: DocumentBlueprint;
  subject?: string;
  audience: TargetAudience;
}): Promise<{ enrichedBrief: string; modelUsed?: string }> {
  const ai = getGeminiClient();

  return withModelFallbackAndRetry(async (modelName) => {
    const prompt = [
      `Topic / Title: ${params.title}`,
      `Document Type: ${params.blueprint} (${BLUEPRINT_DESCRIPTIONS[params.blueprint]})`,
      params.subject ? `Academic Subject / Course: ${params.subject}` : '',
      `Target Audience: ${params.audience}`,
      params.description?.trim() ? `Existing Notes:\n${params.description.trim()}` : '',
      '',
      'Gather and synthesize rich, concrete, domain-accurate background information about this topic.',
      'Write a focused, information-dense project brief (130 to 210 words, plain text with NO markdown bullets or hashtags) covering:',
      '1. Core underlying mechanisms, definitions, architectures, or theoretical principles.',
      '2. Real-world named technologies, standards, equations, historical milestones, or industry frameworks.',
      '3. Key quantitative performance ranges, trade-offs, failure modes, or comparative criteria.',
      '4. Practical scope and concrete analytical angles worth covering across sections and visual diagrams.',
    ]
      .filter(Boolean)
      .join('\n');

    let rawText = '';
    try {
      // Attempt grounded search synthesis first for authoritative real-world info
      const groundedResp = await ai.models.generateContent({
        model: modelName,
        contents: prompt,
        config: {
          systemInstruction:
            'You are a Principal Research Analyst. Produce concrete, domain-accurate, non-fluffy research briefs rich in real mechanisms, terminology, standards, and numbers. Plain prose paragraphs only, zero markdown symbols.',
          tools: [{ googleSearch: {} }],
        },
      });
      rawText = groundedResp.text ?? '';
    } catch {
      // Fallback cleanly to standard structured domain synthesis if Search grounding isn't supported on this model
      const plainResp = await ai.models.generateContent({
        model: modelName,
        contents: prompt,
        config: {
          systemInstruction:
            'You are a Principal Research Analyst. Produce concrete, domain-accurate, non-fluffy research briefs rich in real mechanisms, terminology, standards, and numbers. Plain prose paragraphs only, zero markdown symbols.',
        },
      });
      rawText = plainResp.text ?? '';
    }

    const cleaned = stripMarkdownFormatting(normalizeHumanText(rawText)).trim();
    if (!cleaned || cleaned.length < 30) {
      throw new GeminiServiceError('Could not expand topic brief.', 502, 'EMPTY_ENRICH');
    }

    return {
      enrichedBrief: cleaned.slice(0, 3500),
      modelUsed: modelName,
    };
  });
}

/**
 * Generates the Design Blueprint, outline, and full draft.
 * Uses 1 single API call for <= 8 pages to preserve RPM quota,
 * and 1 outline + batched chapters for 9-15 pages.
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
      `Architecting design blueprint & ${budget.sectionCount}-chapter manuscript for ${budget.targetPages} pages...`
    );

    return withModelFallbackAndRetry(
      async (modelName) => {
        const response = await ai.models.generateContent({
          model: modelName,
          contents: [
            `Project Title: ${req.title}`,
            `Document Blueprint: ${req.blueprint} (${BLUEPRINT_DESCRIPTIONS[req.blueprint]})`,
            `Selected Pre-Layout Preset: ${req.theme}`,
            `Target Tone: ${req.tone}`,
            `Target Audience: ${req.audience}`,
            req.submittedBy ? `Submitted By: ${req.submittedBy}` : '',
            req.submittedTo ? `Submitted To: ${req.submittedTo}` : '',
            req.subject ? `Subject: ${req.subject}` : '',
            req.classGrade ? `Class / Grade: ${req.classGrade}` : '',
            req.rollNumber ? `Roll No. / ID: ${req.rollNumber}` : '',
            req.submissionDate ? `Date: ${req.submissionDate}` : '',
            `Target Length: EXACTLY ${budget.targetPages} total pages (${budget.sectionCount} chapters, ${budget.paragraphsPerSection} concise 3-4 line paragraphs per chapter, ~${budget.wordsPerSection} words per chapter).`,
            budget.diagramCount > 0
              ? `Multi-Visual Figures: Mark EXACTLY ${budget.diagramCount} evenly distributed chapters with includeDiagram: true. Use VARIED diagramKind values across chapters ('architecture', 'flowchart', 'data-chart', 'comparison', 'timeline') matching each section's content, with a rich topic-specific diagramBrief naming exact nodes, labels, metrics, or phases, plus a concise diagramCaption.`
              : 'Multi-Visual Figures: Set includeDiagram: false on all sections.',
            req.customInstructions ? `Custom User Focus / Constraints: ${req.customInstructions}` : '',
            '',
            'Core Project Description:',
            req.description,
            '',
            DESIGN_BLUEPRINT_PROMPT_GUIDE,
          ]
            .filter(Boolean)
            .join('\n'),
          config: {
            ...(modelName === PRIMARY_MODEL
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
            systemInstruction:
              'You are an Executive Document Architect and Domain Research Engineer. First synthesize deep, concrete domainResearchNotes (specific mechanisms, real standards, benchmarks, trade-offs), then plan a cohesive visual designBlueprint, distribute diverse diagrams evenly across chapters, include executive callout boxes and comparison/data tables, and write crisp 3-4 line paragraphs packed with real substance and zero Markdown symbols.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                domainResearchNotes: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: '5-7 concrete factual anchors, mechanisms, metrics, and trade-offs grounded in the subject domain.',
                },
                title: { type: Type.STRING },
                subtitle: { type: Type.STRING },
                executiveSummary: { type: Type.STRING },
                coverVisualConcept: { type: Type.STRING },
                designBlueprint: {
                  type: Type.OBJECT,
                  properties: {
                    archetype: { type: Type.STRING },
                    primaryHex: { type: Type.STRING },
                    secondaryHex: { type: Type.STRING },
                    domainVisualIdentity: { type: Type.STRING },
                    confidentialityLabel: { type: Type.STRING },
                  },
                  required: ['archetype', 'primaryHex', 'secondaryHex', 'domainVisualIdentity'],
                },
                sections: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      heading: { type: Type.STRING },
                      subheading: { type: Type.STRING },
                      paragraphs: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                      },
                      callout: {
                        type: Type.OBJECT,
                        properties: {
                          title: { type: Type.STRING },
                          body: { type: Type.STRING },
                        },
                        required: ['title', 'body'],
                      },
                      table: {
                        type: Type.OBJECT,
                        properties: {
                          caption: { type: Type.STRING },
                          headers: { type: Type.ARRAY, items: { type: Type.STRING } },
                          rows: {
                            type: Type.ARRAY,
                            items: { type: Type.ARRAY, items: { type: Type.STRING } },
                          },
                        },
                        required: ['headers', 'rows'],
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
              required: [
                'domainResearchNotes',
                'title',
                'subtitle',
                'executiveSummary',
                'coverVisualConcept',
                'designBlueprint',
                'sections',
              ],
            },
          },
        });

        const parsed = safeJsonParse<{
          title: string;
          subtitle: string;
          executiveSummary: string;
          coverVisualConcept: string;
          designBlueprint?: Partial<DesignBlueprint>;
          sections: Array<{
            heading: string;
            subheading?: string;
            paragraphs: string[];
            callout?: SectionCallout;
            table?: SectionTable;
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
        const designBlueprint = buildDesignBlueprint(parsed.designBlueprint, req.theme, req.blueprint);
        const chapters = normalizeDiagramAssignment(validSections, budget);

        return {
          title: stripMarkdownFormatting(parsed.title || req.title),
          subtitle: stripMarkdownFormatting(parsed.subtitle || ''),
          executiveSummary: stripMarkdownFormatting(parsed.executiveSummary || ''),
          coverVisualConcept: stripMarkdownFormatting(parsed.coverVisualConcept || req.title),
          designBlueprint,
          chapters,
          sections: validSections.slice(0, budget.sectionCount).map((s, idx) => ({
            heading: chapters[idx]?.heading ?? normalizeSentenceCaseHeading(s.heading),
            subheading: chapters[idx]?.subheading,
            paragraphs: s.paragraphs.map((p) => stripMarkdownFormatting(p)).filter(Boolean),
            callout: sanitizeSectionCallout(s.callout),
            table: sanitizeSectionTable(s.table),
          })),
        };
      },
      onStatusUpdate,
      preferredModel
    );
  }

  // Long-form path (9-15 pages): Outline + batched chapter drafting
  onStatusUpdate?.(`Architecting design blueprint & ${budget.sectionCount}-chapter outline for ${budget.targetPages} pages...`);
  const plan = await planDocumentOutline(req, budget, onStatusUpdate, preferredModel);
  const designBlueprint = plan.designBlueprint ?? buildDesignBlueprint(undefined, req.theme, req.blueprint);

  const batchSize = 5;
  const draftedSections: DraftedDocumentBundle['sections'] = [];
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
    designBlueprint,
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
        `Selected Pre-Layout Preset: ${req.theme}`,
        `Target Tone: ${req.tone}`,
        `Target Audience: ${req.audience}`,
        req.submittedBy ? `Submitted By: ${req.submittedBy}` : '',
        req.submittedTo ? `Submitted To: ${req.submittedTo}` : '',
        req.subject ? `Subject: ${req.subject}` : '',
        req.classGrade ? `Class / Grade: ${req.classGrade}` : '',
        req.rollNumber ? `Roll No. / ID: ${req.rollNumber}` : '',
        req.submissionDate ? `Date: ${req.submissionDate}` : '',
        `Target Length: EXACTLY ${budget.targetPages} total pages (${budget.sectionCount} chapters, ~${budget.totalBodyWords} body words).`,
        budget.diagramCount > 0
          ? `Multi-Visual Figures: Mark EXACTLY ${budget.diagramCount} evenly spaced chapters with includeDiagram: true using varied diagramKind values ('architecture', 'flowchart', 'data-chart', 'comparison', 'timeline') with explicit diagramBriefs.`
          : 'Multi-Visual Figures: Set includeDiagram: false for all chapters.',
        req.customInstructions ? `Custom User Focus / Constraints: ${req.customInstructions}` : '',
        '',
        'Core Project Description:',
        req.description,
        '',
        DESIGN_BLUEPRINT_PROMPT_GUIDE,
        '',
        `Design a sharp, non-repetitive ${budget.sectionCount}-chapter outline grounded in domainResearchNotes. Mark 2-3 pivotal chapters with includeCallout: true and 1-2 analytical chapters with includeTable: true.`,
      ]
        .filter(Boolean)
        .join('\n'),
      config: {
        ...(modelName === PRIMARY_MODEL
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {}),
        systemInstruction:
          'You are an Executive Document Architect and Domain Research Engineer. Synthesize domainResearchNotes first (concrete standards, metrics, mechanisms, trade-offs), then produce a precise Pre-Generation Design Blueprint (designBlueprint) and JSON outline with exact chapter count, concrete focus points, and topic-authentic figure allocations.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            domainResearchNotes: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: '5-7 concrete factual anchors, mechanisms, metrics, and trade-offs grounded in the topic.',
            },
            title: { type: Type.STRING },
            subtitle: { type: Type.STRING },
            executiveSummary: { type: Type.STRING },
            coverVisualConcept: { type: Type.STRING },
            designBlueprint: {
              type: Type.OBJECT,
              properties: {
                archetype: { type: Type.STRING },
                primaryHex: { type: Type.STRING },
                secondaryHex: { type: Type.STRING },
                domainVisualIdentity: { type: Type.STRING },
                confidentialityLabel: { type: Type.STRING },
              },
              required: ['archetype', 'primaryHex', 'secondaryHex', 'domainVisualIdentity'],
            },
            chapters: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  heading: { type: Type.STRING },
                  subheading: { type: Type.STRING },
                  focusPoints: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  includeDiagram: { type: Type.BOOLEAN },
                  diagramKind: { type: Type.STRING },
                  diagramBrief: { type: Type.STRING },
                  diagramCaption: { type: Type.STRING },
                  includeCallout: { type: Type.BOOLEAN },
                  includeTable: { type: Type.BOOLEAN },
                },
                required: ['heading', 'focusPoints', 'includeDiagram'],
              },
            },
          },
          required: [
            'domainResearchNotes',
            'title',
            'subtitle',
            'executiveSummary',
            'coverVisualConcept',
            'designBlueprint',
            'chapters',
          ],
        },
      },
    });

    const parsed = safeJsonParse<DocumentOutlinePlan>(response.text, 'outline planning');
    if (!Array.isArray(parsed.chapters) || parsed.chapters.length === 0) {
      throw new GeminiServiceError('Outline planning produced zero chapters.', 502, 'EMPTY_OUTLINE');
    }

    const designBlueprint = buildDesignBlueprint(parsed.designBlueprint, req.theme, req.blueprint);

    return {
      title: stripMarkdownFormatting(parsed.title || req.title),
      subtitle: stripMarkdownFormatting(parsed.subtitle || ''),
      executiveSummary: stripMarkdownFormatting(parsed.executiveSummary || ''),
      coverVisualConcept: stripMarkdownFormatting(parsed.coverVisualConcept || req.title),
      designBlueprint,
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
): Promise<
  Array<{
    heading: string;
    subheading?: string;
    paragraphs: string[];
    callout?: SectionCallout;
    table?: SectionTable;
  }>
> {
  const ai = getGeminiClient();

  return withModelFallbackAndRetry(async (modelName) => {
    const response = await ai.models.generateContent({
      model: modelName,
      contents: [
        `Document Title: ${plan.title}`,
        `Document Archetype: ${plan.designBlueprint?.archetype ?? req.blueprint}`,
        `Blueprint: ${req.blueprint} | Tone: ${req.tone} | Audience: ${req.audience}`,
        `Core Project Context: ${req.description}`,
        req.customInstructions ? `Additional User Instructions: ${req.customInstructions}` : '',
        '',
        `Write ONLY the following ${batch.length} chapter(s) in full depth.`,
        `Each chapter must contain ${budget.paragraphsPerSection} concise paragraphs (strictly 3-4 lines max per paragraph) totaling roughly ${budget.wordsPerSection} words per chapter.`,
        `ZERO raw markdown symbols (no **, ##, backticks, or "- " bullets).`,
        `Where includeCallout is true, include a crisp { title, body } takeaway box. Where includeTable is true, include a 3-4 column data/comparison { caption, headers, rows } table.`,
        '',
        JSON.stringify(
          batch.map((c) => ({
            heading: c.heading,
            subheading: c.subheading,
            focusPoints: c.focusPoints,
            hasFigureInSection: c.includeDiagram ? c.diagramCaption : undefined,
            includeCallout: c.includeCallout,
            includeTable: c.includeTable,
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
          'You are an Executive Publication Engineer drafting chapters for a structured multi-page report. Keep paragraphs concise (3-4 lines max), use zero raw markdown symbols, and provide callout boxes or comparison tables where requested.',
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
                  subheading: { type: Type.STRING },
                  paragraphs: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  callout: {
                    type: Type.OBJECT,
                    properties: {
                      title: { type: Type.STRING },
                      body: { type: Type.STRING },
                    },
                    required: ['title', 'body'],
                  },
                  table: {
                    type: Type.OBJECT,
                    properties: {
                      caption: { type: Type.STRING },
                      headers: { type: Type.ARRAY, items: { type: Type.STRING } },
                      rows: {
                        type: Type.ARRAY,
                        items: { type: Type.ARRAY, items: { type: Type.STRING } },
                      },
                    },
                    required: ['headers', 'rows'],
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

    const parsed = safeJsonParse<{
      sections: Array<{
        heading: string;
        subheading?: string;
        paragraphs: string[];
        callout?: SectionCallout;
        table?: SectionTable;
      }>;
    }>(response.text, 'chapter drafting');
    if (!Array.isArray(parsed.sections) || parsed.sections.length === 0) {
      throw new GeminiServiceError('Chapter batch returned no sections.', 502, 'EMPTY_BATCH');
    }
    return parsed.sections.map((s) => ({
      heading: normalizeSentenceCaseHeading(stripMarkdownFormatting(s.heading)),
      subheading:
        typeof s.subheading === 'string' && s.subheading.trim()
          ? stripMarkdownFormatting(normalizeHumanText(s.subheading))
          : undefined,
      paragraphs: (s.paragraphs ?? []).map((p) => stripMarkdownFormatting(p)).filter(Boolean),
      callout: sanitizeSectionCallout(s.callout),
      table: sanitizeSectionTable(s.table),
    }));
  }, onStatusUpdate, preferredModel);
}

export async function humanizeDocumentBatched(
  subtitle: string,
  executiveSummary: string,
  sections: Array<{
    heading: string;
    subheading?: string;
    paragraphs: string[];
    callout?: SectionCallout;
    table?: SectionTable;
  }>,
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
  const batches: Array<typeof sections> = [];
  for (let i = 0; i < sections.length; i += chunkSize) {
    batches.push(sections.slice(i, i + chunkSize));
  }

  const batchResults: Array<{
    subtitle?: string;
    executiveSummary?: string;
    sections: Array<{ heading: string; subheading?: string; paragraphs: string[] }>;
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
          'Preserve every concrete fact, mechanism, number, and project detail, and keep roughly the same total word count and 3-4 line paragraph discipline.',
          'Aggressively vary sentence lengths (mix 5-word observations with 20-word explanations). Eliminate every banned AI word, trailing -ing clause, em dash, rule-of-three triplet, and formulaic transition.',
          '',
          JSON.stringify({
            ...(includeMeta ? { subtitle, executiveSummary } : {}),
            sections: batch.map((s) => ({
              heading: s.heading,
              ...(s.subheading ? { subheading: s.subheading } : {}),
              paragraphs: s.paragraphs,
            })),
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
                    subheading: { type: Type.STRING },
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
        sections: Array<{ heading: string; subheading?: string; paragraphs: string[] }>;
        changesSummary: string[];
      }>(response.text, 'humanization');
    }, onStatusUpdate, preferredModel);

    batchResults.push(res);
  }

  const finalSubtitle = stripMarkdownFormatting(normalizeHumanText(batchResults[0]?.subtitle || subtitle));
  const finalSummary = stripMarkdownFormatting(
    normalizeHumanText(batchResults[0]?.executiveSummary || executiveSummary)
  );

  // Merge humanized prose with preserved structured callout and table elements from original sections
  const mergedRaw = batchResults.flatMap((res) => res.sections ?? []);
  const mergedSections: DocumentSection[] = sections
    .map((orig, idx) => {
      const hum = mergedRaw[idx];
      const heading = normalizeSentenceCaseHeading(stripMarkdownFormatting(hum?.heading || orig.heading));
      const subheadingRaw = hum?.subheading || orig.subheading;
      const subheading = subheadingRaw
        ? stripMarkdownFormatting(normalizeHumanText(subheadingRaw))
        : undefined;
      const paragraphs = (hum?.paragraphs ?? orig.paragraphs)
        .map((p) => stripMarkdownFormatting(normalizeHumanText(p)))
        .filter(Boolean);

      return {
        heading,
        ...(subheading ? { subheading } : {}),
        paragraphs,
        ...(orig.callout ? { callout: sanitizeSectionCallout(orig.callout) } : {}),
        ...(orig.table ? { table: sanitizeSectionTable(orig.table) } : {}),
      };
    })
    .filter((s) => s.paragraphs.length > 0);

  const collectedChanges = new Set<string>();
  for (const res of batchResults) {
    for (const note of res.changesSummary ?? []) {
      const cleanNote = stripMarkdownFormatting(normalizeHumanText(note));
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
      humanizedText: stripMarkdownFormatting(normalizeHumanText(parsed.humanizedText || text)),
      changesSummary: (parsed.changesSummary ?? [])
        .map((c) => stripMarkdownFormatting(normalizeHumanText(c)))
        .filter(Boolean),
    };
  });
}

export interface VisualArtworkBundle {
  coverSvg?: string;
  diagrams: Array<{ sectionIndex: number; svg: string }>;
}

const DIAGRAM_ARCHETYPE_GUIDES = [
  'DIAGRAM DESIGN RECIPES (match kind strictly):',
  '- architecture: Stacked or side-by-side system tier cards with soft tinted fills (#F4F6F9), 2px primary border strokes, directional <path> arrows with <marker> arrowheads, and clear component subtitles.',
  '- flowchart: Left-to-right or multi-row decision pipeline (rounded process nodes, diamond decision branch, status badges, crisp connecting arrows with short condition labels).',
  '- timeline: Horizontal milestone axis spine across center (y=280), alternating upper/lower milestone cards anchored by numbered circular nodes and vertical leader stems.',
  '- comparison: Balanced side-by-side matrix cards comparing 2-3 approaches across key dimensions with accent checkmark/indicator badges and contrast header bands.',
  '- data-chart: Clean publication bar or grouped comparison chart with light horizontal gridlines (#E2E8F0), Y/X axis lines, numeric data labels centered directly above bars, and top-right color legend.',
  '',
  'STRICT SVG HYGIENE:',
  '- Always XML-escape ampersands as &amp; inside text labels (never raw &).',
  '- Leave 40px outer padding so labels never clip at viewBox edges.',
  '- Keep text labels concise (2-5 words, font-size 13-17px, font-family="Liberation Sans, DejaVu Sans, sans-serif").',
].join('\n');

/**
 * Generates cover illustration SVG (if needed) and all inline chapter diagram SVGs.
 * Automatically batches diagrams into groups of up to 3 per call so long multi-image
 * documents (4-7 figures) never truncate or silently lose images.
 */
export async function generateCoverAndDiagramsInSingleCall(params: {
  title: string;
  visualConcept: string;
  theme: DocumentTheme;
  designBlueprint?: DesignBlueprint;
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
  const basePalette = THEME_PALETTES[params.theme];
  const primary = params.designBlueprint?.primaryHex
    ? `#${params.designBlueprint.primaryHex}`
    : basePalette.primary;
  const accent = params.designBlueprint?.secondaryHex
    ? `#${params.designBlueprint.secondaryHex}`
    : basePalette.accent;
  const visualIdentity =
    params.designBlueprint?.domainVisualIdentity ||
    'Clean editorial schematics, high-contrast vector geometry, generous negative space';

  // Split diagrams into chunks of max 3 per call so each SVG gets full detail without truncation
  const batchSize = 3;
  const batches: Array<typeof params.diagramRequests> = [];
  for (let i = 0; i < params.diagramRequests.length; i += batchSize) {
    batches.push(params.diagramRequests.slice(i, i + batchSize));
  }
  if (batches.length === 0) {
    batches.push([]);
  }

  let coverSvg: string | undefined;
  const allDiagrams: Array<{ sectionIndex: number; svg: string }> = [];

  for (let bIdx = 0; bIdx < batches.length; bIdx++) {
    const batchDiagrams = batches[bIdx];
    const includeCoverInThisBatch = params.needCoverSvg && bIdx === 0;

    if (batches.length > 1) {
      params.onStatusUpdate?.(`Generating visual figures batch ${bIdx + 1} of ${batches.length}...`);
    }

    const batchBundle = await withModelFallbackAndRetry(
      async (modelName) => {
        const promptLines = [
          `Publication Title: "${params.title}"`,
          `Domain Visual Identity: ${visualIdentity}`,
          `Corporate 3-Color Palette: Primary=${primary}, Secondary Accent=${accent}, Neutral Dark=#222222, Light Surface=#F4F6F9.`,
          '',
        ];

        if (includeCoverInThisBatch) {
          promptLines.push(
            '1) coverSvg:',
            `- Topic Artwork Concept: ${params.visualConcept}`,
            '- Standalone SVG with viewBox="0 0 1200 720" width="1200" height="720" xmlns="http://www.w3.org/2000/svg".',
            '- Build rich, topic-grounded geometric compositions (layered depth, subtle blueprint gridlines, radial gradients, isometric forms, nodes, or precision arcs using Primary and Secondary Accent colors).',
            '- ZERO <text>, <tspan>, <script>, <foreignObject>, or <image> tags on coverSvg.',
            ''
          );
        }

        if (batchDiagrams.length > 0) {
          promptLines.push(
            `${includeCoverInThisBatch ? '2) ' : ''}diagrams (MUST return exactly ${batchDiagrams.length} entries, one for EVERY sectionIndex requested below):`,
            '- Standalone SVG with viewBox="0 0 1120 560" width="1120" height="560" xmlns="http://www.w3.org/2000/svg".',
            '- Start with <rect width="1120" height="560" fill="#FFFFFF"/>, then draw rich multi-element technical/editorial graphics inside x: 48..1072 and y: 48..512.',
            '- Include a clean top header strip or diagram subtitle inside y: 24..54 showing the figure focus.',
            '- ZERO <script>, <foreignObject>, or <image> tags.',
            '',
            DIAGRAM_ARCHETYPE_GUIDES,
            '',
            'Requested Figures:',
            JSON.stringify(batchDiagrams)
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
              'You are an executive information designer and technical SVG illustrator. Return crisp, well-proportioned, valid XML SVG strings inside JSON. Always return one diagram SVG for every requested sectionIndex.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                ...(includeCoverInThisBatch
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
              required: includeCoverInThisBatch ? ['coverSvg', 'diagrams'] : ['diagrams'],
            },
          },
        });

        return safeJsonParse<VisualArtworkBundle>(response.text, 'visual artwork');
      },
      params.onStatusUpdate,
      params.preferredModel
    );

    if (includeCoverInThisBatch && batchBundle.coverSvg) {
      coverSvg = batchBundle.coverSvg;
    }
    if (Array.isArray(batchBundle.diagrams)) {
      allDiagrams.push(...batchBundle.diagrams);
    }
  }

  return {
    coverSvg,
    diagrams: allDiagrams,
  };
}
