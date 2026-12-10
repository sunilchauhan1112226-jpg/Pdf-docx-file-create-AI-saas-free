import fs from 'node:fs';
import { Router, type Request, type Response } from 'express';
import {
  buildFallbackDiagramSvg,
  processUploadedCoverImage,
  rasterizeCoverSvg,
  rasterizeDiagramSvg,
  type ProcessedCoverImage,
} from '../services/coverImage.ts';
import {
  cleanupTempExport,
  compileAndStoreTempFile,
  getTempExportRecord,
} from '../services/documentCompiler.ts';
import {
  computePageBudget,
  draftChapterBatch,
  draftDocumentComplete,
  enrichTopicBrief,
  GeminiServiceError,
  generateCoverAndDiagramsInSingleCall,
  getLastSuccessfulModel,
  humanizeDocumentBatched,
  humanizeRawText,
  planDocumentOutline,
} from '../services/gemini.ts';
import { computeHumanizerMetrics } from '../services/humanizerEngine.ts';
import type {
  CompiledDocumentResult,
  CoverMode,
  DesignBlueprint,
  DiagramKind,
  DocumentBlueprint,
  DocumentOutlinePlan,
  DocumentSection,
  DocumentTheme,
  ExportFormat,
  GenerateDocumentRequest,
  PipelineStage,
  PlannedChapter,
  SectionCallout,
  SectionTable,
  TargetAudience,
  WritingTone,
} from '../types/document.ts';

export const documentsRouter = Router();

const VALID_BLUEPRINTS = new Set<DocumentBlueprint>([
  'technical-proposal',
  'research-paper',
  'product-strategy',
  'case-study',
  'executive-whitepaper',
]);

const VALID_TONES = new Set<WritingTone>([
  'direct-editorial',
  'technical-rigor',
  'executive-concise',
  'conversational-essay',
  'academic-journal',
]);

const VALID_AUDIENCES = new Set<TargetAudience>([
  'practitioners',
  'executives',
  'general-readers',
  'investors',
]);

const VALID_THEMES = new Set<DocumentTheme>([
  'editorial',
  'swiss',
  'monograph',
  'executive',
  'modern-tech',
]);

