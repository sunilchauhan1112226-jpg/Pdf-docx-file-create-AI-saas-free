import { useState } from 'react';
import { Check, Copy, Download, FileText, Loader2, RefreshCw } from 'lucide-react';
import { motion } from 'motion/react';
import { apiFetchJson } from '../lib/api';
import type {
  CachedExportBlob,
  CompiledDocumentResult,
  DocumentBlueprint,
  DocumentTheme,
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

const THEME_PREVIEW_STYLES: Record<
  DocumentTheme,
  {
    label: string;
    accentHex: string;
    inkHex: string;
    tintHex: string;
    borderHex: string;
    tableHeaderHex: string;
    headingSerif: boolean;
    bodySerif: boolean;
    sharpCorners: boolean;
  }
> = {
  editorial: {
    label: 'Editorial Classic',
    accentHex: '#2563EB',
    inkHex: '#0F172A',
    tintHex: '#F8FAFC',
    borderHex: '#E2E8F0',
    tableHeaderHex: '#1B365D',
    headingSerif: true,
    bodySerif: false,
    sharpCorners: false,
  },
  swiss: {
    label: 'Swiss Grid',
    accentHex: '#DC2626',
    inkHex: '#18181B',
    tintHex: '#FAFAFA',
    borderHex: '#D4D4D8',
    tableHeaderHex: '#18181B',
    headingSerif: false,
    bodySerif: false,
    sharpCorners: true,
  },
  monograph: {
    label: 'Academic Monograph',
    accentHex: '#0F766E',
    inkHex: '#134E4A',
    tintHex: '#F0FDFA',
    borderHex: '#CCFBF1',
    tableHeaderHex: '#134E4A',
    headingSerif: true,
    bodySerif: true,
    sharpCorners: false,
  },
  executive: {
    label: 'Executive Brief',
    accentHex: '#B45309',
    inkHex: '#1E293B',
    tintHex: '#FFFBEB',
    borderHex: '#FDE68A',
    tableHeaderHex: '#1E293B',
    headingSerif: true,
    bodySerif: false,
    sharpCorners: false,
  },
  'modern-tech': {
    label: 'Modern Tech Spec',
    accentHex: '#0284C7',
    inkHex: '#0F172A',
    tintHex: '#F0F9FF',
    borderHex: '#BAE6FD',
    tableHeaderHex: '#0F172A',
    headingSerif: false,
    bodySerif: false,
    sharpCorners: false,
  },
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
      ...document.sections.flatMap((s) => {
        const lines: string[] = [`## ${s.heading}`];
        if (s.subheading) lines.push(`### ${s.subheading}`);
        lines.push('', ...s.paragraphs);
        if (s.callout) {
          lines.push('', `> **${s.callout.title}:** ${s.callout.body}`);
        }
        if (s.table && s.table.headers.length > 0) {
          lines.push('');
          if (s.table.caption) lines.push(`*${s.table.caption}*`);
          lines.push(`| ${s.table.headers.join(' | ')} |`);
          lines.push(`| ${s.table.headers.map(() => '---').join(' | ')} |`);
          for (const row of s.table.rows) {
            lines.push(`| ${s.table.headers.map((_, idx) => row[idx] ?? '').join(' | ')} |`);
          }
        }
        lines.push('');
        return lines;
      }),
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
      const payload = await apiFetchJson<{
        humanizedText?: string;
        changesSummary?: string[];
      }>(
        '/api/humanize',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: section.paragraphs.join('\n\n'),
            tone: document.tone,
            audience: document.audience,
          }),
        },
        'Could not refine section'
      );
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

  const themeStyle = THEME_PREVIEW_STYLES[document.theme] ?? THEME_PREVIEW_STYLES.editorial;
  let figureCounter = 0;

  const hasAcademicMeta = Boolean(
    document.submittedBy ||
      document.submittedTo ||
      document.subject ||
      document.classGrade ||
      document.rollNumber ||
      document.submissionDate
  );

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
            <span>{themeStyle.label}</span>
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
          <div
            className={`mx-auto max-w-[600px] border bg-white shadow-xs overflow-hidden ${
              themeStyle.sharpCorners ? 'rounded-none' : 'rounded-lg'
            }`}
            style={{ borderColor: themeStyle.borderHex }}
          >
            {/* Theme-specific Top Cover Header */}
            {document.theme === 'executive' ? (
              <div
                className="px-8 lg:px-10 py-8 text-white"
                style={{ backgroundColor: themeStyle.inkHex }}
              >
                <div className="h-1 w-14 mb-4" style={{ backgroundColor: themeStyle.accentHex }} />
                <p className="text-[11px] font-semibold tracking-widest uppercase text-amber-300/90">
                  {BLUEPRINT_LABELS[document.blueprint] ?? 'Executive Brief'} · {document.generatedAt}
                  {document.authorName ? ` · ${document.authorName}` : ''}
                </p>
                <h3 className="mt-3 font-serif text-2xl lg:text-3xl font-semibold leading-tight text-white">
                  {document.title}
                </h3>
                <p className="mt-2.5 text-sm leading-relaxed text-slate-300">
                  {document.subtitle}
                </p>
              </div>
            ) : document.theme === 'swiss' ? (
              <div className="px-8 lg:px-10 pt-0 pb-4">
                <div className="h-2 -mx-8 lg:-mx-10 mb-7" style={{ backgroundColor: themeStyle.accentHex }} />
                <p className="text-[11px] font-bold tracking-[0.14em] text-zinc-500 uppercase">
                  {BLUEPRINT_LABELS[document.blueprint] ?? 'Brief'} · {document.generatedAt}
                  {document.authorName ? ` · ${document.authorName}` : ''}
                </p>
                <h3 className="mt-3 font-sans text-2xl lg:text-3xl font-bold leading-tight tracking-tight text-zinc-950">
                  {document.title}
                </h3>
                <p className="mt-3 text-sm leading-relaxed text-zinc-600">
                  {document.subtitle}
                </p>
              </div>
            ) : document.theme === 'monograph' ? (
              <div className="px-8 lg:px-10 pt-9 pb-3 text-center">
                <div className="mx-auto h-0.5 w-16 mb-4" style={{ backgroundColor: themeStyle.accentHex }} />
                <p
                  className="text-[11px] font-semibold tracking-[0.16em] uppercase"
                  style={{ color: themeStyle.accentHex }}
                >
                  {BLUEPRINT_LABELS[document.blueprint] ?? 'Academic Monograph'} · {document.generatedAt}
                </p>
                <h3
                  className="mt-3 font-serif text-2xl lg:text-3xl font-semibold leading-tight"
                  style={{ color: themeStyle.inkHex }}
                >
                  {document.title}
                </h3>
                <p className="mt-3 font-serif text-sm leading-relaxed text-slate-600">
                  {document.subtitle}
                </p>
                <div className="mx-auto mt-5 h-px w-24 bg-teal-200" />
              </div>
            ) : document.theme === 'modern-tech' ? (
              <div className="px-8 lg:px-10 pt-8 pb-4 border-b border-sky-100 bg-sky-50/30">
                <div className="flex items-center justify-between gap-2 mb-3">
                  <span
                    className="font-mono text-[11px] font-bold uppercase tracking-wider px-2 py-0.5 text-white"
                    style={{ backgroundColor: themeStyle.accentHex }}
                  >
                    SPEC // {BLUEPRINT_LABELS[document.blueprint] ?? 'TECHNICAL'}
                  </span>
                  <span className="font-mono text-[11px] text-slate-500">{document.generatedAt}</span>
                </div>
                <h3 className="font-sans text-2xl lg:text-3xl font-bold leading-tight tracking-tight text-slate-950">
                  {document.title}
                </h3>
                <p className="mt-2.5 text-sm leading-relaxed text-slate-600">
                  {document.subtitle}
                </p>
              </div>
            ) : (
              <div className="px-8 lg:px-10 pt-9 pb-2">
                <div className="h-0.5 w-12 mb-4" style={{ backgroundColor: themeStyle.accentHex }} />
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
              </div>
            )}

            <div className="px-8 lg:px-10 pb-8 lg:pb-10 pt-4">
              {hasAcademicMeta && (
                <div
                  className={`my-4 border p-4 text-xs ${themeStyle.sharpCorners ? 'rounded-none' : 'rounded-lg'}`}
                  style={{
                    backgroundColor: themeStyle.tintHex,
                    borderColor: themeStyle.borderHex,
                  }}
                >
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

              <div
                className={`my-5 overflow-hidden border bg-slate-50 ${
                  themeStyle.sharpCorners ? 'rounded-none' : 'rounded-md'
                }`}
                style={{ borderColor: themeStyle.borderHex }}
              >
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

              <p
                className={`text-sm leading-relaxed text-slate-700 ${
                  themeStyle.bodySerif ? 'font-serif' : 'font-sans'
                }`}
              >
                {document.executiveSummary}
              </p>

              <div className="mt-7 border-t border-slate-100 pt-4 flex items-center justify-between text-xs text-slate-400 font-mono tabular-nums">
                <span>{document.wordCount.toLocaleString()} words</span>
                <span>{document.sections.length} chapters · {document.readingTimeMinutes} min read</span>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'manuscript' && (
          <article
            className={`mx-auto max-w-[64ch] flex flex-col gap-7 ${
              themeStyle.bodySerif ? 'font-serif' : 'font-sans'
            }`}
          >
            <div className="border-b border-slate-100 pb-5">
              <div className="h-0.5 w-10 mb-3" style={{ backgroundColor: themeStyle.accentHex }} />
              <h3
                className={`text-2xl font-semibold ${
                  themeStyle.headingSerif ? 'font-serif' : 'font-sans tracking-tight font-bold'
                }`}
                style={{ color: themeStyle.inkHex }}
              >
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
              const numTag = String(idx + 1).padStart(2, '0');
              return (
                <section key={`${section.heading}-${idx}`} className="flex flex-col gap-3">
                  <div className="flex items-baseline justify-between gap-4">
                    <div className="min-w-0">
                      <h4
                        className={`text-lg font-semibold flex items-baseline gap-2 ${
                          themeStyle.headingSerif ? 'font-serif' : 'font-sans tracking-tight font-bold'
                        }`}
                        style={{ color: themeStyle.inkHex }}
                      >
                        {document.theme === 'modern-tech' && (
                          <span
                            className="font-mono text-xs font-bold px-1.5 py-0.5 text-white shrink-0"
                            style={{ backgroundColor: themeStyle.accentHex }}
                          >
                            {numTag}
                          </span>
                        )}
                        <span>{section.heading}</span>
                      </h4>
                      {section.subheading && (
                        <p
                          className="mt-0.5 text-xs font-semibold uppercase tracking-wide"
                          style={{ color: themeStyle.accentHex }}
                        >
                          {section.subheading}
                        </p>
                      )}
                    </div>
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

                  {section.callout && (
                    <aside
                      className={`my-1 border p-4 ${themeStyle.sharpCorners ? 'rounded-none' : 'rounded-lg'}`}
                      style={{
                        backgroundColor: themeStyle.tintHex,
                        borderColor: themeStyle.borderHex,
                      }}
                    >
                      <div className="h-0.5 w-8 mb-2" style={{ backgroundColor: themeStyle.accentHex }} />
                      <p
                        className="text-xs font-bold uppercase tracking-wider"
                        style={{ color: themeStyle.inkHex }}
                      >
                        {section.callout.title}
                      </p>
                      <p className="mt-1.5 text-sm leading-relaxed text-slate-700">
                        {section.callout.body}
                      </p>
                    </aside>
                  )}

                  {section.table && section.table.headers.length > 0 && (
                    <div
                      className={`my-1 overflow-x-auto border ${
                        themeStyle.sharpCorners ? 'rounded-none' : 'rounded-lg'
                      }`}
                      style={{ borderColor: themeStyle.borderHex }}
                    >
                      {section.table.caption && (
                        <div className="px-3.5 py-2 border-b text-xs font-medium text-slate-600 bg-slate-50/70" style={{ borderColor: themeStyle.borderHex }}>
                          {section.table.caption}
                        </div>
                      )}
                      <table className="w-full text-left text-xs border-collapse">
                        <thead>
                          <tr style={{ backgroundColor: themeStyle.tableHeaderHex }}>
                            {section.table.headers.map((header, hIdx) => (
                              <th
                                key={hIdx}
                                className="px-3.5 py-2.5 font-semibold text-white whitespace-nowrap"
                              >
                                {header}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {section.table.rows.map((row, rIdx) => (
                            <tr
                              key={rIdx}
                              style={rIdx % 2 === 1 ? { backgroundColor: themeStyle.tintHex } : undefined}
                            >
                              {section.table!.headers.map((_, cIdx) => (
                                <td
                                  key={cIdx}
                                  className="px-3.5 py-2 text-slate-700 tabular-nums align-top"
                                >
                                  {row[cIdx] ?? ''}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {section.diagram && (
                    <figure
                      className={`my-2 border bg-white p-3 ${
                        themeStyle.sharpCorners ? 'rounded-none' : 'rounded-lg'
                      }`}
                      style={{ borderColor: themeStyle.borderHex }}
                    >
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
