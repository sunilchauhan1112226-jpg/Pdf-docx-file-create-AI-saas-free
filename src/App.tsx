import { useEffect, useRef, useState } from 'react';
import { AlertCircle, BookOpen } from 'lucide-react';
import { ArchitectureGuide } from './components/ArchitectureGuide';
import { DocumentPreview } from './components/DocumentPreview';
import { PipelineProgress } from './components/PipelineProgress';
import { ProjectForm } from './components/ProjectForm';
import { TopNav } from './components/TopNav';
import { apiUrl, readApiErrorMessage } from './lib/api';
import type {
  CachedExportBlob,
  CompiledDocumentResult,
  CoverMode,
  DocumentBlueprint,
  DocumentTheme,
  ExportFormat,
  PipelineProgressState,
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
  const [authorName, setAuthorName] = useState('');
  const [customInstructions, setCustomInstructions] = useState('');
  const [coverMode, setCoverMode] = useState<CoverMode>('auto');
  const [uploadedCoverDataUrl, setUploadedCoverDataUrl] = useState<string | null>(null);
  const [uploadedCoverName, setUploadedCoverName] = useState<string | null>(null);
  const [format, setFormat] = useState<ExportFormat>('pdf');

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
    setAuthorName('');
    setCustomInstructions('');
    setCoverMode('auto');
    setUploadedCoverDataUrl(null);
    setUploadedCoverName(null);
    setFormat('pdf');
    setProgress(null);
    setErrorMessage(null);
    setResult(null);
    setIsManuscriptEdited(false);
  }

  function handleCancel() {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsGenerating(false);
    setProgress(null);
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
    setProgress({
      stage: 'drafting',
      message: `Starting ${targetPages}-page AI drafting pipeline...`,
    });

    try {
      const response = await fetch(apiUrl('/api/documents/generate'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim(),
          targetPages,
          blueprint,
          tone,
          audience,
          theme,
          includeDiagrams,
          authorName: authorName.trim() || undefined,
          customInstructions: customInstructions.trim() || undefined,
          format,
          coverMode,
          uploadedCoverDataUrl: coverMode === 'upload' ? uploadedCoverDataUrl : undefined,
        }),
      });

      if (!response.ok) {
        const message = await readApiErrorMessage(response, 'Document generation request failed');
        throw new Error(message);
      }

      if (!response.body) {
        throw new Error('Server did not return a progress stream.');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let completedResult: CompiledDocumentResult | null = null;
      let streamError: string | null = null;

      const processBlock = (block: string) => {
        const lines = block.split('\n');
        let eventName = 'message';
        const dataLines: string[] = [];

        for (const line of lines) {
          if (line.startsWith(':')) continue;
          if (line.startsWith('event:')) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trim());
          }
        }

        const rawData = dataLines.join('\n');
        if (!rawData) return;

        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(rawData) as Record<string, unknown>;
        } catch {
          return;
        }

        if (eventName === 'progress') {
          setProgress({
            stage: parsed.stage as PipelineProgressState['stage'],
            message: String(parsed.message ?? ''),
          });
        } else if (eventName === 'complete') {
          completedResult = parsed as unknown as CompiledDocumentResult;
        } else if (eventName === 'error') {
          streamError = String(parsed.message ?? 'Document generation failed.');
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() ?? '';
        for (const block of blocks) {
          if (block.trim()) {
            processBlock(block);
          }
        }
      }

      if (buffer.trim()) {
        processBlock(buffer);
      }

      if (streamError) {
        throw new Error(streamError);
      }
      if (!completedResult) {
        throw new Error('Generation stream ended before producing a final document.');
      }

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
      const exportRes = await fetch(apiUrl('/api/documents/export'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: result.title,
          subtitle: result.subtitle,
          authorName: result.authorName,
          blueprint: result.blueprint,
          theme: result.theme,
          executiveSummary: result.executiveSummary,
          sections: result.sections,
          coverDataUrl: result.coverDataUrl,
          format: targetFormat,
        }),
      });
      if (!exportRes.ok) {
        throw new Error(await readApiErrorMessage(exportRes, 'Could not compile document export'));
      }
      const exportPayload = (await exportRes.json()) as {
        downloadUrl?: string;
        fileName?: string;
        fileSizeBytes?: number;
        fileBase64?: string;
        mimeType?: string;
      };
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
      if (!fileRes.ok) {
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
              authorName={authorName}
              customInstructions={customInstructions}
              coverMode={coverMode}
              uploadedCoverDataUrl={uploadedCoverDataUrl}
              uploadedCoverName={uploadedCoverName}
              format={format}
              isGenerating={isGenerating}
              onTitleChange={setTitle}
              onDescriptionChange={setDescription}
              onTargetPagesChange={setTargetPages}
              onBlueprintChange={setBlueprint}
              onToneChange={setTone}
              onAudienceChange={setAudience}
              onThemeChange={setTheme}
              onIncludeDiagramsChange={setIncludeDiagrams}
              onAuthorNameChange={setAuthorName}
              onCustomInstructionsChange={setCustomInstructions}
              onCoverModeChange={setCoverMode}
              onUploadedCoverChange={(dataUrl, fileName) => {
                setUploadedCoverDataUrl(dataUrl);
                setUploadedCoverName(fileName);
              }}
              onFormatChange={setFormat}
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
