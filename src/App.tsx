import { useEffect, useRef, useState } from 'react';
import { AlertCircle, BookOpen } from 'lucide-react';
import { ArchitectureGuide } from './components/ArchitectureGuide';
import { DocumentPreview } from './components/DocumentPreview';
import { PipelineProgress } from './components/PipelineProgress';
import { ProjectForm } from './components/ProjectForm';
import { TopNav } from './components/TopNav';
import { apiFetchJson, apiUrl, readApiErrorMessage } from './lib/api';
import type {
  CachedExportBlob,
  CompiledDocumentResult,
  CoverMode,
  DesignBlueprint,
  DiagramKind,
  DocumentBlueprint,
  DocumentSection,
  DocumentTheme,
  ExportFormat,
  HumanizerMetrics,
  PipelineProgressState,
  SectionCallout,
  SectionDiagram,
  SectionTable,
  TargetAudience,
  WritingTone,
} from './types/document';

export default function App() {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [targetPages, setTargetPages] = useState(5);
  const [blueprint, setBlueprint] = useState<DocumentBlueprint>('technical-proposal');
  const [tone, setTone] = useState<WritingTone>('direct-editorial');
  const [audience, setAudience] = useState<TargetAudience>('practitioners');
  const [theme, setTheme] = useState<DocumentTheme>('editorial');
  const [includeDiagrams, setIncludeDiagrams] = useState(true);
  const [diagramCountOverride, setDiagramCountOverride] = useState<number | undefined>(undefined);
  const [authorName, setAuthorName] = useState('');
  const [submittedBy, setSubmittedBy] = useState('');
  const [submittedTo, setSubmittedTo] = useState('');
  const [classGrade, setClassGrade] = useState('');
  const [subject, setSubject] = useState('');
  const [rollNumber, setRollNumber] = useState('');
  const [submissionDate, setSubmissionDate] = useState('');
  const [customInstructions, setCustomInstructions] = useState('');
  const [coverMode, setCoverMode] = useState<CoverMode>('auto');
  const [uploadedCoverDataUrl, setUploadedCoverDataUrl] = useState<string | null>(null);
  const [uploadedCoverName, setUploadedCoverName] = useState<string | null>(null);
  const [format, setFormat] = useState<ExportFormat>('pdf');

  const [isEnriching, setIsEnriching] = useState(false);
  const [enrichError, setEnrichError] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [progress, setProgress] = useState<PipelineProgressState | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [result, setResult] = useState<CompiledDocumentResult | null>(null);
  const [cachedExports, setCachedExports] = useState<Partial<Record<ExportFormat, CachedExportBlob>>>({});
  const [isManuscriptEdited, setIsManuscriptEdited] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const cachedExportsRef = useRef<Partial<Record<ExportFormat, CachedExportBlob>>>({});

  useEffect(() => {
    cachedExportsRef.current = cachedExports;
  }, [cachedExports]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      Object.values(cachedExportsRef.current).forEach((entry) => {
        if (entry?.blobUrl) {
          URL.revokeObjectURL(entry.blobUrl);
        }
      });
    };
  }, []);

  function clearExportCache() {
    Object.values(cachedExportsRef.current).forEach((entry) => {
      if (entry?.blobUrl) {
        URL.revokeObjectURL(entry.blobUrl);
      }
    });
    setCachedExports({});
  }

  function handleReset() {
    if (isGenerating) return;
    clearExportCache();
    setTitle('');
    setDescription('');
    setTargetPages(5);
    setBlueprint('technical-proposal');
    setTone('direct-editorial');
    setAudience('practitioners');
    setTheme('editorial');
    setIncludeDiagrams(true);
    setDiagramCountOverride(undefined);
    setAuthorName('');
    setSubmittedBy('');
    setSubmittedTo('');
    setClassGrade('');
    setSubject('');
    setRollNumber('');
    setSubmissionDate('');
    setCustomInstructions('');
    setCoverMode('auto');
    setUploadedCoverDataUrl(null);
    setUploadedCoverName(null);
    setFormat('pdf');
    setEnrichError(null);
    setProgress(null);
    setErrorMessage(null);
    setResult(null);
    setIsManuscriptEdited(false);
  }

  async function handleEnrichBrief() {
    if (isGenerating || isEnriching || title.trim().length < 2) return;
    setEnrichError(null);
    setIsEnriching(true);
    try {
      const data = await apiFetchJson<{ enrichedBrief?: string }>(
        '/api/documents/enrich-brief',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: title.trim(),
            description: description.trim() || undefined,
            blueprint,
            subject: subject.trim() || undefined,
            audience,
          }),
        },
        'Could not research topic brief'
      );
      if (!data.enrichedBrief) {
        throw new Error('Topic research returned an empty response.');
      }
      setDescription(data.enrichedBrief);
    } catch (err) {
      setEnrichError(
        err instanceof Error ? err.message : 'Failed to research and expand the topic brief.'
      );
    } finally {
      setIsEnriching(false);
    }
  }

  function handleCancel() {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsGenerating(false);
    setProgress(null);
  }

  async function postPipelineStep<T>(
    path: string,
    payload: Record<string, unknown>,
    signal: AbortSignal,
    fallbackMessage: string
  ): Promise<T> {
    return apiFetchJson<T>(
      path,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify(payload),
      },
      fallbackMessage
    );
  }

  async function handleGenerate() {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    clearExportCache();
    setErrorMessage(null);
    setResult(null);
    setIsManuscriptEdited(false);
    setIsGenerating(true);

    interface PlannedChapterPayload {
      heading: string;
      focusPoints: string[];
      includeDiagram: boolean;
      diagramKind?: DiagramKind;
      diagramBrief?: string;
      diagramCaption?: string;
    }

    interface OutlinePlanPayload {
      title: string;
      subtitle: string;
      executiveSummary: string;
      coverVisualConcept: string;
      designBlueprint?: DesignBlueprint;
      chapters: PlannedChapterPayload[];
    }

    type DraftedSectionPayload = {
      heading: string;
      subheading?: string;
      paragraphs: string[];
      callout?: SectionCallout;
      table?: SectionTable;
    };

    const safeAuthor = authorName.trim() || undefined;
    const safeSubmittedBy = submittedBy.trim() || safeAuthor;
    const safeSubmittedTo = submittedTo.trim() || undefined;
    const safeClassGrade = classGrade.trim() || undefined;
    const safeSubject = subject.trim() || undefined;
    const safeRollNumber = rollNumber.trim() || undefined;
    const safeSubmissionDate = submissionDate.trim() || undefined;

    const baseRequest = {
      title: title.trim(),
      description: description.trim(),
      targetPages,
      blueprint,
      tone,
      audience,
      theme,
      includeDiagrams,
      ...(includeDiagrams && typeof diagramCountOverride === 'number'
        ? { diagramCountOverride }
        : {}),
      authorName: safeAuthor,
      submittedBy: safeSubmittedBy,
      submittedTo: safeSubmittedTo,
      classGrade: safeClassGrade,
      subject: safeSubject,
      rollNumber: safeRollNumber,
      submissionDate: safeSubmissionDate,
      customInstructions: customInstructions.trim() || undefined,
      format,
      coverMode,
    };

    try {
      // Stage 1: Outline & Drafting
      setProgress({
        stage: 'drafting',
        message:
          targetPages <= 8
            ? `Researching domain details & drafting manuscript for ~${targetPages} pages...`
            : `Researching domain details & planning outline for ~${targetPages} pages...`,
      });

      const draftResp = await postPipelineStep<{
        mode: 'complete' | 'outline';
        targetPages: number;
        title?: string;
        subtitle?: string;
        executiveSummary?: string;
        coverVisualConcept?: string;
        designBlueprint?: DesignBlueprint;
        chapters?: PlannedChapterPayload[];
        sections?: DraftedSectionPayload[];
        plan?: OutlinePlanPayload;
        modelUsed?: string;
      }>('/api/documents/draft', baseRequest, controller.signal, 'Document drafting failed');

      let preferredModel = draftResp.modelUsed;
      let docTitle = draftResp.title || title.trim();
      let docSubtitle = draftResp.subtitle || '';
      let docSummary = draftResp.executiveSummary || '';
      let coverConcept = draftResp.coverVisualConcept || docTitle;
      let docDesignBlueprint: DesignBlueprint | undefined = draftResp.designBlueprint;
      let chaptersMeta: PlannedChapterPayload[] = draftResp.chapters ?? [];
      let draftedSections: DraftedSectionPayload[] = draftResp.sections ?? [];

      if (draftResp.mode === 'outline' && draftResp.plan) {
        const plan = draftResp.plan;
        docTitle = plan.title || docTitle;
        docSubtitle = plan.subtitle || docSubtitle;
        docSummary = plan.executiveSummary || docSummary;
        coverConcept = plan.coverVisualConcept || coverConcept;
        docDesignBlueprint = plan.designBlueprint || docDesignBlueprint;
        chaptersMeta = plan.chapters;

        const batchSize = 5;
        const totalBatches = Math.ceil(plan.chapters.length / batchSize);
        draftedSections = [];

        for (let i = 0; i < plan.chapters.length; i += batchSize) {
          const batchIndex = Math.floor(i / batchSize) + 1;
          setProgress({
            stage: 'drafting',
            message: `Drafting chapter batch ${batchIndex} of ${totalBatches}...`,
          });
          const batchRes = await postPipelineStep<{
            sections: DraftedSectionPayload[];
            modelUsed?: string;
          }>(
            '/api/documents/draft-batch',
            {
              ...baseRequest,
              plan,
              batch: plan.chapters.slice(i, i + batchSize),
              preferredModel,
            },
            controller.signal,
            'Chapter batch drafting failed'
          );
          if (batchRes.modelUsed) preferredModel = batchRes.modelUsed;
          draftedSections.push(...batchRes.sections);
        }
      }

      // Stage 2: Humanizer v2.1.1 Pass (batched into <=6 chapters per call)
      setProgress({
        stage: 'humanizing',
        message: 'Removing AI patterns, varying sentence burstiness, and polishing voice...',
      });

      const humanizeChunkSize = 6;
      const humanizeBatches = Math.max(1, Math.ceil(draftedSections.length / humanizeChunkSize));
      const humanizedSections: DocumentSection[] = [];
      const collectedChanges = new Set<string>();
      let finalSubtitle = docSubtitle;
      let finalSummary = docSummary;

      for (let i = 0; i < draftedSections.length; i += humanizeChunkSize) {
        const batchIdx = Math.floor(i / humanizeChunkSize);
        if (humanizeBatches > 1) {
          setProgress({
            stage: 'humanizing',
            message: `Humanizing chapter batch ${batchIdx + 1} of ${humanizeBatches}...`,
          });
        }
        const batchSlice = draftedSections.slice(i, i + humanizeChunkSize);
        const humRes = await postPipelineStep<{
          subtitle: string;
          executiveSummary: string;
          sections: DocumentSection[];
          changesSummary: string[];
          modelUsed?: string;
        }>(
          '/api/documents/humanize-batch',
          {
            subtitle: batchIdx === 0 ? docSubtitle : '',
            executiveSummary: batchIdx === 0 ? docSummary : '',
            sections: batchSlice,
            tone,
            audience,
            preferredModel,
          },
          controller.signal,
          'Text humanization failed'
        );
        if (humRes.modelUsed) preferredModel = humRes.modelUsed;
        if (batchIdx === 0) {
          finalSubtitle = humRes.subtitle || docSubtitle;
          finalSummary = humRes.executiveSummary || docSummary;
        }
        humanizedSections.push(...humRes.sections);
        for (const note of humRes.changesSummary ?? []) {
          if (note) collectedChanges.add(note);
        }
      }

      // Stage 3: Cover Artwork & Inline Chapter Figures
      setProgress({
        stage: 'cover',
        message:
          coverMode === 'upload'
            ? 'Optimizing your uploaded cover image for print...'
            : 'Designing custom cover illustration and chapter figures...',
      });

      const diagramRequests = includeDiagrams
        ? chaptersMeta
            .map((ch, idx) =>
              ch.includeDiagram && humanizedSections[idx]
                ? {
                    sectionIndex: idx,
                    heading: humanizedSections[idx].heading,
                    kind: ch.diagramKind ?? ('architecture' as DiagramKind),
                    brief: ch.diagramBrief || `Visual diagram for ${humanizedSections[idx].heading}`,
                    caption: ch.diagramCaption || humanizedSections[idx].heading,
                  }
                : null
            )
            .filter((item): item is NonNullable<typeof item> => item !== null)
        : [];

      const coverRes = await postPipelineStep<{
        coverDataUrl: string;
        diagrams: Array<SectionDiagram & { sectionIndex: number }>;
        modelUsed?: string;
      }>(
        '/api/documents/cover',
        {
          title: docTitle,
          coverVisualConcept: coverConcept,
          theme,
          designBlueprint: docDesignBlueprint,
          coverMode,
          uploadedCoverDataUrl: coverMode === 'upload' ? uploadedCoverDataUrl : undefined,
          diagramRequests,
          preferredModel,
        },
        controller.signal,
        'Cover and diagram generation failed'
      );

      for (const diag of coverRes.diagrams ?? []) {
        const target = humanizedSections[diag.sectionIndex];
        if (target) {
          target.diagram = {
            title: diag.title,
            caption: diag.caption,
            kind: diag.kind,
            dataUrl: diag.dataUrl,
            width: diag.width,
            height: diag.height,
          };
        }
      }

      // Stage 4: Document Compilation
      setProgress({
        stage: 'compiling',
        message: `Typesetting cover page, figures, and compiling .${format} file...`,
      });

      const exportRes = await postPipelineStep<{
        format: ExportFormat;
        fileName: string;
        fileSizeBytes: number;
        pageCount?: number;
        actualPdfPages?: number;
        wordCount: number;
        readingTimeMinutes: number;
        humanizerMetrics: HumanizerMetrics;
        generatedAt: string;
        downloadToken: string;
        downloadUrl: string;
        fileBase64?: string;
        mimeType?: string;
      }>(
        '/api/documents/export',
        {
          title: docTitle,
          subtitle: finalSubtitle,
          authorName: safeAuthor,
          submittedBy: safeSubmittedBy,
          submittedTo: safeSubmittedTo,
          classGrade: safeClassGrade,
          subject: safeSubject,
          rollNumber: safeRollNumber,
          submissionDate: safeSubmissionDate,
          targetPages,
          blueprint,
          theme,
          designBlueprint: docDesignBlueprint,
          executiveSummary: finalSummary,
          sections: humanizedSections,
          coverDataUrl: coverRes.coverDataUrl,
          format,
        },
        controller.signal,
        `Failed to compile .${format} document`
      );

      const completedResult: CompiledDocumentResult = {
        title: docTitle,
        subtitle: finalSubtitle,
        authorName: safeAuthor,
        submittedBy: safeSubmittedBy,
        submittedTo: safeSubmittedTo,
        classGrade: safeClassGrade,
        subject: safeSubject,
        rollNumber: safeRollNumber,
        submissionDate: safeSubmissionDate,
        blueprint,
        tone,
        audience,
        theme,
        designBlueprint: docDesignBlueprint,
        targetPages: draftResp.targetPages ?? targetPages,
        actualPdfPages: exportRes.actualPdfPages ?? exportRes.pageCount,
        executiveSummary: finalSummary,
        sections: humanizedSections,
        changesSummary: Array.from(collectedChanges).slice(0, 6),
        humanizerMetrics: exportRes.humanizerMetrics,
        coverDataUrl: coverRes.coverDataUrl,
        format: exportRes.format,
        fileName: exportRes.fileName,
        fileSizeBytes: exportRes.fileSizeBytes,
        wordCount: exportRes.wordCount,
        readingTimeMinutes: exportRes.readingTimeMinutes,
        downloadToken: exportRes.downloadToken,
        downloadUrl: exportRes.downloadUrl,
        fileBase64: exportRes.fileBase64,
        mimeType: exportRes.mimeType,
        generatedAt: exportRes.generatedAt,
      };

      setResult(completedResult);
      setProgress(null);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setErrorMessage(
        err instanceof Error ? err.message : 'An unexpected error occurred during generation.'
      );
      setProgress(null);
    } finally {
      setIsGenerating(false);
      abortRef.current = null;
    }
  }

  function base64ToBlob(base64: string, mimeType: string): Blob {
    const binary = window.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mimeType });
  }

  function triggerBrowserDownload(blobUrl: string, fileName: string) {
    const anchor = window.document.createElement('a');
    anchor.href = blobUrl;
    anchor.download = fileName;
    window.document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }

  async function handleDownload(targetFormat: ExportFormat) {
    if (!result) return;

    const existingCache = cachedExports[targetFormat];
    if (existingCache && !isManuscriptEdited) {
      triggerBrowserDownload(existingCache.blobUrl, existingCache.fileName);
      return;
    }

    let downloadUrl = result.downloadUrl;
    let fileName = result.fileName;
    let fileSizeBytes = result.fileSizeBytes;
    let fileBase64 = targetFormat === result.format && !isManuscriptEdited ? result.fileBase64 : undefined;
    let mimeType = targetFormat === result.format && !isManuscriptEdited ? result.mimeType : undefined;

    // Re-compile via /api/documents/export if switching format or after inline section edits
    if (targetFormat !== result.format || isManuscriptEdited || existingCache) {
      const exportPayload = await apiFetchJson<{
        downloadUrl?: string;
        fileName?: string;
        fileSizeBytes?: number;
        fileBase64?: string;
        mimeType?: string;
      }>(
        '/api/documents/export',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: result.title,
            subtitle: result.subtitle,
            authorName: result.authorName,
            submittedBy: result.submittedBy,
            submittedTo: result.submittedTo,
            classGrade: result.classGrade,
            subject: result.subject,
            rollNumber: result.rollNumber,
            submissionDate: result.submissionDate,
            targetPages: result.targetPages,
            blueprint: result.blueprint,
            theme: result.theme,
            designBlueprint: result.designBlueprint,
            executiveSummary: result.executiveSummary,
            sections: result.sections,
            coverDataUrl: result.coverDataUrl,
            format: targetFormat,
          }),
        },
        'Could not compile document export'
      );
      if ((!exportPayload.downloadUrl && !exportPayload.fileBase64) || !exportPayload.fileName) {
        throw new Error('Could not compile document export.');
      }
      downloadUrl = exportPayload.downloadUrl ?? downloadUrl;
      fileName = exportPayload.fileName;
      fileSizeBytes = exportPayload.fileSizeBytes ?? result.fileSizeBytes;
      fileBase64 = exportPayload.fileBase64;
      mimeType = exportPayload.mimeType;
    }

    let blob: Blob;
    if (fileBase64) {
      const resolvedMime =
        mimeType ||
        (targetFormat === 'docx'
          ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          : 'application/pdf');
      blob = base64ToBlob(fileBase64, resolvedMime);
    } else {
      const fileRes = await fetch(apiUrl(downloadUrl));
      const fileContentType = (fileRes.headers.get('content-type') ?? '').toLowerCase();
      if (!fileRes.ok || fileContentType.includes('text/html')) {
        throw new Error(await readApiErrorMessage(fileRes, 'Failed to download compiled file'));
      }
      blob = await fileRes.blob();
    }
    const blobUrl = URL.createObjectURL(blob);

    setCachedExports((prev) => {
      const prevEntry = prev[targetFormat];
      if (prevEntry?.blobUrl) {
        URL.revokeObjectURL(prevEntry.blobUrl);
      }
      return {
        ...prev,
        [targetFormat]: {
          blobUrl,
          fileName,
          fileSizeBytes: blob.size || fileSizeBytes,
          format: targetFormat,
        },
      };
    });
    setIsManuscriptEdited(false);

    triggerBrowserDownload(blobUrl, fileName);
  }

  function handleUpdateDocument(updated: CompiledDocumentResult) {
    setResult(updated);
    setIsManuscriptEdited(true);
    clearExportCache();
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] text-slate-900">
      <TopNav onReset={handleReset} isGenerating={isGenerating} />

      <main className="flex-1 mx-auto w-full max-w-[1360px] px-6 py-10 lg:px-10 lg:py-14">
        {/* Editorial Header */}
        <section id="studio" className="max-w-2xl mb-10">
          <h1 className="font-serif text-[clamp(2rem,3.6vw,3rem)] font-semibold leading-[1.12] tracking-tight text-slate-900">
            Turn a project idea into a human-written publication.
          </h1>
          <p className="mt-3 text-base leading-relaxed text-slate-600">
            Configure length, blueprint, voice, and inline diagrams, attach or generate cover artwork, and export a typeset .pdf or .docx refined to read naturally.
          </p>
        </section>

        {/* Main 2-Column Studio Workspace */}
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 items-start">
          <div className="lg:col-span-5">
            <ProjectForm
              title={title}
              description={description}
              targetPages={targetPages}
              blueprint={blueprint}
              tone={tone}
              audience={audience}
              theme={theme}
              includeDiagrams={includeDiagrams}
              diagramCountOverride={diagramCountOverride}
              authorName={authorName}
              submittedBy={submittedBy}
              submittedTo={submittedTo}
              classGrade={classGrade}
              subject={subject}
              rollNumber={rollNumber}
              submissionDate={submissionDate}
              customInstructions={customInstructions}
              coverMode={coverMode}
              uploadedCoverDataUrl={uploadedCoverDataUrl}
              uploadedCoverName={uploadedCoverName}
              format={format}
              isGenerating={isGenerating}
              isEnriching={isEnriching}
              enrichError={enrichError}
              onTitleChange={setTitle}
              onDescriptionChange={setDescription}
              onTargetPagesChange={setTargetPages}
              onBlueprintChange={setBlueprint}
              onToneChange={setTone}
              onAudienceChange={setAudience}
              onThemeChange={setTheme}
              onIncludeDiagramsChange={setIncludeDiagrams}
              onDiagramCountOverrideChange={setDiagramCountOverride}
              onAuthorNameChange={setAuthorName}
              onSubmittedByChange={setSubmittedBy}
              onSubmittedToChange={setSubmittedTo}
              onClassGradeChange={setClassGrade}
              onSubjectChange={setSubject}
              onRollNumberChange={setRollNumber}
              onSubmissionDateChange={setSubmissionDate}
              onCustomInstructionsChange={setCustomInstructions}
              onCoverModeChange={setCoverMode}
              onUploadedCoverChange={(dataUrl, fileName) => {
                setUploadedCoverDataUrl(dataUrl);
                setUploadedCoverName(fileName);
              }}
              onFormatChange={setFormat}
              onEnrichBrief={handleEnrichBrief}
              onSubmit={handleGenerate}
              onCancel={handleCancel}
            />
          </div>

          <div id="preview" className="lg:col-span-7 flex flex-col gap-6">
            {errorMessage && (
              <div
                role="alert"
                className="rounded-xl border border-red-200 bg-red-50/80 p-5 flex items-start justify-between gap-4"
              >
                <div className="flex items-start gap-3">
                  <AlertCircle className="h-5 w-5 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
                  <div>
                    <h3 className="text-sm font-semibold text-red-950">
                      Generation could not complete
                    </h3>
                    <p className="mt-1 text-sm leading-relaxed text-red-800">
                      {errorMessage}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleGenerate}
                  disabled={isGenerating}
                  className="px-3.5 py-2 text-xs font-semibold text-red-900 bg-white border border-red-200 rounded-lg hover:bg-red-100/60 transition-colors whitespace-nowrap shrink-0"
                >
                  Try Again
                </button>
              </div>
            )}

            {isGenerating && progress ? (
              <PipelineProgress progress={progress} />
            ) : result ? (
              <DocumentPreview
                document={result}
                cachedExports={cachedExports}
                onDownload={handleDownload}
                onUpdateDocument={handleUpdateDocument}
              />
            ) : (
              <div className="bg-white border border-slate-200 rounded-xl p-8 lg:p-12 flex flex-col items-center justify-center text-center min-h-[480px]">
                <div className="mx-auto w-full max-w-[380px] rounded-lg border border-slate-200 bg-[#F8FAFC] p-7 text-left">
                  <div className="h-0.5 w-10 bg-slate-300 mb-4" />
                  <div className="h-5 w-3/4 rounded bg-slate-200/80 mb-2.5" />
                  <div className="h-3.5 w-full rounded bg-slate-200/60 mb-6" />
                  <div className="h-32 w-full rounded border border-slate-200 bg-white flex items-center justify-center mb-6">
                    <BookOpen className="h-6 w-6 text-slate-300" aria-hidden="true" />
                  </div>
                  <div className="space-y-2">
                    <div className="h-2.5 w-full rounded bg-slate-200/70" />
                    <div className="h-2.5 w-5/6 rounded bg-slate-200/70" />
                    <div className="h-2.5 w-2/3 rounded bg-slate-200/70" />
                  </div>
                </div>

                <h3 className="mt-7 font-serif text-lg font-semibold text-slate-900">
                  Document preview appears here
                </h3>
                <p className="mt-1.5 max-w-md text-sm leading-relaxed text-slate-500">
                  Enter a project title and brief on the left—or choose a preset—to watch drafting, humanization, cover design, and compilation run in real time.
                </p>
              </div>
            )}
          </div>
        </div>

        <ArchitectureGuide />
      </main>

      <footer className="border-t border-slate-200 bg-white py-6 mt-12">
        <div className="mx-auto max-w-[1360px] px-6 lg:px-10 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500">
          <span>Folio Editorial Studio</span>
          <span>Express · Gemini · Sharp · PDFKit &amp; docx</span>
        </div>
      </footer>
    </div>
  );
}
