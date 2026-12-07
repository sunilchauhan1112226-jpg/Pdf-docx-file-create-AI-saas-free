import type { DocumentSection, HumanizerMetrics } from '../types/document.ts';

const BANNED_AI_PATTERNS: Array<{ label: string; regex: RegExp; weight: number }> = [
  { label: 'delve', regex: /\bdelve(?:s|d|ing)?\b/gi, weight: 4 },
  { label: 'testament', regex: /\btestament\b/gi, weight: 4 },
  { label: 'tapestry', regex: /\btapestry\b/gi, weight: 4 },
  { label: 'interplay', regex: /\binterplay\b/gi, weight: 3 },
  { label: 'pivotal', regex: /\bpivotal\b/gi, weight: 3 },
  { label: 'crucial', regex: /\bcrucial\b/gi, weight: 2 },
  { label: 'evolving landscape', regex: /\bevolving\s+landscape\b/gi, weight: 4 },
  { label: 'landscape', regex: /\blandscape\b/gi, weight: 2 },
  { label: 'underscore', regex: /\bunderscor(?:e|es|ed|ing)\b/gi, weight: 3 },
  { label: 'foster', regex: /\bfoster(?:s|ed|ing)?\b/gi, weight: 2 },
  { label: 'garner', regex: /\bgarner(?:s|ed|ing)?\b/gi, weight: 3 },
  { label: 'showcase', regex: /\bshowcas(?:e|es|ed|ing)\b/gi, weight: 3 },
  { label: 'vibrant', regex: /\bvibrant\b/gi, weight: 3 },
  { label: 'seamless', regex: /\bseamless(?:ly)?\b/gi, weight: 3 },
  { label: 'transformative', regex: /\btransformative\b/gi, weight: 3 },
  { label: 'groundbreaking', regex: /\bgroundbreaking\b/gi, weight: 3 },
  { label: 'holistic', regex: /\bholistic(?:ally)?\b/gi, weight: 3 },
  { label: 'robust', regex: /\brobust\b/gi, weight: 2 },
  { label: 'synergy', regex: /\bsynerg(?:y|ies|istic)\b/gi, weight: 4 },
  { label: 'paradigm', regex: /\bparadigm\b/gi, weight: 3 },
  { label: 'leverage', regex: /\bleverag(?:e|es|ed|ing)\b/gi, weight: 2 },
  { label: 'multifaceted', regex: /\bmultifaceted\b/gi, weight: 4 },
  { label: 'myriad', regex: /\bmyriad\b/gi, weight: 3 },
  { label: 'plethora', regex: /\bplethora\b/gi, weight: 3 },
  { label: 'paramount', regex: /\bparamount\b/gi, weight: 3 },
  { label: 'serves as', regex: /\bserves as\b/gi, weight: 2 },
  { label: 'stands as', regex: /\bstands as\b/gi, weight: 3 },
  { label: 'not only but', regex: /\bnot only\b[\s\S]{1,80}\bbut\b/gi, weight: 3 },
  { label: 'not just about', regex: /\bnot (?:just|merely) about\b/gi, weight: 3 },
  { label: 'superficial -ing', regex: /,\s+(?:highlighting|underscoring|emphasizing|ensuring|reflecting|symbolizing|contributing to|fostering|showcasing)\b/gi, weight: 3 },
  { label: 'additive transition', regex: /(?:^|[.!?]\s+)(?:Additionally|Furthermore|Moreover),/g, weight: 3 },
  { label: 'vague attribution', regex: /\b(?:Industry reports|Observers have noted|Experts argue|Some critics argue)\b/gi, weight: 4 },
  { label: 'positive cliche ending', regex: /\b(?:future looks bright|exciting times lie ahead|paving the way)\b/gi, weight: 5 },
];

export interface ParagraphAuditResult {
  flagged: boolean;
  hitLabels: string[];
  score: number;
}

export function auditParagraphForAiPatterns(paragraph: string): ParagraphAuditResult {
  const hitLabels: string[] = [];
  let score = 0;

  for (const pattern of BANNED_AI_PATTERNS) {
    const matches = paragraph.match(pattern.regex);
    if (matches && matches.length > 0) {
      hitLabels.push(pattern.label);
      score += pattern.weight * matches.length;
    }
  }

  return {
    flagged: score >= 4,
    hitLabels,
    score,
  };
}

export function computeHumanizerMetrics(
  subtitle: string,
  executiveSummary: string,
  sections: DocumentSection[]
): HumanizerMetrics {
  const proseBlocks = [
    subtitle,
    executiveSummary,
    ...sections.flatMap((s) => s.paragraphs),
  ].filter(Boolean);

  const fullText = proseBlocks.join(' ');
  const words = fullText.trim() ? fullText.trim().split(/\s+/) : [];
  const wordCount = words.length;

  const sentences = fullText
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 2);

  const sentenceLengths = sentences.map((s) => s.split(/\s+/).filter(Boolean).length);
  const sentenceCount = Math.max(1, sentenceLengths.length);
  const avgSentenceLength =
    sentenceLengths.reduce((acc, n) => acc + n, 0) / sentenceCount;

  const variance =
    sentenceLengths.reduce((acc, n) => acc + (n - avgSentenceLength) ** 2, 0) /
    sentenceCount;
  const sentenceLengthStdDev = Math.sqrt(variance);

  let clichesDetectedAfterCleanup = 0;
  let weightedPenalty = 0;

  for (const block of proseBlocks) {
    for (const pattern of BANNED_AI_PATTERNS) {
      const matches = block.match(pattern.regex);
      if (matches && matches.length > 0) {
        clichesDetectedAfterCleanup += matches.length;
        weightedPenalty += pattern.weight * matches.length;
      }
    }
  }

  // Deterministic linguistic signal calculation:
  // Combines cliché density per 1k words + flatness penalty when burstiness (stdDev) < 4.5
  const clicheDensityPer1k = wordCount > 0 ? (weightedPenalty / wordCount) * 1000 : 0;
  const flatnessPenalty = sentenceLengthStdDev < 4.5 ? (4.5 - sentenceLengthStdDev) * 3.2 : 0;
  const rawSignal = Math.min(48, Math.max(2, Math.round(clicheDensityPer1k * 1.4 + flatnessPenalty + 2)));

  return {
    wordCount,
    sentenceCount,
    avgSentenceLength: Number(avgSentenceLength.toFixed(1)),
    sentenceLengthStdDev: Number(sentenceLengthStdDev.toFixed(1)),
    clichesDetectedAfterCleanup,
    estimatedAiScorePct: rawSignal,
    readingTimeMinutes: Math.max(1, Math.round(wordCount / 220)),
  };
}