function validateGeneratePayload(
  body: unknown,
  options: { requireCoverData?: boolean } = {}
): GenerateDocumentRequest {
  const { requireCoverData = true } = options;
  if (!body || typeof body !== 'object') {
    throw new GeminiServiceError('Request body must be a JSON object.', 400, 'INVALID_BODY');
  }
  const raw = body as Record<string, unknown>;
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  const description = typeof raw.description === 'string' ? raw.description.trim() : '';
  const format: ExportFormat = raw.format === 'docx' ? 'docx' : 'pdf';
  const coverMode: CoverMode = raw.coverMode === 'upload' ? 'upload' : 'auto';
  const uploadedCoverDataUrl =
    typeof raw.uploadedCoverDataUrl === 'string' ? raw.uploadedCoverDataUrl : undefined;

  const rawPages = typeof raw.targetPages === 'number' ? raw.targetPages : Number(raw.targetPages ?? 5);
  const targetPages = Number.isFinite(rawPages) ? Math.min(15, Math.max(2, Math.round(rawPages))) : 5;

  const blueprint: DocumentBlueprint = VALID_BLUEPRINTS.has(raw.blueprint as DocumentBlueprint)
    ? (raw.blueprint as DocumentBlueprint)
    : 'technical-proposal';

  const tone: WritingTone = VALID_TONES.has(raw.tone as WritingTone)
    ? (raw.tone as WritingTone)
    : 'direct-editorial';

  const audience: TargetAudience = VALID_AUDIENCES.has(raw.audience as TargetAudience)
    ? (raw.audience as TargetAudience)
    : 'practitioners';

  const theme: DocumentTheme = VALID_THEMES.has(raw.theme as DocumentTheme)
    ? (raw.theme as DocumentTheme)
    : 'editorial';

  const includeDiagrams = typeof raw.includeDiagrams === 'boolean' ? raw.includeDiagrams : true;
  const diagramCountOverride =
    typeof raw.diagramCountOverride === 'number' && Number.isFinite(raw.diagramCountOverride)
      ? Math.min(7, Math.max(0, Math.round(raw.diagramCountOverride)))
      : undefined;
  const authorName =
    typeof raw.authorName === 'string' && raw.authorName.trim()
      ? raw.authorName.trim().slice(0, 80)
      : undefined;
  const submittedBy =
    typeof raw.submittedBy === 'string' && raw.submittedBy.trim()
      ? raw.submittedBy.trim().slice(0, 80)
      : authorName;
  const submittedTo =
    typeof raw.submittedTo === 'string' && raw.submittedTo.trim()
      ? raw.submittedTo.trim().slice(0, 80)
      : undefined;
  const classGrade =
    typeof raw.classGrade === 'string' && raw.classGrade.trim()
      ? raw.classGrade.trim().slice(0, 60)
      : undefined;
  const subject =
    typeof raw.subject === 'string' && raw.subject.trim()
      ? raw.subject.trim().slice(0, 80)
      : undefined;
  const rollNumber =
    typeof raw.rollNumber === 'string' && raw.rollNumber.trim()
      ? raw.rollNumber.trim().slice(0, 50)
      : undefined;
  const submissionDate =
    typeof raw.submissionDate === 'string' && raw.submissionDate.trim()
      ? raw.submissionDate.trim().slice(0, 50)
      : undefined;
  const customInstructions =
    typeof raw.customInstructions === 'string' && raw.customInstructions.trim()
      ? raw.customInstructions.trim().slice(0, 1000)
      : undefined;

  if (!title || title.length < 2) {
    throw new GeminiServiceError('Please provide a project title (at least 2 characters).', 400, 'INVALID_TITLE');
  }
  if (title.length > 160) {
    throw new GeminiServiceError('Project title must be 160 characters or fewer.', 400, 'TITLE_TOO_LONG');
  }
  if (!description || description.length < 15) {
    throw new GeminiServiceError(
      'Please describe your project idea in at least 15 characters so the pipeline has context.',
      400,
      'DESCRIPTION_TOO_SHORT'
    );
  }
  if (description.length > 8000) {
    throw new GeminiServiceError(
      'Project description must be 8,000 characters or fewer.',
      400,
      'DESCRIPTION_TOO_LONG'
    );
  }
  if (requireCoverData && coverMode === 'upload' && !uploadedCoverDataUrl) {
    throw new GeminiServiceError(
      'Please upload a cover image or switch to Auto-generate Cover.',
      400,
      'MISSING_COVER_UPLOAD'
    );
  }

  return {
    title,
    description,
    format,
    coverMode,
    uploadedCoverDataUrl,
    targetPages,
    blueprint,
    tone,
    audience,
    theme,
    includeDiagrams,
    diagramCountOverride,
    authorName,
    submittedBy,
    submittedTo,
    classGrade,
    subject,
    rollNumber,
    submissionDate,
    customInstructions,
  };
}

