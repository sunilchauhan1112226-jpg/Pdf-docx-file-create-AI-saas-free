import fs from 'node:fs';
import { Router, type Request, type Response } from 'express';
import {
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
  GeminiServiceError,
  generateEditorialCoverSvg,
  generateSectionDiagramSvg,
  humanizeDocumentBatched,
  humanizeRawText,
  planDocumentOutline,
} from '../services/gemini.ts';
import { computeHumanizerMetrics } from '../services/humanizerEngine.ts';
import type {
  CompiledDocumentResult,
  CoverMode,
  DocumentBlueprint,
  DocumentSection,
  DocumentTheme,
  ExportFormat,
  GenerateDocumentRequest,
  PipelineStage,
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

const VALID_THEMES = new Set<DocumentTheme>(['editorial', 'swiss', 'monograph']);

function validateGeneratePayload(body: unknown): GenerateDocumentRequest {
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
  const authorName =
    typeof raw.authorName === 'string' && raw.authorName.trim()
      ? raw.authorName.trim().slice(0, 80)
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
  if (coverMode === 'upload' && !uploadedCoverDataUrl) {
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
    authorName,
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
    // Stage 1: Outline Planning + Chapter Batch Drafting
    const budget = computePageBudget(payload.targetPages, payload.includeDiagrams);
    emitStage(
      res,
      'drafting',
      `Planning ${budget.sectionCount}-chapter outline for a ${budget.targetPages}-page document...`
    );

    const plan = await planDocumentOutline(payload, budget, (msg) =>
      emitStage(res, 'drafting', msg)
    );
    if (aborted) return;

    emitStage(
      res,
      'drafting',
      `Drafting ${plan.chapters.length} chapters (~${budget.totalBodyWords.toLocaleString()} words)...`
    );

    const batchSize = 5;
    const chapterBatches = [];
    for (let i = 0; i < plan.chapters.length; i += batchSize) {
      chapterBatches.push(plan.chapters.slice(i, i + batchSize));
    }

    const draftedSections: Array<{ heading: string; paragraphs: string[] }> = [];
    for (let bIdx = 0; bIdx < chapterBatches.length; bIdx++) {
      if (aborted) return;
      if (chapterBatches.length > 1) {
        emitStage(
          res,
          'drafting',
          `Drafting chapter batch ${bIdx + 1} of ${chapterBatches.length}...`
        );
      }
      const drafted = await draftChapterBatch(
        payload,
        plan,
        chapterBatches[bIdx],
        budget,
        (msg) => emitStage(res, 'drafting', msg)
      );
      draftedSections.push(...drafted);
    }
    if (aborted) return;

    // Stage 2: Humanization Pass (Humanizer v2.1.1 + Targeted Audit Rewrite)
    emitStage(
      res,
      'humanizing',
      'Removing AI patterns, varying sentence burstiness, and polishing voice...'
    );
    const humanized = await humanizeDocumentBatched(
      plan.subtitle,
      plan.executiveSummary,
      draftedSections,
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

    let processedCover: ProcessedCoverImage;
    if (payload.coverMode === 'upload' && payload.uploadedCoverDataUrl) {
      processedCover = await processUploadedCoverImage(payload.uploadedCoverDataUrl);
    } else {
      const svgMarkup = await generateEditorialCoverSvg(
        plan.title,
        plan.coverVisualConcept,
        payload.theme,
        (msg) => emitStage(res, 'cover', msg)
      );
      processedCover = await rasterizeCoverSvg(svgMarkup);
    }
    if (aborted) return;

    const finalSections: DocumentSection[] = humanized.sections.map((sec) => ({
      heading: sec.heading,
      paragraphs: sec.paragraphs,
    }));

    if (payload.includeDiagrams) {
      const diagramJobs = plan.chapters
        .map((ch, idx) => ({ ch, idx }))
        .filter(({ ch, idx }) => ch.includeDiagram && finalSections[idx]);

      for (let dIdx = 0; dIdx < diagramJobs.length; dIdx++) {
        if (aborted) return;
        const { ch, idx } = diagramJobs[dIdx];
        emitStage(
          res,
          'cover',
          `Generating inline technical diagram ${dIdx + 1} of ${diagramJobs.length}...`
        );
        try {
          const diagramSvg = await generateSectionDiagramSvg(
            plan.title,
            finalSections[idx].heading,
            ch.diagramKind ?? 'architecture',
            ch.diagramBrief || `Visual diagram for ${finalSections[idx].heading}`,
            payload.theme
          );
          const raster = await rasterizeDiagramSvg(diagramSvg);
          finalSections[idx].diagram = {
            title: finalSections[idx].heading,
            caption: ch.diagramCaption || finalSections[idx].heading,
            kind: ch.diagramKind ?? 'architecture',
            dataUrl: raster.dataUrl,
            width: raster.width,
            height: raster.height,
          };
        } catch {
          // Skip individual diagram if SVG fails to rasterize cleanly
        }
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
      title: plan.title,
      subtitle: humanized.subtitle,
      authorName: payload.authorName,
      blueprint: payload.blueprint,
      theme: payload.theme,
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
      title: plan.title,
      subtitle: humanized.subtitle,
      authorName: payload.authorName,
      blueprint: payload.blueprint,
      tone: payload.tone,
      audience: payload.audience,
      theme: payload.theme,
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

documentsRouter.post('/documents/export', async (req: Request, res: Response) => {
  try {
    const {
      title,
      subtitle,
      authorName,
      blueprint,
      theme,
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
        paragraphs: s.paragraphs.map((p) => String(p).trim()).filter(Boolean),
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

    const record = await compileAndStoreTempFile({
      title: title.trim(),
      subtitle: safeSubtitle,
      authorName: typeof authorName === 'string' && authorName.trim() ? authorName.trim().slice(0, 80) : undefined,
      blueprint: safeBlueprint,
      theme: safeTheme,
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
      downloadToken: record.token,
      downloadUrl: `/api/documents/download/${record.token}`,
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
