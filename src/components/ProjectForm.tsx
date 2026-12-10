import { useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from 'react';
import {
  Check,
  ChevronDown,
  FileText,
  GraduationCap,
  Image as ImageIcon,
  Loader2,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import type {
  CoverMode,
  DocumentBlueprint,
  DocumentTheme,
  ExportFormat,
  TargetAudience,
  WritingTone,
} from '../types/document';

interface ProjectFormProps {
  title: string;
  description: string;
  targetPages: number;
  blueprint: DocumentBlueprint;
  tone: WritingTone;
  audience: TargetAudience;
  theme: DocumentTheme;
  includeDiagrams: boolean;
  diagramCountOverride?: number;
  authorName: string;
  submittedBy?: string;
  submittedTo?: string;
  classGrade?: string;
  subject?: string;
  rollNumber?: string;
  submissionDate?: string;
  customInstructions: string;
  coverMode: CoverMode;
  uploadedCoverDataUrl: string | null;
  uploadedCoverName: string | null;
  format: ExportFormat;
  isGenerating: boolean;
  isEnriching?: boolean;
  enrichError?: string | null;
  onTitleChange: (value: string) => void;
  onDescriptionChange: (value: string) => void;
  onTargetPagesChange: (pages: number) => void;
  onBlueprintChange: (blueprint: DocumentBlueprint) => void;
  onToneChange: (tone: WritingTone) => void;
  onAudienceChange: (audience: TargetAudience) => void;
  onThemeChange: (theme: DocumentTheme) => void;
  onIncludeDiagramsChange: (include: boolean) => void;
  onDiagramCountOverrideChange?: (count: number | undefined) => void;
  onAuthorNameChange: (value: string) => void;
  onSubmittedByChange?: (value: string) => void;
  onSubmittedToChange?: (value: string) => void;
  onClassGradeChange?: (value: string) => void;
  onSubjectChange?: (value: string) => void;
  onRollNumberChange?: (value: string) => void;
  onSubmissionDateChange?: (value: string) => void;
  onCustomInstructionsChange: (value: string) => void;
  onCoverModeChange: (mode: CoverMode) => void;
  onUploadedCoverChange: (dataUrl: string | null, fileName: string | null) => void;
  onFormatChange: (format: ExportFormat) => void;
  onEnrichBrief?: () => void;
  onSubmit: () => void;
  onCancel: () => void;
}

const SAMPLE_IDEAS = [
  {
    label: 'Urban Microgrid Pilot',
    title: 'Neighborhood Solar Microgrid Feasibility Study',
    description:
      'A practical engineering and community governance plan for connecting 45 residential rooftops in a dense city block into a shared battery-backed microgrid. Covers inverter synchronization, peak-shaving economics, outage islanding behavior, utility interconnection hurdles, and a phased 18-month rollout.',
  },
  {
    label: 'Clinical Handover Tool',
    title: 'Shift Handover Audio Briefs for Acute Care Nursing',
    description:
      'An offline-first tablet workflow that records two-minute structured bedside handover summaries at nurse shift changes, checks for missing medication or vitals updates, and produces a scannable timeline for the incoming team without adding charting fatigue.',
  },
  {
    label: 'Quantum Cryptography',
    title: 'Post-Quantum Lattice Cryptography in Distributed Ledgers',
    description:
      'A comparative assignment analyzing Dilithium and Falcon digital signature schemes against Shor algorithm attacks. Examines lattice hardness assumptions, signature size and verification bandwidth, hardware acceleration trade-offs, and phased protocol migration roadmaps.',
  },
];

const PAGE_QUICK_PICKS = [2, 5, 8, 10, 15];
const MAX_FILE_SIZE = 5 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

const PRE_LAYOUT_PRESETS: Array<{
  id: DocumentTheme;
  name: string;
  subtitle: string;
  accentHex: string;
  inkHex: string;
  surfaceHex: string;
}> = [
  {
    id: 'editorial',
    name: 'Editorial Classic',
    subtitle: 'Serif + Cobalt rule',
    accentHex: '#2563EB',
    inkHex: '#0F172A',
    surfaceHex: '#F8FAFC',
  },
  {
    id: 'swiss',
    name: 'Swiss Grid',
    subtitle: 'Sharp Sans + Crimson',
    accentHex: '#DC2626',
    inkHex: '#18181B',
    surfaceHex: '#FAFAFA',
  },
  {
    id: 'monograph',
    name: 'Academic Monograph',
    subtitle: 'Centered Double-Serif',
    accentHex: '#0F766E',
    inkHex: '#134E4A',
    surfaceHex: '#F0FDFA',
  },
  {
    id: 'executive',
    name: 'Executive Brief',
    subtitle: 'Dark Banner + Gold',
    accentHex: '#B45309',
    inkHex: '#1E293B',
    surfaceHex: '#FFFBEB',
  },
  {
    id: 'modern-tech',
    name: 'Modern Tech Spec',
    subtitle: 'Numbered [01] + Cyan',
    accentHex: '#0284C7',
    inkHex: '#0F172A',
    surfaceHex: '#F0F9FF',
  },
];

function estimateDiagramCount(
  pages: number,
  includeDiagrams: boolean,
  override?: number
): number {
  if (!includeDiagrams) return 0;
  if (typeof override === 'number' && Number.isFinite(override)) {
    return Math.min(7, Math.max(0, Math.round(override)));
  }
  if (pages === 2) return 1;
  if (pages === 3) return 2;
  const bodyPages = Math.max(1, pages - 1);
  return Math.min(7, Math.max(1, Math.round(bodyPages * 0.6)));
}

function estimateWordCount(
  pages: number,
  includeDiagrams: boolean,
  override?: number
): number {
  const diagrams = estimateDiagramCount(pages, includeDiagrams, override);
  const bodyPages = Math.max(1, pages - 1);
  return Math.max(320, bodyPages * 390 - diagrams * 95);
}

export function ProjectForm({
  title,
  description,
  targetPages,
  blueprint,
  tone,
  audience,
  theme,
  includeDiagrams,
  diagramCountOverride,
  authorName,
  submittedBy = '',
  submittedTo = '',
  classGrade = '',
  subject = '',
  rollNumber = '',
  submissionDate = '',
  customInstructions,
  coverMode,
  uploadedCoverDataUrl,
  uploadedCoverName,
  format,
  isGenerating,
  isEnriching = false,
  enrichError = null,
  onTitleChange,
  onDescriptionChange,
  onTargetPagesChange,
  onBlueprintChange,
  onToneChange,
  onAudienceChange,
  onThemeChange,
  onIncludeDiagramsChange,
  onDiagramCountOverrideChange,
  onAuthorNameChange,
  onSubmittedByChange,
  onSubmittedToChange,
  onClassGradeChange,
  onSubjectChange,
  onRollNumberChange,
  onSubmissionDateChange,
  onCustomInstructionsChange,
  onCoverModeChange,
  onUploadedCoverChange,
  onFormatChange,
  onEnrichBrief,
  onSubmit,
  onCancel,
}: ProjectFormProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showAcademicDetails, setShowAcademicDetails] = useState(
    Boolean(submittedBy || submittedTo || classGrade || subject || rollNumber || submissionDate)
  );

  function optimizeImageDataUrl(rawDataUrl: string, mimeType: string): Promise<string> {
    return new Promise((resolve) => {
      if (rawDataUrl.length <= 450_000) {
        resolve(rawDataUrl);
        return;
      }
      const img = new Image();
      img.onload = () => {
        const maxW = 1200;
        const maxH = 800;
        const scale = Math.min(maxW / img.width, maxH / img.height, 1);
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawDataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const outMime = mimeType === 'image/png' && rawDataUrl.length < 700_000 ? 'image/png' : 'image/jpeg';
        const optimized = canvas.toDataURL(outMime, 0.88);
        resolve(optimized.length < rawDataUrl.length ? optimized : rawDataUrl);
      };
      img.onerror = () => resolve(rawDataUrl);
      img.src = rawDataUrl;
    });
  }

  function handleFileSelected(file: File | undefined) {
    setUploadError(null);
    if (!file) return;

    if (!ALLOWED_MIME_TYPES.has(file.type)) {
      setUploadError('Please choose a PNG, JPEG, or WebP image file.');
      return;
    }
    if (file.size > MAX_FILE_SIZE) {
      setUploadError('Image must be 5 MB or smaller.');
      return;
    }

    const reader = new FileReader();
    reader.onload = async () => {
      if (typeof reader.result === 'string') {
        const optimized = await optimizeImageDataUrl(reader.result, file.type);
        onUploadedCoverChange(optimized, file.name);
        onCoverModeChange('upload');
      }
    };
    reader.onerror = () => {
      setUploadError('Could not read the selected image file.');
    };
    reader.readAsDataURL(file);
  }

  function handleInputChange(e: ChangeEvent<HTMLInputElement>) {
    handleFileSelected(e.target.files?.[0]);
    e.target.value = '';
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragging(false);
    handleFileSelected(e.dataTransfer.files?.[0]);
  }

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    if (!isGenerating) {
      onSubmit();
    }
  }

  const canSubmit =
    title.trim().length >= 2 &&
    description.trim().length >= 15 &&
    (coverMode === 'auto' || Boolean(uploadedCoverDataUrl));

  const estWords = estimateWordCount(targetPages, includeDiagrams, diagramCountOverride);
  const estDiagrams = estimateDiagramCount(targetPages, includeDiagrams, diagramCountOverride);

  return (
    <form
      onSubmit={handleFormSubmit}
      className="bg-white border border-slate-200 rounded-xl p-6 lg:p-7 flex flex-col gap-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 pb-3.5">
        <h2 className="font-serif text-xl font-semibold text-slate-900">
          Project Brief
        </h2>
        <div className="flex items-center gap-3 text-xs text-slate-500">
          <span>Presets:</span>
          {SAMPLE_IDEAS.map((sample) => (
            <button
              key={sample.label}
              type="button"
              disabled={isGenerating}
              onClick={() => {
                onTitleChange(sample.title);
                onDescriptionChange(sample.description);
              }}
              className="text-blue-600 hover:text-blue-800 hover:underline font-medium transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {sample.label}
            </button>
          ))}
        </div>
      </div>

      {/* Project Title */}
      <div className="flex flex-col gap-1.5">
        <label htmlFor="project-title" className="text-sm font-medium text-slate-800">
          Project Title
        </label>
        <input
          id="project-title"
          type="text"
          value={title}
          onChange={(e) => onTitleChange(e.target.value)}
          maxLength={160}
          disabled={isGenerating}
          placeholder="e.g., Autonomous Orchard Irrigation Network"
          className="w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15 disabled:bg-slate-50 disabled:text-slate-500"
        />
      </div>

      {/* Core Idea / Description */}
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="project-description" className="text-sm font-medium text-slate-800">
            Core Idea &amp; Description
          </label>
          <div className="flex items-center gap-3">
            {onEnrichBrief && (
              <button
                type="button"
                disabled={isGenerating || isEnriching || title.trim().length < 2}
                onClick={onEnrichBrief}
                title="Gather real-world standards, mechanisms, and metrics to enrich your brief"
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                {isEnriching ? (
                  <>
                    <Loader2 className="h-3 w-3 animate-spin text-blue-600" aria-hidden="true" />
                    <span>Researching...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="h-3 w-3 text-blue-600" aria-hidden="true" />
                    <span>Research &amp; Expand Brief</span>
                  </>
                )}
              </button>
            )}
            <span className="font-mono text-xs tabular-nums text-slate-400">
              {description.length.toLocaleString()} / 8,000
            </span>
          </div>
        </div>
        <textarea
          id="project-description"
          rows={5}
          value={description}
          onChange={(e) => onDescriptionChange(e.target.value)}
          maxLength={8000}
          disabled={isGenerating || isEnriching}
          placeholder="Describe your concept, key mechanisms, or goals—or enter a title above and click Research & Expand Brief to synthesize domain facts automatically."
          className="w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 transition-colors focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15 disabled:bg-slate-50 disabled:text-slate-500 resize-y min-h-[120px]"
        />
        {enrichError && (
          <p role="alert" className="text-xs font-medium text-red-600">
            {enrichError}
          </p>
        )}
      </div>

      {/* Page Count Control (2 - 15 Pages) */}
      <div className="flex flex-col gap-2.5 border-t border-slate-100 pt-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <label htmlFor="page-count-slider" className="text-sm font-medium text-slate-800">
            Document Length
          </label>
          <span className="font-mono text-xs tabular-nums text-slate-600">
            {targetPages} {targetPages === 1 ? 'page' : 'pages'} · ~{estWords.toLocaleString()} words
            {estDiagrams > 0 ? ` · ${estDiagrams} ${estDiagrams === 1 ? 'diagram' : 'diagrams'}` : ''}
          </span>
        </div>

        <input
          id="page-count-slider"
          type="range"
          min={2}
          max={15}
          step={1}
          value={targetPages}
          disabled={isGenerating}
          onChange={(e) => onTargetPagesChange(Number(e.target.value))}
          className="w-full accent-blue-600 cursor-pointer disabled:cursor-not-allowed"
        />

        <div className="flex items-center justify-between gap-1.5">
          {PAGE_QUICK_PICKS.map((p) => (
            <button
              key={p}
              type="button"
              disabled={isGenerating}
              onClick={() => onTargetPagesChange(p)}
              className={`flex-1 rounded-md py-1.5 text-xs font-mono font-medium tabular-nums border transition-colors ${
                targetPages === p
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-200 bg-slate-50/70 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              {p}p
            </button>
          ))}
        </div>
      </div>

      {/* 5 Pre-Layout Presets (Visual Selector) */}
      <div className="flex flex-col gap-2.5 border-t border-slate-100 pt-4">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-sm font-medium text-slate-800">Document Pre-Layout</span>
          <span className="text-xs text-slate-500">Applies to preview, .docx &amp; .pdf</span>
        </div>

        <div
          role="radiogroup"
          aria-label="Document layout preset"
          className="grid grid-cols-2 sm:grid-cols-3 gap-2.5"
        >
          {PRE_LAYOUT_PRESETS.map((preset) => {
            const isSelected = theme === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                role="radio"
                aria-checked={isSelected}
                disabled={isGenerating}
                onClick={() => onThemeChange(preset.id)}
                className={`group relative flex flex-col text-left rounded-lg border p-2.5 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50 ${
                  isSelected
                    ? 'border-slate-900 bg-slate-50/90 ring-1 ring-slate-900'
                    : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/50'
                }`}
              >
                {/* Miniature Structural Wireframe */}
                <div
                  className="w-full h-14 border border-slate-200/80 bg-white overflow-hidden flex flex-col justify-between p-1.5 mb-2"
                  style={{ borderRadius: preset.id === 'swiss' ? '0px' : '4px' }}
                  aria-hidden="true"
                >
                  {preset.id === 'executive' ? (
                    <>
                      <div className="h-4 w-full px-1 flex items-center justify-between" style={{ backgroundColor: preset.inkHex }}>
                        <div className="h-1 w-8 bg-white/80" />
                        <div className="h-1 w-2" style={{ backgroundColor: preset.accentHex }} />
                      </div>
                      <div className="space-y-1 px-0.5">
                        <div className="h-1 w-full bg-slate-200" />
                        <div className="h-1 w-4/5 bg-slate-200" />
                      </div>
                      <div className="h-1.5 w-full border border-amber-200/70" style={{ backgroundColor: preset.surfaceHex }} />
                    </>
                  ) : preset.id === 'swiss' ? (
                    <>
                      <div className="h-1.5 w-full" style={{ backgroundColor: preset.accentHex }} />
                      <div className="space-y-1">
                        <div className="h-1.5 w-3/4 bg-zinc-900" />
                        <div className="h-1 w-full bg-zinc-200" />
                        <div className="h-1 w-2/3 bg-zinc-200" />
                      </div>
                      <div className="grid grid-cols-3 gap-0.5">
                        <div className="h-1.5 bg-zinc-800" />
                        <div className="h-1.5 bg-zinc-200" />
                        <div className="h-1.5 bg-zinc-200" />
                      </div>
                    </>
                  ) : preset.id === 'monograph' ? (
                    <>
                      <div className="flex flex-col items-center gap-1 pt-0.5">
                        <div className="h-1 w-6" style={{ backgroundColor: preset.accentHex }} />
                        <div className="h-1.5 w-10" style={{ backgroundColor: preset.inkHex }} />
                      </div>
                      <div className="space-y-1 px-1">
                        <div className="h-1 w-full bg-slate-200" />
                        <div className="h-1 w-5/6 mx-auto bg-slate-200" />
                      </div>
                      <div className="h-1.5 w-full border border-teal-100" style={{ backgroundColor: preset.surfaceHex }} />
                    </>
                  ) : preset.id === 'modern-tech' ? (
                    <>
                      <div className="flex items-center gap-1">
                        <span className="h-2.5 w-3.5 text-[6px] font-mono font-bold text-white flex items-center justify-center" style={{ backgroundColor: preset.accentHex }}>
                          01
                        </span>
                        <div className="h-1.5 w-9 bg-slate-900" />
                      </div>
                      <div className="h-3.5 w-full border border-sky-200/80 p-0.5 flex flex-col justify-center gap-0.5" style={{ backgroundColor: preset.surfaceHex }}>
                        <div className="h-0.5 w-3/4 bg-sky-700/40" />
                        <div className="h-0.5 w-1/2 bg-sky-700/30" />
                      </div>
                      <div className="h-1 w-full bg-slate-200" />
                    </>
                  ) : (
                    <>
                      <div className="h-0.5 w-6" style={{ backgroundColor: preset.accentHex }} />
                      <div className="h-1.5 w-10 bg-slate-900" />
                      <div className="space-y-1">
                        <div className="h-1 w-full bg-slate-200" />
                        <div className="h-1 w-3/4 bg-slate-200" />
                      </div>
                      <div className="h-1.5 w-full border border-slate-200" style={{ backgroundColor: preset.surfaceHex }} />
                    </>
                  )}
                </div>

                <div className="flex items-start justify-between gap-1">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-900 leading-snug truncate">
                      {preset.name}
                    </p>
                    <p className="text-[11px] text-slate-500 leading-tight truncate">
                      {preset.subtitle}
                    </p>
                  </div>
                  {isSelected && (
                    <Check className="h-3.5 w-3.5 text-slate-900 shrink-0 mt-0.5" aria-hidden="true" />
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Customization Grid */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 border-t border-slate-100 pt-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="doc-blueprint" className="text-xs font-medium text-slate-700">
            Document Blueprint
          </label>
          <select
            id="doc-blueprint"
            value={blueprint}
            disabled={isGenerating}
            onChange={(e) => onBlueprintChange(e.target.value as DocumentBlueprint)}
            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15 disabled:bg-slate-50"
          >
            <option value="technical-proposal">Technical Proposal</option>
            <option value="product-strategy">Product Strategy</option>
            <option value="executive-whitepaper">Executive Whitepaper</option>
            <option value="research-paper">Research Paper</option>
            <option value="case-study">Case Study</option>
          </select>
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor="doc-tone" className="text-xs font-medium text-slate-700">
            Writing Voice
          </label>
          <select
            id="doc-tone"
            value={tone}
            disabled={isGenerating}
            onChange={(e) => onToneChange(e.target.value as WritingTone)}
            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15 disabled:bg-slate-50"
          >
            <option value="direct-editorial">Direct Editorial</option>
            <option value="technical-rigor">Technical Rigor</option>
            <option value="executive-concise">Executive Concise</option>
            <option value="conversational-essay">Conversational Essay</option>
            <option value="academic-journal">Academic Journal</option>
          </select>
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor="doc-audience" className="text-xs font-medium text-slate-700">
            Target Audience
          </label>
          <select
            id="doc-audience"
            value={audience}
            disabled={isGenerating}
            onChange={(e) => onAudienceChange(e.target.value as TargetAudience)}
            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15 disabled:bg-slate-50"
          >
            <option value="practitioners">Practitioners &amp; Engineers</option>
            <option value="executives">Executives &amp; Stakeholders</option>
            <option value="investors">Clients &amp; Investors</option>
            <option value="general-readers">General Readers</option>
          </select>
        </div>
      </div>

      {/* Inline AI Diagrams Toggle & Count */}
      <div className="flex flex-col gap-2.5 rounded-lg border border-slate-200 bg-slate-50/60 px-3.5 py-2.5">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-slate-800">
              Inline AI diagrams &amp; visual figures
            </p>
            <p className="text-[11px] text-slate-500">
              Embeds tailored architecture, flow, chart, or comparison figures across chapters
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={includeDiagrams}
            disabled={isGenerating}
            onClick={() => onIncludeDiagramsChange(!includeDiagrams)}
            className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
              includeDiagrams ? 'bg-blue-600' : 'bg-slate-300'
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                includeDiagrams ? 'translate-x-4' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        {includeDiagrams && onDiagramCountOverrideChange && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-2">
            <span className="text-[11px] font-medium text-slate-600">Figure count:</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={isGenerating}
                onClick={() => onDiagramCountOverrideChange(undefined)}
                className={`px-2 py-0.5 rounded text-[11px] font-medium border transition-colors ${
                  diagramCountOverride === undefined
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                }`}
              >
                Auto ({estimateDiagramCount(targetPages, true)})
              </button>
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <button
                  key={n}
                  type="button"
                  disabled={isGenerating}
                  onClick={() => onDiagramCountOverrideChange(n)}
                  className={`w-6 py-0.5 rounded text-[11px] font-mono tabular-nums border transition-colors ${
                    diagramCountOverride === n
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Cover Image Option */}
      <div className="flex flex-col gap-2.5">
        <span className="text-sm font-medium text-slate-800">Cover Image</span>
        <div
          role="group"
          aria-label="Cover image source"
          className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 border border-slate-200/60"
        >
          <button
            type="button"
            disabled={isGenerating}
            onClick={() => {
              setUploadError(null);
              onCoverModeChange('auto');
            }}
            className={`flex items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
              coverMode === 'auto'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Auto-generate Cover</span>
          </button>
          <button
            type="button"
            disabled={isGenerating}
            onClick={() => onCoverModeChange('upload')}
            className={`flex items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
              coverMode === 'upload'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Upload Image</span>
          </button>
        </div>

        {coverMode === 'upload' && (
          <div className="flex flex-col gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={handleInputChange}
              disabled={isGenerating}
              className="sr-only"
            />
            {uploadedCoverDataUrl ? (
              <div className="flex items-center justify-between gap-4 rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                <div className="flex items-center gap-3 min-w-0">
                  <img
                    src={uploadedCoverDataUrl}
                    alt="Uploaded cover preview"
                    referrerPolicy="no-referrer"
                    className="h-12 w-16 rounded border border-slate-200 object-cover bg-white shrink-0"
                  />
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium text-slate-800">
                      {uploadedCoverName || 'Custom cover image'}
                    </p>
                    <p className="text-xs text-slate-500">Ready for cover page</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={isGenerating}
                    onClick={() => fileInputRef.current?.click()}
                    className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors"
                  >
                    Replace
                  </button>
                  <button
                    type="button"
                    disabled={isGenerating}
                    onClick={() => onUploadedCoverChange(null, null)}
                    aria-label="Remove uploaded image"
                    className="p-1.5 text-slate-500 hover:text-slate-800 rounded-md hover:bg-slate-200/60 transition-colors"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ) : (
              <div
                role="button"
                tabIndex={0}
                onClick={() => fileInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                className={`flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed px-4 py-5 text-center cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                  isDragging
                    ? 'border-blue-500 bg-blue-50/50'
                    : 'border-slate-300 bg-slate-50/50 hover:border-slate-400 hover:bg-slate-50'
                }`}
              >
                <Upload className="h-4 w-4 text-slate-500" aria-hidden="true" />
                <span className="text-xs font-medium text-slate-700">
                  Drop an image here or click to browse
                </span>
                <span className="text-xs text-slate-400">
                  PNG, JPEG, or WebP up to 5 MB
                </span>
              </div>
            )}
            {uploadError && (
              <p role="alert" className="text-xs font-medium text-red-600">
                {uploadError}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Collapsible Academic & Assignment Credentials (Optional) */}
      <div className="border-t border-slate-100 pt-3">
        <button
          type="button"
          onClick={() => setShowAcademicDetails(!showAcademicDetails)}
          className="flex w-full items-center justify-between text-xs font-semibold text-slate-700 hover:text-slate-900 py-1 transition-colors group"
        >
          <div className="flex items-center gap-2">
            <GraduationCap className="h-4 w-4 text-blue-600 group-hover:text-blue-700" aria-hidden="true" />
            <span>Academic &amp; Cover Credentials</span>
            <span className="text-[11px] font-normal text-slate-400">
              (optional)
            </span>
          </div>
          <ChevronDown
            className={`h-4 w-4 text-slate-500 transition-transform ${showAcademicDetails ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </button>

        {showAcademicDetails && (
          <div className="mt-3 flex flex-col gap-3 rounded-lg border border-slate-200/80 bg-slate-50/50 p-3.5">
            <p className="text-[11px] leading-relaxed text-slate-500">
              Fill in only the credentials you want featured in the cover block. Blank fields are strictly omitted without leaving empty placeholders.
            </p>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor="submitted-by" className="text-xs font-medium text-slate-700">
                  Student Name / Submitted By
                </label>
                <input
                  id="submitted-by"
                  type="text"
                  value={submittedBy}
                  maxLength={80}
                  disabled={isGenerating}
                  onChange={(e) => onSubmittedByChange?.(e.target.value)}
                  placeholder="e.g., Alex Morgan"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="submitted-to" className="text-xs font-medium text-slate-700">
                  Instructor / Submitted To
                </label>
                <input
                  id="submitted-to"
                  type="text"
                  value={submittedTo}
                  maxLength={80}
                  disabled={isGenerating}
                  onChange={(e) => onSubmittedToChange?.(e.target.value)}
                  placeholder="e.g., Prof. Sarah Jenkins"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="subject-course" className="text-xs font-medium text-slate-700">
                  Subject / Course Name
                </label>
                <input
                  id="subject-course"
                  type="text"
                  value={subject}
                  maxLength={80}
                  disabled={isGenerating}
                  onChange={(e) => onSubjectChange?.(e.target.value)}
                  placeholder="e.g., CS-401 Distributed Systems"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="class-grade" className="text-xs font-medium text-slate-700">
                  Class / Semester
                </label>
                <input
                  id="class-grade"
                  type="text"
                  value={classGrade}
                  maxLength={60}
                  disabled={isGenerating}
                  onChange={(e) => onClassGradeChange?.(e.target.value)}
                  placeholder="e.g., B.Tech Final Year (Sem 8)"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="roll-number" className="text-xs font-medium text-slate-700">
                  Roll No. / Student ID
                </label>
                <input
                  id="roll-number"
                  type="text"
                  value={rollNumber}
                  maxLength={50}
                  disabled={isGenerating}
                  onChange={(e) => onRollNumberChange?.(e.target.value)}
                  placeholder="e.g., 2024-CS-0842"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="submission-date" className="text-xs font-medium text-slate-700">
                  Submission Date
                </label>
                <input
                  id="submission-date"
                  type="text"
                  value={submissionDate}
                  maxLength={50}
                  disabled={isGenerating}
                  onChange={(e) => onSubmissionDateChange?.(e.target.value)}
                  placeholder="e.g., October 14, 2026 or today"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Collapsible Author & Focus Instructions */}
      <div className="border-t border-slate-100 pt-3">
        <button
          type="button"
          onClick={() => setShowAdvanced(!showAdvanced)}
          className="flex w-full items-center justify-between text-xs font-semibold text-slate-600 hover:text-slate-900 py-1 transition-colors"
        >
          <span>Author attribution &amp; custom instructions (optional)</span>
          <ChevronDown
            className={`h-4 w-4 transition-transform ${showAdvanced ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </button>

        {showAdvanced && (
          <div className="mt-3 flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="author-name" className="text-xs font-medium text-slate-700">
                Author / Organization
              </label>
              <input
                id="author-name"
                type="text"
                value={authorName}
                maxLength={80}
                disabled={isGenerating}
                onChange={(e) => onAuthorNameChange(e.target.value)}
                placeholder="e.g., GridWorks Engineering Team"
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="custom-instructions" className="text-xs font-medium text-slate-700">
                Required Chapters or Editorial Notes
              </label>
              <textarea
                id="custom-instructions"
                rows={2}
                value={customInstructions}
                maxLength={1000}
                disabled={isGenerating}
                onChange={(e) => onCustomInstructionsChange(e.target.value)}
                placeholder="e.g., Include a dedicated regulatory risk section and Q1-Q4 rollout milestones."
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/15 resize-y"
              />
            </div>
          </div>
        )}
      </div>

      {/* Output Format Selector */}
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium text-slate-800">Output Format</span>
        <div
          role="group"
          aria-label="Document output format"
          className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 border border-slate-200/60"
        >
          <button
            type="button"
            disabled={isGenerating}
            onClick={() => onFormatChange('pdf')}
            className={`flex items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
              format === 'pdf'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
            <span>PDF Document (.pdf)</span>
          </button>
          <button
            type="button"
            disabled={isGenerating}
            onClick={() => onFormatChange('docx')}
            className={`flex items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
              format === 'docx'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Word Document (.docx)</span>
          </button>
        </div>
      </div>

      {/* Action Buttons */}
      <div className="pt-1 flex items-center gap-3">
        <button
          type="submit"
          disabled={!canSubmit || isGenerating}
          className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-800 active:scale-[0.99] disabled:opacity-45 disabled:cursor-not-allowed transition-all whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
        >
          {isGenerating ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Building {targetPages}-Page Document...</span>
            </>
          ) : (
            <span>Generate {targetPages}-Page Document</span>
          )}
        </button>

        {isGenerating && (
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-3 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