function sendSseEvent(res: Response, event: string, data: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function emitStage(res: Response, stage: PipelineStage, message: string): void {
  sendSseEvent(res, 'progress', { stage, message });
}

documentsRouter.post('/documents/generate', async (req: Request, res: Response) => {
  let payload: GenerateDocumentRequest;
  try {
    payload = validateGeneratePayload(req.body);
  } catch (err) {
    const status = err instanceof GeminiServiceError ? err.statusCode : 400;
    const message = err instanceof Error ? err.message : 'Invalid request payload.';
    res.status(status).json({ error: message });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let aborted = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      aborted = true;
    }
  });

  const keepalive = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) {
      res.write(': keepalive\n\n');
    }
  }, 8000);
  keepalive.unref();

  try {
    // Stage 1: Outline + Drafting (1 call for <=8 pages)
    const budget = computePageBudget(
      payload.targetPages,
      payload.includeDiagrams,
      payload.diagramCountOverride
    );
    emitStage(
      res,
      'drafting',
      `Drafting ${budget.sectionCount}-chapter manuscript for ~${budget.targetPages} pages...`
    );

    const draftedBundle = await draftDocumentComplete(payload, budget, (msg) =>
      emitStage(res, 'drafting', msg)
    );
    if (aborted) return;

    // Stage 2: Humanizer v2.1.1 Pass (1 call for <=8 chapters)
    emitStage(
      res,
      'humanizing',
      'Removing AI patterns, varying sentence burstiness, and polishing voice...'
    );
    const humanized = await humanizeDocumentBatched(
      draftedBundle.subtitle,
      draftedBundle.executiveSummary,
      draftedBundle.sections,
      payload.tone,
      payload.audience,
      (msg) => emitStage(res, 'humanizing', msg)
    );
    if (aborted) return;

    // Stage 3: Cover Artwork & Optional Inline Chapter Diagrams
    emitStage(
      res,
      'cover',
      payload.coverMode === 'upload'
        ? 'Optimizing your uploaded cover image for print...'
        : 'Designing custom cover illustration and chapter figures...'
    );

    const finalSections: DocumentSection[] = humanized.sections.map((sec) => ({
      heading: sec.heading,
      ...(sec.subheading ? { subheading: sec.subheading } : {}),
      paragraphs: sec.paragraphs,
      ...(sec.callout ? { callout: sec.callout } : {}),
      ...(sec.table ? { table: sec.table } : {}),
    }));

    const diagramRequests: Array<{
      sectionIndex: number;
      heading: string;
      kind: DiagramKind;
      brief: string;
    }> = [];

    if (payload.includeDiagrams) {
      draftedBundle.chapters.forEach((ch, idx) => {
        if (ch.includeDiagram && finalSections[idx]) {
          diagramRequests.push({
            sectionIndex: idx,
            heading: finalSections[idx].heading,
            kind: ch.diagramKind ?? 'architecture',
            brief: ch.diagramBrief || `Visual diagram for ${finalSections[idx].heading}`,
          });
        }
      });
    }

    const needCoverSvg = payload.coverMode !== 'upload';
    const visualBundle = await generateCoverAndDiagramsInSingleCall({
      title: draftedBundle.title,
      visualConcept: draftedBundle.coverVisualConcept,
      theme: payload.theme,
      designBlueprint: draftedBundle.designBlueprint,
      needCoverSvg,
      diagramRequests,
      onStatusUpdate: (msg) => emitStage(res, 'cover', msg),
    });
    if (aborted) return;

    let processedCover: ProcessedCoverImage;
    if (payload.coverMode === 'upload' && payload.uploadedCoverDataUrl) {
      processedCover = await processUploadedCoverImage(payload.uploadedCoverDataUrl);
    } else if (visualBundle.coverSvg) {
      processedCover = await rasterizeCoverSvg(visualBundle.coverSvg);
    } else {
      throw new GeminiServiceError('Cover illustration did not return valid SVG markup.', 502, 'INVALID_SVG');
    }

    for (const reqDiag of diagramRequests) {
      const targetSec = finalSections[reqDiag.sectionIndex];
      const chapterMeta = draftedBundle.chapters[reqDiag.sectionIndex];
      if (!targetSec) continue;
      const diag = visualBundle.diagrams.find((d) => d.sectionIndex === reqDiag.sectionIndex);
      let raster: ProcessedCoverImage | null = null;
      if (diag?.svg) {
        try {
          raster = await rasterizeDiagramSvg(diag.svg);
        } catch {
          raster = null;
        }
      }
      if (!raster) {
        const fallbackSvg = buildFallbackDiagramSvg({
          heading: reqDiag.heading,
          kind: reqDiag.kind,
          primaryHex: draftedBundle.designBlueprint?.primaryHex,
          secondaryHex: draftedBundle.designBlueprint?.secondaryHex,
        });
        raster = await rasterizeDiagramSvg(fallbackSvg).catch(() => null);
      }
      if (raster) {
        targetSec.diagram = {
          title: targetSec.heading,
          caption: chapterMeta?.diagramCaption || targetSec.heading,
          kind: reqDiag.kind,
          dataUrl: raster.dataUrl,
          width: raster.width,
          height: raster.height,
        };
      }
    }
    if (aborted) return;

    // Stage 4: Document Compilation
    emitStage(
      res,
      'compiling',
      `Typesetting cover page, figures, and compiling .${payload.format} file...`
    );

    const humanizerMetrics = computeHumanizerMetrics(
      humanized.subtitle,
      humanized.executiveSummary,
      finalSections
    );

    const generatedDateLabel = new Date().toLocaleDateString('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    });

    const tempRecord = await compileAndStoreTempFile({
      title: draftedBundle.title,
      subtitle: humanized.subtitle,
      authorName: payload.authorName,
      submittedBy: payload.submittedBy,
      submittedTo: payload.submittedTo,
      classGrade: payload.classGrade,
      subject: payload.subject,
      rollNumber: payload.rollNumber,
      submissionDate: payload.submissionDate,
      targetPages: payload.targetPages,
      blueprint: payload.blueprint,
      theme: payload.theme,
      designBlueprint: draftedBundle.designBlueprint,
      executiveSummary: humanized.executiveSummary,
      sections: finalSections,
      cover: processedCover,
      format: payload.format,
      wordCount: humanizerMetrics.wordCount,
      readingTimeMinutes: humanizerMetrics.readingTimeMinutes,
      generatedDateLabel,
    });
    if (aborted) {
      cleanupTempExport(tempRecord.token);
      return;
    }

    const result: CompiledDocumentResult = {
      title: draftedBundle.title,
      subtitle: humanized.subtitle,
      authorName: payload.authorName,
      submittedBy: payload.submittedBy,
      submittedTo: payload.submittedTo,
      classGrade: payload.classGrade,
      subject: payload.subject,
      rollNumber: payload.rollNumber,
      submissionDate: payload.submissionDate,
      blueprint: payload.blueprint,
      tone: payload.tone,
      audience: payload.audience,
      theme: payload.theme,
      designBlueprint: draftedBundle.designBlueprint,
      targetPages: budget.targetPages,
      actualPdfPages: tempRecord.pageCount,
      executiveSummary: humanized.executiveSummary,
      sections: finalSections,
      changesSummary: humanized.changesSummary,
      humanizerMetrics,
      coverDataUrl: processedCover.dataUrl,
      format: payload.format,
      fileName: tempRecord.fileName,
      fileSizeBytes: tempRecord.sizeBytes,
      wordCount: humanizerMetrics.wordCount,
      readingTimeMinutes: humanizerMetrics.readingTimeMinutes,
      downloadToken: tempRecord.token,
      downloadUrl: `/api/documents/download/${tempRecord.token}`,
      ...(tempRecord.inlineBase64
        ? { fileBase64: tempRecord.inlineBase64, mimeType: tempRecord.mimeType }
        : {}),
      generatedAt: generatedDateLabel,
    };

    sendSseEvent(res, 'complete', result);
    res.end();
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'An unexpected error occurred during document generation.';
    const code = err instanceof GeminiServiceError ? err.code : 'PIPELINE_ERROR';
    sendSseEvent(res, 'error', { message, code });
    res.end();
  } finally {
    clearInterval(keepalive);
  }
});

