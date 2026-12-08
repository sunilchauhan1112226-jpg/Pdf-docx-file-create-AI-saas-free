import { useState } from 'react';
import { Check, Copy, Download, FileText, Loader2, RefreshCw } from 'lucide-react';
import { motion } from 'motion/react';
import { apiUrl, readApiErrorMessage } from '../lib/api';
import type {
  CachedExportBlob,
  CompiledDocumentResult,
  DocumentBlueprint,
  ExportFormat,
} from '../types/document';

interface DocumentPreviewProps {
  document: CompiledDocumentResult;
  cachedExports: Partial<Record<ExportFormat, CachedExportBlob>>;
  onDownload: (format: ExportFormat) => Promise<void>;
  onUpdateDocument: (updated: CompiledDocumentResult) => void;
}

type PreviewTab = 'cover' | 'manuscript' | 'notes';

const BLUEPRINT_LABELS: Record<DocumentBlueprint, string> = {
  'technical-proposal': 'Technical Proposal',
  'research-paper': 'Research Paper',
  'product-strategy': 'Product Strategy',
  'case-study': 'Case Study',
  'executive-whitepaper': 'Executive Whitepaper',
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function DocumentPreview({
  document,
  cachedExports,
  onDownload,
  onUpdateDocument,
}: DocumentPreviewProps) {
  const [activeTab, setActiveTab] = useState<PreviewTab>('cover');
  const [downloadingFormat, setDownloadingFormat] = useState<ExportFormat | null>(null);
  const [copied, setCopied] = useState(false);
  const [coverImageFailed, setCoverImageFailed] = useState(false);
  const [rehumanizingIndex, setRehumanizingIndex] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const primaryFormat = document.format;
  const alternateFormat: ExportFormat = primaryFormat === 'pdf' ? 'docx' : 'pdf';
  const primaryCache = cachedExports[primaryFormat];

  async function triggerDownload(format: ExportFormat) {
    setActionError(null);
    setDownloadingFormat(format);
    try {
      await onDownload(format);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Download failed.');
    } finally {
      setDownloadingFormat(null);
    }
  }

  async function handleCopyManuscript() {
    const markdown = [
      `# ${document.title}`,
      '',
      document.subtitle,
      '',
      document.executiveSummary,
      '',
      ...document.sections.flatMap((s) => [`## ${s.heading}`, '', ...s.paragraphs, '']),
    ].join('\n');

    await navigator.clipboard.writeText(markdown);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  async function handleRehumanizeSection(index: number) {
    const section = document.sections[index];
    if (!section) return;

    setActionError(null);
    setRehumanizingIndex(index);
    try {
      const response = await fetch(apiUrl('/api/humanize'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: section.paragraphs.join('\n\n'),
          tone: document.tone,
          audience: document.audience,
        }),
      });
      if (!response.ok) {
        throw new Error(await readApiErrorMessage(response, 'Could not refine section'));
      }
      const payload = (await response.json()) as {
        humanizedText?: string;
        changesSummary?: string[];
      };
      if (!payload.humanizedText) {
        throw new Error('Could not refine section.');
      }

      const nextParagraphs = payload.humanizedText
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean);

      const nextSections = document.sections.map((s, i) =>
        i === index ? { ...s, paragraphs: nextParagraphs.length > 0 ? nextParagraphs : s.paragraphs } : s
      );

      onUpdateDocument({
        ...document,
        sections: nextSections,
        changesSummary:
          payload.changesSummary && payload.changesSummary.length > 0
            ? payload.changesSummary
            : document.changesSummary,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to refine section.');
    } finally {
      setRehumanizingIndex(null);
    }
  }

  let figureCounter = 0;

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
      className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col"
    >
      {/* Top Export & Metadata Bar */}
      <div className="border-b border-slate-200 bg-slate-50/70 px-6 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 font-mono tabular-nums">
            <span>{document.wordCount.toLocaleString()} words</span>
            <span aria-hidden="true">·</span>
            <span>{document.sections.length} chapters</span>
            {document.actualPdfPages ? (
              <>
                <span aria-hidden="true">·</span>
                <span>{document.actualPdfPages} pages</span>
              </>
            ) : null}
            <span aria-hidden="true">·</span>
            <span>{document.readingTimeMinutes} min read</span>
            <span aria-hidden="true">·</span>
            <span>
              {formatBytes(primaryCache?.fileSizeBytes ?? document.fileSizeBytes)} {primaryFormat.toUpperCase()}
            </span>
          </div>
          <p className="mt-1 truncate text-sm font-semibold text-slate-900">
            {document.fileName}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => triggerDownload(alternateFormat)}
            disabled={downloadingFormat !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            {downloadingFormat === alternateFormat ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>Export .{alternateFormat.toUpperCase()}</span>
          </button>

          <button
            type="button"
            onClick={() => triggerDownload(primaryFormat)}
            disabled={downloadingFormat !== null}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 active:scale-[0.99] disabled:opacity-50 transition-all whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
          >
            {downloadingFormat === primaryFormat ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>Download .{primaryFormat.toUpperCase()}</span>
          </button>
        </div>
      </div>

      {actionError && (
        <div
          role="alert"
          className="mx-6 mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-800"
        >
          {actionError}
        </div>
      )}

      {/* Preview Navigation Tabs */}
      <div className="border-b border-slate-100 px-6 py-3 flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Document preview views"
          className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'cover'}
            onClick={() => setActiveTab('cover')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'cover'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Cover Page
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'manuscript'}
            onClick={() => setActiveTab('manuscript')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'manuscript'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Manuscript
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'notes'}
            onClick={() => setActiveTab('notes')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
              activeTab === 'notes'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Humanizer Notes
          </button>
        </div>

        <button
          type="button"
          onClick={handleCopyManuscript}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
              <span>Copied Markdown</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Copy Text</span>
            </>
          )}
        </button>
      </div>

      {/* Tab Content */}
      <div className="p-6 lg:p-8 max-h-[760px] overflow-y-auto">
        {activeTab === 'cover' && (
          <div className="mx-auto max-w-[600px] border border-slate-200 rounded-lg bg-white p-8 lg:p-10 shadow-xs">
            <div className="h-0.5 w-12 bg-blue-600 mb-4" />
            <p className="text-[11px] font-medium tracking-wider text-slate-500 uppercase">
              {BLUEPRINT_LABELS[document.blueprint] ?? 'Project Brief'} · {document.generatedAt}
              {document.authorName ? ` · ${document.authorName}` : ''}
            </p>
            <h3 className="mt-3 font-serif text-2xl lg:text-3xl font-semibold leading-tight text-slate-900">
              {document.title}
            </h3>
            <p className="mt-3 text-sm leading-relaxed text-slate-600">
              {document.subtitle}
            </p>

            {Boolean(
              document.submittedBy ||
                document.submittedTo ||
                document.subject ||
                document.classGrade ||
                document.rollNumber ||
                document.submissionDate
            ) && (
              <div className="my-5 rounded-lg border border-slate-200 bg-[#F8FAFC] p-4 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-y-2.5 gap-x-4">
                  {document.submittedBy && (
                    <div>
                      <span className="font-semibold text-slate-500 uppercase tracking-wider text-[10px] block">
                        Submitted By
                      </span>
                      <span className="font-medium text-slate-800 text-xs">{document.submittedBy}</span>
                    </div>
                  )}
                  {document.submittedTo && (
                    <div>
                      <span className="font-semibold text-slate-500 uppercase tracking-wider text-[10px] block">
                        Submitted To
                      </span>
                      <span className="font-medium text-slate-800 text-xs">{document.submittedTo}</span>
                    </div>
                  )}
                  {document.subject && (
                    <div>
                      <span className="font-semibold text-slate-500 uppercase tracking-wider text-[10px] block">
                        Subject / Course
                      </span>
                      <span className="font-medium text-slate-800 text-xs">{document.subject}</span>
                    </div>
                  )}
                  {document.classGrade && (
                    <div>
                      <span className="font-semibold text-slate-500 uppercase tracking-wider text-[10px] block">
                        Class / Semester
                      </span>
                      <span className="font-medium text-slate-800 text-xs">{document.classGrade}</span>
                    </div>
                  )}
                  {document.rollNumber && (
                    <div>
                      <span className="font-semibold text-slate-500 uppercase tracking-wider text-[10px] block">
                        Roll No. / ID
                      </span>
                      <span className="font-medium text-slate-800 text-xs">{document.rollNumber}</span>
                    </div>
                  )}
                  {document.submissionDate && (
                    <div>
                      <span className="font-semibold text-slate-500 uppercase tracking-wider text-[10px] block">
                        Date
                      </span>
                      <span className="font-medium text-slate-800 text-xs">{document.submissionDate}</span>
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="my-6 overflow-hidden rounded-md border border-slate-200 bg-slate-50">
              {!coverImageFailed ? (
                <img
                  src={document.coverDataUrl}
                  alt={`Cover visual for ${document.title}`}
                  referrerPolicy="no-referrer"
                  onError={() => setCoverImageFailed(true)}
                  className="w-full h-auto max-h-[300px] object-cover block"
                />
              ) : (
                <div className="flex h-48 items-center justify-center bg-gradient-to-br from-slate-100 to-slate-200 p-6 text-center">
                  <span className="font-serif text-base text-slate-600">{document.title}</span>
                </div>
              )}
            </div>

            <p className="text-sm leading-relaxed text-slate-700">
              {document.executiveSummary}
            </p>

            <div className="mt-8 border-t border-slate-100 pt-4 flex items-center justify-between text-xs text-slate-400 font-mono tabular-nums">
              <span>{document.wordCount.toLocaleString()} words</span>
              <span>{document.sections.length} chapters · {document.readingTimeMinutes} min read</span>
            </div>
          </div>
        )}

        {activeTab === 'manuscript' && (
          <article className="mx-auto max-w-[64ch] flex flex-col gap-7">
            <div className="border-b border-slate-100 pb-5">
              <h3 className="font-serif text-2xl font-semibold text-slate-900">
                {document.title}
              </h3>
              {document.subtitle && (
                <p className="mt-1 text-sm text-slate-500 italic">
                  {document.subtitle}
                </p>
              )}
              {Boolean(document.submittedBy || document.submittedTo || document.subject) && (
                <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
                  {document.submittedBy && <span><strong>By:</strong> {document.submittedBy}</span>}
                  {document.submittedTo && <span><strong>To:</strong> {document.submittedTo}</span>}
                  {document.subject && <span><strong>Subject:</strong> {document.subject}</span>}
                  {document.submissionDate && <span><strong>Date:</strong> {document.submissionDate}</span>}
                </div>
              )}
              <p className="mt-3 text-sm leading-relaxed text-slate-600">
                {document.executiveSummary}
              </p>
            </div>

            {document.sections.map((section, idx) => {
              const currentFigure = section.diagram ? ++figureCounter : null;
              return (
                <section key={`${section.heading}-${idx}`} className="flex flex-col gap-3">
                  <div className="flex items-baseline justify-between gap-4">
                    <h4 className="font-serif text-lg font-semibold text-slate-900">
                      {section.heading}
                    </h4>
                    <button
                      type="button"
                      onClick={() => handleRehumanizeSection(idx)}
                      disabled={rehumanizingIndex !== null}
                      className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-blue-600 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${rehumanizingIndex === idx ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      <span>{rehumanizingIndex === idx ? 'Refining...' : 'Refine Voice'}</span>
                    </button>
                  </div>

                  {section.paragraphs.map((paragraph, pIdx) => (
                    <p key={pIdx} className="text-[15px] leading-[1.7] text-slate-700">
                      {paragraph}
                    </p>
                  ))}

                  {section.diagram && (
                    <figure className="my-2 rounded-lg border border-slate-200 bg-white p-3">
                      <img
                        src={section.diagram.dataUrl}
                        alt={section.diagram.caption}
                        referrerPolicy="no-referrer"
                        className="w-full h-auto rounded object-contain bg-white"
                      />
                      <figcaption className="mt-2 text-center text-xs text-slate-500">
                        Figure {currentFigure}: {section.diagram.caption}
                      </figcaption>
                    </figure>
                  )}
                </section>
              );
            })}
          </article>
        )}

        {activeTab === 'notes' && (
          <div className="mx-auto max-w-[60ch] flex flex-col gap-6">
            <div>
              <h4 className="font-serif text-lg font-semibold text-slate-900">
                Humanizer v2.1.1 Editorial Summary
              </h4>
              <p className="mt-1 text-sm text-slate-600">
                Refinements applied automatically to strip AI writing tells, vary rhythm, and preserve natural voice.
              </p>
            </div>

            {document.humanizerMetrics && (
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 border-y border-slate-100 py-4">
                <div>
                  <p className="text-xs text-slate-500">Avg. sentence</p>
                  <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-slate-900">
                    {document.humanizerMetrics.avgSentenceLength} words
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Burstiness (SD)</p>
                  <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-slate-900">
                    {document.humanizerMetrics.sentenceLengthStdDev}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Residual tells</p>
                  <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-slate-900">
                    {document.humanizerMetrics.clichesDetectedAfterCleanup}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">AI signal est.</p>
                  <p className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-slate-900">
                    {document.humanizerMetrics.estimatedAiScorePct}%
                  </p>
                </div>
              </div>
            )}

            <ul className="divide-y divide-slate-100 border-b border-slate-100">
              {(document.changesSummary.length > 0
                ? document.changesSummary
                : ['Converted headings to sentence case, normalized straight quotes, and replaced formulaic transitions with direct prose.']
              ).map((note, idx) => (
                <li key={idx} className="py-3 text-sm leading-relaxed text-slate-700">
                  {note}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </motion.div>
  );
}
