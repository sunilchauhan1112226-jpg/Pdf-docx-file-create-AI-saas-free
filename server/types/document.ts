export type ExportFormat = 'pdf' | 'docx';
export type CoverMode = 'auto' | 'upload';
export type PipelineStage = 'drafting' | 'humanizing' | 'cover' | 'compiling' | 'complete';

export type DocumentBlueprint =
  | 'technical-proposal'
  | 'research-paper'
  | 'product-strategy'
  | 'case-study'
  | 'executive-whitepaper';

export type WritingTone =
  | 'direct-editorial'
  | 'technical-rigor'
  | 'executive-concise'
  | 'conversational-essay'
  | 'academic-journal';

export type TargetAudience =
  | 'practitioners'
  | 'executives'
  | 'general-readers'
  | 'investors';

export type DocumentTheme =
  | 'editorial'
  | 'swiss'
  | 'monograph'
  | 'executive'
  | 'modern-tech';

export type DiagramKind = 'architecture' | 'flowchart' | 'timeline' | 'comparison' | 'data-chart';

export interface DesignBlueprint {
  archetype: string;
  primaryHex: string;
  secondaryHex: string;
  neutralTextHex: string;
  headingFont: string;
  bodyFont: string;
  domainVisualIdentity: string;
  confidentialityLabel?: string;
}

export interface SectionCallout {
  title: string;
  body: string;
}

export interface SectionTable {
  caption?: string;
  headers: string[];
  rows: string[][];
}

export interface SectionDiagram {
  title: string;
  caption: string;
  kind: DiagramKind;
  dataUrl: string;
  width: number;
  height: number;
}

export interface DocumentSection {
  heading: string;
  subheading?: string;
  paragraphs: string[];
  callout?: SectionCallout;
  table?: SectionTable;
  diagram?: SectionDiagram;
}

export interface PlannedChapter {
  heading: string;
  subheading?: string;
  focusPoints: string[];
  includeDiagram: boolean;
  diagramKind?: DiagramKind;
  diagramBrief?: string;
  diagramCaption?: string;
  includeCallout?: boolean;
  includeTable?: boolean;
}

export interface DocumentOutlinePlan {
  title: string;
  subtitle: string;
  executiveSummary: string;
  coverVisualConcept: string;
  designBlueprint?: DesignBlueprint;
  chapters: PlannedChapter[];
}

export interface HumanizerMetrics {
  wordCount: number;
  sentenceCount: number;
  avgSentenceLength: number;
  sentenceLengthStdDev: number;
  clichesDetectedAfterCleanup: number;
  estimatedAiScorePct: number;
  readingTimeMinutes: number;
}

export interface AcademicMetadata {
  submittedBy?: string;
  submittedTo?: string;
  classGrade?: string;
  subject?: string;
  rollNumber?: string;
  submissionDate?: string;
}

export interface CompiledDocumentResult extends AcademicMetadata {
  title: string;
  subtitle: string;
  authorName?: string;
  blueprint: DocumentBlueprint;
  tone: WritingTone;
  audience: TargetAudience;
  theme: DocumentTheme;
  designBlueprint?: DesignBlueprint;
  targetPages: number;
  actualPdfPages?: number;
  executiveSummary: string;
  sections: DocumentSection[];
  changesSummary: string[];
  humanizerMetrics: HumanizerMetrics;
  coverDataUrl: string;
  format: ExportFormat;
  fileName: string;
  fileSizeBytes: number;
  wordCount: number;
  readingTimeMinutes: number;
  downloadToken: string;
  downloadUrl: string;
  fileBase64?: string;
  mimeType?: string;
  generatedAt: string;
}

export interface GenerateDocumentRequest extends AcademicMetadata {
  title: string;
  description: string;
  format: ExportFormat;
  coverMode: CoverMode;
  uploadedCoverDataUrl?: string;
  targetPages: number;
  blueprint: DocumentBlueprint;
  tone: WritingTone;
  audience: TargetAudience;
  theme: DocumentTheme;
  includeDiagrams: boolean;
  diagramCountOverride?: number;
  authorName?: string;
  customInstructions?: string;
}