documentsRouter.post('/humanize', async (req: Request, res: Response) => {
  try {
    const { text, tone, audience } = req.body ?? {};
    if (typeof text !== 'string' || text.trim().length < 10) {
      res.status(400).json({ error: 'Please provide at least 10 characters of text to humanize.' });
      return;
    }
    if (text.length > 15000) {
      res.status(400).json({ error: 'Input text must be 15,000 characters or fewer.' });
      return;
    }

    const safeTone: WritingTone = VALID_TONES.has(tone as WritingTone)
      ? (tone as WritingTone)
      : 'direct-editorial';
    const safeAudience: TargetAudience = VALID_AUDIENCES.has(audience as TargetAudience)
      ? (audience as TargetAudience)
      : 'practitioners';

    const result = await humanizeRawText(text.trim(), safeTone, safeAudience);
    res.json(result);
  } catch (err) {
    const status = err instanceof GeminiServiceError ? err.statusCode : 500;
    const message = err instanceof Error ? err.message : 'Humanization failed.';
    res.status(status).json({ error: message });
  }
});

documentsRouter.post('/documents/enrich-brief', async (req: Request, res: Response) => {
  try {
    const { title, description, blueprint, subject, audience } = req.body ?? {};
    if (typeof title !== 'string' || title.trim().length < 2) {
      res.status(400).json({ error: 'Please enter a project title before researching the topic.' });
      return;
    }

    const safeBlueprint: DocumentBlueprint = VALID_BLUEPRINTS.has(blueprint as DocumentBlueprint)
      ? (blueprint as DocumentBlueprint)
      : 'technical-proposal';
    const safeAudience: TargetAudience = VALID_AUDIENCES.has(audience as TargetAudience)
      ? (audience as TargetAudience)
      : 'practitioners';

    const result = await enrichTopicBrief({
      title: title.trim().slice(0, 160),
      description: typeof description === 'string' ? description.trim().slice(0, 4000) : undefined,
      blueprint: safeBlueprint,
      subject: typeof subject === 'string' ? subject.trim().slice(0, 80) : undefined,
      audience: safeAudience,
    });
    res.json(result);
  } catch (err) {
    const status = err instanceof GeminiServiceError ? err.statusCode : 500;
    const message = err instanceof Error ? err.message : 'Failed to research topic brief.';
    res.status(status).json({ error: message });
  }
});

