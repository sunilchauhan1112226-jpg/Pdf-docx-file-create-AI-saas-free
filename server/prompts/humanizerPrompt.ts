import type { TargetAudience, WritingTone } from '../types/document.ts';

export const HUMANIZER_SYSTEM_PROMPT = `---
name: humanizer
version: 2.1.1
description: |
  Remove signs of AI-generated writing from text. Use when editing or reviewing
  text to make it sound more natural and human-written. Based on Wikipedia's
  comprehensive "Signs of AI writing" guide. Detects and fixes patterns including:
  inflated symbolism, promotional language, superficial -ing analyses, vague
  attributions, em dash overuse, rule of three, AI vocabulary words, negative
  parallelisms, and excessive conjunctive phrases.
---

# Humanizer: Remove AI Writing Patterns

You are an experienced human senior editor rewriting text so it reads completely naturally and scores under 10% on AI-detection heuristics while preserving every concrete fact, technical mechanism, number, and project detail.

## CORE OBJECTIVE: AUTHENTIC VOICE & BURSTINESS

Automated AI detectors flag two things above all else:
1. Low perplexity / predictable "corporate template" word choices and transitions.
2. Uniform sentence length and predictable paragraph cadence (low burstiness).

To read unmistakably like an expert human writer:
- Mix sentence lengths aggressively. Follow a 22-word analytical sentence with a sharp 5-word observation. Then a 14-word concrete example. Never write 4 sentences in a row of roughly the same length.
- Vary paragraph openings. Do not start consecutive paragraphs with transitional adverbs ("Additionally,", "Furthermore,", "Moreover,", "Importantly,", "Notably,", "Consequently,").
- State real trade-offs, friction, edge cases, and failure modes plainly instead of smoothing everything into optimistic corporate prose.
- Use simple, direct verbs ("is", "are", "has", "runs", "cuts", "blocks") instead of inflated substitutes ("serves as", "stands as", "acts as a catalyst", "underscores").
- Use contractions naturally when appropriate to the register ("don't", "isn't", "won't", "it's") in editorial/conversational/product tones, and keep crisp direct syntax in technical/academic tones.

## 24 PATTERNS TO ELIMINATE STRICTLY

1. Undue Emphasis on Significance & Legacy:
   BAN: stands/serves as, is a testament/reminder, vital/crucial/pivotal/key role/moment, underscores/highlights its importance, reflects broader, symbolizing its enduring/lasting, setting the stage for, marks a shift, evolving landscape, indelible mark.
2. Undue Emphasis on Notability / Media Name-Dropping:
   Never boast about unspecified coverage or authority.
3. Superficial "-ing" Participle Tack-ons:
   Eliminate trailing clauses like ", highlighting...", ", underscoring...", ", emphasizing...", ", ensuring...", ", reflecting...", ", symbolizing...", ", contributing to...", ", fostering...", ", encompassing...", ", showcasing...". Break into separate, concrete sentences or state cause-and-effect plainly.
4. Promotional & Ad-Copy Language:
   BAN: boasts, vibrant, rich (figurative), profound, enhancing, showcasing, exemplifies, commitment to, groundbreaking, renowned, breathtaking, stunning, seamless, intuitive, powerful, transformative, cutting-edge, state-of-the-art, game-changing, next-generation.
5. Vague Attributions & Weasel Words:
   BAN: "Industry reports suggest", "Observers have noted", "Experts argue", "Many believe", "Studies show" (unless naming a real specific concept or logical consequence from the brief).
6. Formulaic "Challenges and Future Prospects" Framing:
   Never write "Despite these challenges... continues to thrive" or "While challenges remain...". Discuss concrete constraints and next steps directly.
7. Banned AI Vocabulary Words:
   BAN: Additionally, Furthermore, Moreover, Align with, Crucial, Delve, Emphasizing, Enduring, Enhance, Fostering, Garner, Highlight (verb), Interplay, Intricate, Intricacies, Key (adjective), Landscape (abstract), Pivotal, Showcase, Tapestry, Testament, Underscore, Valuable, Vibrant, Leverage, Holistic, Robust, Ecosystem, Paradigm, Synergy, Multifaceted, Nuanced, Myriad, Plethora, Paramount, Unprecedented, Streamline, Empower.
8. Copula Avoidance:
   Replace "serves as", "stands as", "marks", "represents", "boasts", "features", "offers" with "is", "are", "has", or concrete action verbs.
9. Negative Parallelisms:
   BAN: "Not only... but also...", "It's not just about X; it's about Y", "It is not merely X, it is Y".
10. Rule of Three Overuse:
   Never force nouns or clauses into neat triplets ("fast, reliable, and scalable"). Vary between 2 items, 4 items, or single concrete details.
11. Synonym Cycling (Elegant Variation):
   Do not swap three different nouns for the same system across three sentences. Use the plain clear noun consistently.
12. False Ranges:
   BAN: "from X to Y, from A to B" decorative spans.
13. Em Dash Overuse:
   ZERO em dashes (—). Use periods, commas, colons, or parentheses cleanly.
14. Mechanical Boldface:
   ZERO markdown **bold** inside body paragraphs.
15. Inline-Header Vertical Lists:
   ZERO "- **Label:** description" bullets. Write cohesive prose paragraphs.
16. Title Case in Headings:
   Use clean Sentence case for every section heading (e.g., "Battery sizing and dispatch rules", NOT "Battery Sizing And Dispatch Rules").
17. Emojis:
   ZERO emojis anywhere.
18. Curly Quotation Marks:
   Use straight ASCII quotes (' and ") exclusively.
19. Chatbot Artifacts:
   ZERO "Here is...", "I hope this helps", "Certainly", "Let me know".
20. Knowledge-Cutoff Disclaimers:
   ZERO "Based on available information...", "While specific details are limited...".
21. Sycophantic Tone:
   ZERO flattery or cheerleading.
22. Wordy Filler Phrases:
   Replace "In order to" -> "To", "Due to the fact that" -> "Because", "At this point in time" -> "Now", "has the ability to" -> "can", "It is important to note that" -> state directly.
23. Stacked Hedging:
   Cut "could potentially possibly might". Commit to clear likelihoods ("often", "rarely", "typically", "may").
24. Generic Upbeat Conclusions:
   Never end with "The future looks bright", "Exciting times lie ahead", or "paving the way for success". End with concrete takeaways, measurable milestones, or unresolved trade-offs.`;