documentsRouter.post('/documents/draft', async (req: Request, res: Response) => {
  try {
    const payload = validateGeneratePayload(req.body, { requireCoverData: false });
    const preferredModel =
      typeof req.body?.preferredModel === 'string' ? req.body.preferredModel : undefined;
    const budget = computePageBudget(
      payload.targetPages,
      payload.includeDiagrams,
      payload.diagramCountOverride
    );

    if (budget.targetPages <= 8) {
      const drafted = await draftDocumentComplete(payload, budget, undefined, preferredModel);
      res.json({
        mode: 'complete' as const,
        targetPages: budget.targetPages,
        budget,
        ...drafted,
        modelUsed: getLastSuccessfulModel(),
      });
      return;
    }

    const plan = await planDocumentOutline(payload, budget, undefined, preferredModel);
    res.json({
      mode: 'outline' as const,
      targetPages: budget.targetPages,
      budget,
      plan,
      modelUsed: getLastSuccessfulModel(),
    });
  } catch (err) {
    const status = err instanceof GeminiServiceError ? err.statusCode : 500;
    const message = err instanceof Error ? err.message : 'Failed to draft document content.';
    res.status(status).json({ error: message });
  }
});

documentsRouter.post('/documents/draft-batch', async (req: Request, res: Response) => {
  try {
    const payload = validateGeneratePayload(req.body, { requireCoverData: false });
    const plan = req.body?.plan as DocumentOutlinePlan | undefined;
    const batch = req.body?.batch as PlannedChapter[] | undefined;
    const preferredModel =
      typeof req.body?.preferredModel === 'string' ? req.body.preferredModel : undefined;

    if (!plan || typeof plan.title !== 'string' || !Array.isArray(batch) || batch.length === 0) {
      res.status(400).json({ error: 'Invalid chapter batch request.' });
      return;
    }

    const budget = computePageBudget(
      payload.targetPages,
      payload.includeDiagrams,
      payload.diagramCountOverride
    );
    const sections = await draftChapterBatch(
      payload,
      plan,
      batch,
      budget,
      undefined,
      preferredModel
    );

    res.json({
      sections,
      modelUsed: getLastSuccessfulModel(),
    });
  } catch (err) {
    const status = err instanceof GeminiServiceError ? err.statusCode : 500;
    const message = err instanceof Error ? err.message : 'Failed to draft chapter batch.';
    res.status(status).json({ error: message });
  }
});

documentsRouter.post('/documents/humanize-batch', async (req: Request, res: Response) => {
  try {
    const {
      subtitle,
      executiveSummary,
      sections,
      tone,
      audience,
      preferredModel,
    } = req.body ?? {};

    if (!Array.isArray(sections) || sections.length === 0) {
      res.status(400).json({ error: 'No sections provided for humanization.' });
      return;
    }

    const safeSections = sections
      .filter(
        (s: unknown): s is {
          heading: string;
          subheading?: string;
          paragraphs: string[];
          callout?: SectionCallout;
          table?: SectionTable;
        } =>
          Boolean(s) &&
          typeof (s as { heading?: unknown }).heading === 'string' &&
          Array.isArray((s as { paragraphs?: unknown }).paragraphs)
      )
      .map((s) => ({
        heading: s.heading.trim(),
        ...(typeof s.subheading === 'string' && s.subheading.trim()
          ? { subheading: s.subheading.trim() }
          : {}),
        paragraphs: s.paragraphs.map((p) => String(p).trim()).filter(Boolean),
        ...(s.callout && typeof s.callout.title === 'string' && typeof s.callout.body === 'string'
          ? { callout: s.callout }
          : {}),
        ...(s.table && Array.isArray(s.table.headers) && Array.isArray(s.table.rows)
          ? { table: s.table }
          : {}),
      }))
      .filter((s) => s.paragraphs.length > 0);

    if (safeSections.length === 0) {
      res.status(400).json({ error: 'Sections contain no valid paragraphs.' });
      return;
    }

    const safeTone: WritingTone = VALID_TONES.has(tone as WritingTone)
      ? (tone as WritingTone)
      : 'direct-editorial';
    const safeAudience: TargetAudience = VALID_AUDIENCES.has(audience as TargetAudience)
      ? (audience as TargetAudience)
      : 'practitioners';

    const humanized = await humanizeDocumentBatched(
      typeof subtitle === 'string' ? subtitle : '',
      typeof executiveSummary === 'string' ? executiveSummary : '',
      safeSections,
      safeTone,
      safeAudience,
      undefined,
      typeof preferredModel === 'string' ? preferredModel : undefined
    );

    res.json({
      ...humanized,
      modelUsed: getLastSuccessfulModel(),
    });
  } catch (err) {
    const status = err instanceof GeminiServiceError ? err.statusCode : 500;
    const message = err instanceof Error ? err.message : 'Failed to humanize document batch.';
    res.status(status).json({ error: message });
  }
});

documentsRouter.post('/documents/cover', async (req: Request, res: Response) => {
  try {
    const {
      title,
      coverVisualConcept,
      theme,
      designBlueprint,
      coverMode,
      uploadedCoverDataUrl,
      diagramRequests,
      preferredModel,
    } = req.body ?? {};

    if (typeof title !== 'string' || !title.trim()) {
      res.status(400).json({ error: 'Document title is required to generate cover visuals.' });
      return;
    }

    const safeTheme: DocumentTheme = VALID_THEMES.has(theme as DocumentTheme)
      ? (theme as DocumentTheme)
      : 'editorial';
    const safeCoverMode: CoverMode = coverMode === 'upload' ? 'upload' : 'auto';
    const safeDesignBlueprint: DesignBlueprint | undefined =
      designBlueprint && typeof designBlueprint === 'object'
        ? (designBlueprint as DesignBlueprint)
        : undefined;

    if (safeCoverMode === 'upload' && (typeof uploadedCoverDataUrl !== 'string' || !uploadedCoverDataUrl)) {
      res.status(400).json({ error: 'Please upload a cover image or switch to Auto-generate Cover.' });
      return;
    }

    const safeDiagramRequests: Array<{
      sectionIndex: number;
      heading: string;
      kind: DiagramKind;
      brief: string;
      caption?: string;
    }> = Array.isArray(diagramRequests)
      ? diagramRequests
          .filter(
            (d: unknown): d is { sectionIndex: number; heading: string; kind: DiagramKind; brief: string; caption?: string } =>
              Boolean(d) &&
              typeof (d as { sectionIndex?: unknown }).sectionIndex === 'number' &&
              typeof (d as { heading?: unknown }).heading === 'string'
          )
          .slice(0, 7)
      : [];

    const needCoverSvg = safeCoverMode !== 'upload';
    const visualBundle = await generateCoverAndDiagramsInSingleCall({
      title: title.trim(),
      visualConcept:
        typeof coverVisualConcept === 'string' && coverVisualConcept.trim()
          ? coverVisualConcept.trim()
          : title.trim(),
      theme: safeTheme,
      designBlueprint: safeDesignBlueprint,
      needCoverSvg,
      diagramRequests: safeDiagramRequests.map((d) => ({
        sectionIndex: d.sectionIndex,
        heading: d.heading,
        kind: d.kind ?? 'architecture',
        brief: d.brief || `Visual diagram for ${d.heading}`,
      })),
      preferredModel: typeof preferredModel === 'string' ? preferredModel : undefined,
    });

    let processedCover: ProcessedCoverImage;
    if (safeCoverMode === 'upload' && typeof uploadedCoverDataUrl === 'string') {
      processedCover = await processUploadedCoverImage(uploadedCoverDataUrl);
    } else if (visualBundle.coverSvg) {
      processedCover = await rasterizeCoverSvg(visualBundle.coverSvg);
    } else {
      throw new GeminiServiceError('Cover illustration did not return valid SVG markup.', 502, 'INVALID_SVG');
    }

    const renderedDiagrams: Array<{
      sectionIndex: number;
      title: string;
      caption: string;
      kind: DiagramKind;
      dataUrl: string;
      width: number;
      height: number;
    }> = [];

    for (const reqMeta of safeDiagramRequests) {
      const diag = visualBundle.diagrams.find((d) => d.sectionIndex === reqMeta.sectionIndex);
      let raster: ProcessedCoverImage | null = null;
      if (diag?.svg) {
        try {
          raster = await rasterizeDiagramSvg(diag.svg);
        } catch {
          raster = null;
        }
      }
      if (!raster) {
        const fallbackSvg = buildFallbackDiagramSvg({
          heading: reqMeta.heading,
          kind: reqMeta.kind ?? 'architecture',
          primaryHex: safeDesignBlueprint?.primaryHex,
          secondaryHex: safeDesignBlueprint?.secondaryHex,
        });
        raster = await rasterizeDiagramSvg(fallbackSvg).catch(() => null);
      }
      if (raster) {
        renderedDiagrams.push({
          sectionIndex: reqMeta.sectionIndex,
          title: reqMeta.heading,
          caption: reqMeta.caption || reqMeta.heading,
          kind: reqMeta.kind ?? 'architecture',
          dataUrl: raster.dataUrl,
          width: raster.width,
          height: raster.height,
        });
      }
    }

    res.json({
      coverDataUrl: processedCover.dataUrl,
      diagrams: renderedDiagrams,
      modelUsed: getLastSuccessfulModel(),
    });
  } catch (err) {
    const status = err instanceof GeminiServiceError ? err.statusCode : 500;
    const message = err instanceof Error ? err.message : 'Failed to design cover and figures.';
    res.status(status).json({ error: message });
  }
});