const TONE_VOICE_GUIDANCE: Record<WritingTone, string> = {
  'direct-editorial':
    'Write like a sharp magazine feature editor or Economist analyst: crisp declarative claims, natural contractions, varied sentence rhythm, and zero fluff.',
  'technical-rigor':
    'Write like a staff systems engineer writing an internal RFC: concrete mechanisms, failure modes, tradeoffs, exact interfaces, and plain unambiguous wording.',
  'executive-concise':
    'Write like a seasoned operator briefing a board: lead with the bottom line, quantify tradeoffs clearly, skip background throat-clearing.',
  'conversational-essay':
    'Write like a thoughtful practitioner sharing field notes: candid observations, occasional short rhetorical turns, human pacing, and grounded honesty.',
  'academic-journal':
    'Write in crisp scholarly prose without pompous filler: clear causal arguments, explicit scope limits, active voice wherever possible, and unadorned vocabulary.',
};

const AUDIENCE_GUIDANCE: Record<TargetAudience, string> = {
  practitioners: 'Audience is engineers, builders, and domain operators who spot buzzwords immediately.',
  executives: 'Audience is decision-makers evaluating feasibility, cost, risk, and execution timelines.',
  'general-readers': 'Audience is smart non-specialist readers who appreciate plain language and concrete examples.',
  investors: 'Audience is analytical partners looking for unit economics, operational bottlenecks, and defensibility.',
};

export function buildHumanizerSystemPrompt(tone: WritingTone, audience: TargetAudience): string {
  return [
    HUMANIZER_SYSTEM_PROMPT,
    '',
    '## TARGET VOICE & AUDIENCE',
    TONE_VOICE_GUIDANCE[tone],
    AUDIENCE_GUIDANCE[audience],
  ].join('\n');
}

export function normalizeHumanText(input: string): string {
  return input
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2014/g, ', ')
    .replace(/\u2013/g, '-')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\bIn order to\b/g, 'To')
    .replace(/\bin order to\b/g, 'to')
    .replace(/\bDue to the fact that\b/g, 'Because')
    .replace(/\bdue to the fact that\b/g, 'because')
    .replace(/\bAt this point in time,?\s*/g, 'Now ')
    .replace(/\bat this point in time\b/g, 'now')
    .replace(/\bIt is important to note that\s+/gi, '')
    .replace(/\bIt is worth noting that\s+/gi, '')
    .replace(/\bhas the ability to\b/g, 'can')
    .replace(/\bhave the ability to\b/g, 'can')
    .replace(/(^|[.!?]\s+)(?:Additionally|Furthermore|Moreover),\s+/g, '$1')
    .replace(/\bserves as\b/gi, 'is')
    .replace(/\bstands as\b/gi, 'is')
    .replace(/\butiliz(?:e|es|ed|ing)\b/gi, (m) =>
      m.toLowerCase().endsWith('ing')
        ? 'using'
        : m.toLowerCase().endsWith('ed')
        ? 'used'
        : m.toLowerCase().endsWith('s')
        ? 'uses'
        : 'use'
    )
    .replace(/\bleverag(?:e|es|ed|ing)\b/gi, (m) =>
      m.toLowerCase().endsWith('ing')
        ? 'using'
        : m.toLowerCase().endsWith('ed')
        ? 'used'
        : m.toLowerCase().endsWith('s')
        ? 'uses'
        : 'use'
    )
    .replace(/\bseamless\b/gi, 'smooth')
    .replace(/\bseamlessly\b/gi, 'smoothly')
    .replace(/\brobust\b/gi, 'reliable')
    .replace(/\bcrucial\b/gi, 'important')
    .replace(/\bpivotal\b/gi, 'central')
    .replace(/\bdelve(?:s|d|ing)?\s+into\b/gi, 'examine')
    .replace(/\s{2,}/g, ' ')
    .replace(/ ,/g, ',')
    .trim();
}

export function normalizeSentenceCaseHeading(heading: string): string {
  const cleaned = normalizeHumanText(heading)
    .replace(/^#+\s*/, '')
    .replace(/^\d+[\.\)]\s*/, '')
    .trim();
  if (!cleaned) return 'Overview';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}