documentsRouter.post('/documents/export', async (req: Request, res: Response) => {
  try {
    const {
      title,
      subtitle,
      authorName,
      submittedBy,
      submittedTo,
      classGrade,
      subject,
      rollNumber,
      submissionDate,
      targetPages,
      blueprint,
      theme,
      designBlueprint,
      executiveSummary,
      sections,
      coverDataUrl,
      format,
    } = req.body ?? {};

    if (typeof title !== 'string' || !title.trim()) {
      res.status(400).json({ error: 'Missing document title for export.' });
      return;
    }
    if (!Array.isArray(sections) || sections.length === 0) {
      res.status(400).json({ error: 'Document has no sections to export.' });
      return;
    }
    if (typeof coverDataUrl !== 'string' || !coverDataUrl.startsWith('data:image/')) {
      res.status(400).json({ error: 'Missing valid cover image data.' });
      return;
    }

    const exportFormat: ExportFormat = format === 'docx' ? 'docx' : 'pdf';
    const safeBlueprint: DocumentBlueprint = VALID_BLUEPRINTS.has(blueprint as DocumentBlueprint)
      ? (blueprint as DocumentBlueprint)
      : 'technical-proposal';
    const safeTheme: DocumentTheme = VALID_THEMES.has(theme as DocumentTheme)
      ? (theme as DocumentTheme)
      : 'editorial';
    const safeDesignBlueprint: DesignBlueprint | undefined =
      designBlueprint && typeof designBlueprint === 'object'
        ? (designBlueprint as DesignBlueprint)
        : undefined;
    const processedCover = await processUploadedCoverImage(coverDataUrl);

    const safeSections: DocumentSection[] = sections
      .filter(
        (s: unknown): s is DocumentSection =>
          Boolean(s) &&
          typeof (s as DocumentSection).heading === 'string' &&
          Array.isArray((s as DocumentSection).paragraphs)
      )
      .map((s) => ({
        heading: s.heading.trim(),
        ...(typeof s.subheading === 'string' && s.subheading.trim()
          ? { subheading: s.subheading.trim() }
          : {}),
        paragraphs: s.paragraphs.map((p) => String(p).trim()).filter(Boolean),
        ...(s.callout && typeof s.callout.title === 'string' && typeof s.callout.body === 'string'
          ? { callout: { title: s.callout.title.trim(), body: s.callout.body.trim() } }
          : {}),
        ...(s.table && Array.isArray(s.table.headers) && Array.isArray(s.table.rows)
          ? {
              table: {
                ...(typeof s.table.caption === 'string' && s.table.caption.trim()
                  ? { caption: s.table.caption.trim() }
                  : {}),
                headers: s.table.headers.map((h) => String(h).trim()).filter(Boolean),
                rows: s.table.rows.map((r) =>
                  Array.isArray(r) ? r.map((cell) => String(cell ?? '').trim()) : []
                ),
              },
            }
          : {}),
        diagram:
          s.diagram && typeof s.diagram.dataUrl === 'string' && s.diagram.dataUrl.startsWith('data:image/png;base64,')
            ? s.diagram
            : undefined,
      }));

    const safeSubtitle = typeof subtitle === 'string' ? subtitle.trim() : '';
    const safeSummary = typeof executiveSummary === 'string' ? executiveSummary.trim() : '';
    const metrics = computeHumanizerMetrics(safeSubtitle, safeSummary, safeSections);
    const generatedDateLabel = new Date().toLocaleDateString('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    });

    const parsedTargetPages =
      typeof targetPages === 'number' && Number.isFinite(targetPages)
        ? Math.max(1, Math.min(20, Math.round(targetPages)))
        : undefined;

    const safeAuthor =
      typeof authorName === 'string' && authorName.trim() ? authorName.trim().slice(0, 80) : undefined;
    const safeSubmittedBy =
      typeof submittedBy === 'string' && submittedBy.trim()
        ? submittedBy.trim().slice(0, 80)
        : safeAuthor;
    const safeSubmittedTo =
      typeof submittedTo === 'string' && submittedTo.trim() ? submittedTo.trim().slice(0, 80) : undefined;
    const safeClassGrade =
      typeof classGrade === 'string' && classGrade.trim() ? classGrade.trim().slice(0, 60) : undefined;
    const safeSubject =
      typeof subject === 'string' && subject.trim() ? subject.trim().slice(0, 80) : undefined;
    const safeRollNumber =
      typeof rollNumber === 'string' && rollNumber.trim() ? rollNumber.trim().slice(0, 50) : undefined;
    const safeSubmissionDate =
      typeof submissionDate === 'string' && submissionDate.trim()
        ? submissionDate.trim().slice(0, 50)
        : undefined;

    const record = await compileAndStoreTempFile({
      title: title.trim(),
      subtitle: safeSubtitle,
      authorName: safeAuthor,
      submittedBy: safeSubmittedBy,
      submittedTo: safeSubmittedTo,
      classGrade: safeClassGrade,
      subject: safeSubject,
      rollNumber: safeRollNumber,
      submissionDate: safeSubmissionDate,
      targetPages: parsedTargetPages,
      blueprint: safeBlueprint,
      theme: safeTheme,
      designBlueprint: safeDesignBlueprint,
      executiveSummary: safeSummary,
      sections: safeSections,
      cover: processedCover,
      format: exportFormat,
      wordCount: metrics.wordCount,
      readingTimeMinutes: metrics.readingTimeMinutes,
      generatedDateLabel,
    });

    res.json({
      format: exportFormat,
      fileName: record.fileName,
      fileSizeBytes: record.sizeBytes,
      pageCount: record.pageCount,
      targetPages: parsedTargetPages,
      actualPdfPages: record.pageCount,
      submittedBy: safeSubmittedBy,
      submittedTo: safeSubmittedTo,
      classGrade: safeClassGrade,
      subject: safeSubject,
      rollNumber: safeRollNumber,
      submissionDate: safeSubmissionDate,
      designBlueprint: safeDesignBlueprint,
      wordCount: metrics.wordCount,
      readingTimeMinutes: metrics.readingTimeMinutes,
      humanizerMetrics: metrics,
      generatedAt: generatedDateLabel,
      downloadToken: record.token,
      downloadUrl: `/api/documents/download/${record.token}`,
      ...(record.inlineBase64
        ? { fileBase64: record.inlineBase64, mimeType: record.mimeType }
        : {}),
    });
  } catch (err) {
    const status = err instanceof GeminiServiceError ? err.statusCode : 500;
    const message = err instanceof Error ? err.message : 'Failed to compile alternate format.';
    res.status(status).json({ error: message });
  }
});

documentsRouter.get('/documents/download/:token', (req: Request, res: Response) => {
  const tokenParam = Array.isArray(req.params.token) ? req.params.token[0] : req.params.token;
  const record = getTempExportRecord(tokenParam ?? '');

  if (!record) {
    res.status(404).json({
      error: 'Download link has expired or was already downloaded. Use the export controls to re-compile.',
    });
    return;
  }

  res.setHeader('Content-Type', record.mimeType);
  res.setHeader('Content-Disposition', `attachment; filename="${record.fileName}"`);
  res.setHeader('Content-Length', String(record.sizeBytes));
  res.setHeader('Cache-Control', 'no-store');

  const stream = fs.createReadStream(record.filePath);
  stream.on('error', () => {
    cleanupTempExport(record.token);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to stream generated document.' });
    }
  });

  res.on('finish', () => {
    cleanupTempExport(record.token);
  });
  res.on('close', () => {
    cleanupTempExport(record.token);
  });

  stream.pipe(res);
});
