import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  HeadingLevel,
  ImageRun,
  Packer,
  PageBreak,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import PDFDocument from 'pdfkit';
import type {
  AcademicMetadata,
  DesignBlueprint,
  DocumentBlueprint,
  DocumentSection,
  DocumentTheme,
  ExportFormat,
} from '../types/document.ts';
import type { ProcessedCoverImage } from './coverImage.ts';

const TEMP_DIR = path.resolve(os.tmpdir(), 'folio-exports');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FILE_TTL_MS = 15 * 60 * 1000;

interface TempExportRecord {
  token: string;
  filePath: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  pageCount?: number;
  inlineBase64?: string;
  createdAt: number;
}

const tempRegistry = new Map<string, TempExportRecord>();

function ensureTempDir(): void {
  if (!fs.existsSync(TEMP_DIR)) {
    fs.mkdirSync(TEMP_DIR, { recursive: true });
  }
}

function assertSafeTempPath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  if (!resolved.startsWith(TEMP_DIR + path.sep)) {
    throw new Error('Invalid temporary export file path.');
  }
  return resolved;
}

export function purgeExpiredTempFiles(): void {
  try {
    ensureTempDir();
    const now = Date.now();
    for (const [token, record] of tempRegistry.entries()) {
      if (now - record.createdAt > FILE_TTL_MS) {
        tempRegistry.delete(token);
        fs.promises.unlink(record.filePath).catch(() => undefined);
      }
    }
    const entries = fs.readdirSync(TEMP_DIR);
    for (const entry of entries) {
      const fullPath = assertSafeTempPath(path.join(TEMP_DIR, entry));
      const stat = fs.statSync(fullPath);
      if (now - stat.mtimeMs > FILE_TTL_MS) {
        fs.promises.unlink(fullPath).catch(() => undefined);
      }
    }
  } catch {
    // Ignore cleanup errors on startup sweep
  }
}

const janitorInterval = setInterval(purgeExpiredTempFiles, 5 * 60 * 1000);
janitorInterval.unref();

function sanitizeFileSlug(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return slug || 'project-document';
}

function pdfSafeText(text: string): string {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2014/g, ', ')
    .replace(/\u2013/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u2192/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(/\u2022/g, '-')
    .replace(/\u00A0/g, ' ')
    .replace(/[^\x09\x0A\x0D\x20-\xFF]/g, '');
}

function decodeDataUrlToBuffer(dataUrl: string): Buffer | null {
  const idx = dataUrl.indexOf(',');
  if (idx === -1) return null;
  try {
    return Buffer.from(dataUrl.slice(idx + 1), 'base64');
  } catch {
    return null;
  }
}

interface ThemeStyle {
  pdfHeadingFont: string;
  pdfBodyFont: string;
  docxHeadingFont: string;
  docxBodyFont: string;
  inkHex: string;
  accentHex: string;
  mutedHex: string;
  bodyHex: string;
  tintHex: string;
  borderHex: string;
  tableHeaderHex: string;
  coverVariant: 'classic' | 'swiss' | 'centered' | 'banner' | 'tech';
  radius: number;
}

const THEME_STYLES: Record<DocumentTheme, ThemeStyle> = {
  editorial: {
    pdfHeadingFont: 'Times-Bold',
    pdfBodyFont: 'Helvetica',
    docxHeadingFont: 'Georgia',
    docxBodyFont: 'Calibri',
    inkHex: '0F172A',
    accentHex: '2563EB',
    mutedHex: '64748B',
    bodyHex: '1E293B',
    tintHex: 'F8FAFC',
    borderHex: 'E2E8F0',
    tableHeaderHex: '1B365D',
    coverVariant: 'classic',
    radius: 4,
  },
  swiss: {
    pdfHeadingFont: 'Helvetica-Bold',
    pdfBodyFont: 'Helvetica',
    docxHeadingFont: 'Arial',
    docxBodyFont: 'Arial',
    inkHex: '18181B',
    accentHex: 'DC2626',
    mutedHex: '71717A',
    bodyHex: '27272A',
    tintHex: 'FAFAFA',
    borderHex: 'D4D4D8',
    tableHeaderHex: '18181B',
    coverVariant: 'swiss',
    radius: 0,
  },
  monograph: {
    pdfHeadingFont: 'Times-Bold',
    pdfBodyFont: 'Times-Roman',
    docxHeadingFont: 'Georgia',
    docxBodyFont: 'Georgia',
    inkHex: '134E4A',
    accentHex: '0F766E',
    mutedHex: '475569',
    bodyHex: '1E293B',
    tintHex: 'F0FDFA',
    borderHex: 'CCFBF1',
    tableHeaderHex: '134E4A',
    coverVariant: 'centered',
    radius: 3,
  },
  executive: {
    pdfHeadingFont: 'Times-Bold',
    pdfBodyFont: 'Helvetica',
    docxHeadingFont: 'Georgia',
    docxBodyFont: 'Calibri',
    inkHex: '1E293B',
    accentHex: 'B45309',
    mutedHex: '475569',
    bodyHex: '1E293B',
    tintHex: 'FFFBEB',
    borderHex: 'FDE68A',
    tableHeaderHex: '1E293B',
    coverVariant: 'banner',
    radius: 4,
  },
  'modern-tech': {
    pdfHeadingFont: 'Helvetica-Bold',
    pdfBodyFont: 'Helvetica',
    docxHeadingFont: 'Segoe UI',
    docxBodyFont: 'Segoe UI',
    inkHex: '0F172A',
    accentHex: '0284C7',
    mutedHex: '475569',
    bodyHex: '1E293B',
    tintHex: 'F0F9FF',
    borderHex: 'BAE6FD',
    tableHeaderHex: '0F172A',
    coverVariant: 'tech',
    radius: 3,
  },
};

const BLUEPRINT_LABELS: Record<DocumentBlueprint, string> = {
  'technical-proposal': 'TECHNICAL PROPOSAL',
  'research-paper': 'RESEARCH PAPER',
  'product-strategy': 'PRODUCT STRATEGY',
  'case-study': 'CASE STUDY',
  'executive-whitepaper': 'EXECUTIVE WHITEPAPER',
};

export interface CompileInput extends AcademicMetadata {
  title: string;
  subtitle: string;
  authorName?: string;
  blueprint: DocumentBlueprint;
  theme: DocumentTheme;
  designBlueprint?: DesignBlueprint;
  targetPages?: number;
  executiveSummary: string;
  sections: DocumentSection[];
  cover: ProcessedCoverImage;
  format: ExportFormat;
  wordCount: number;
  readingTimeMinutes: number;
  generatedDateLabel: string;
}

interface PdfLayoutTuning {
  fontSize: number;
  lineGap: number;
  paraGap: number;
  maxFigHeight: number;
  sectionRuleGap: number;
  forceBreakIndices?: Set<number>;
}

async function renderPdfPass(
  input: CompileInput,
  tuning: PdfLayoutTuning
): Promise<{ buffer: Buffer; pageCount: number }> {
  const style = THEME_STYLES[input.theme] ?? THEME_STYLES.editorial;
  const blueprintLabel =
    input.designBlueprint?.confidentialityLabel ||
    BLUEPRINT_LABELS[input.blueprint] ||
    'PROJECT DOCUMENT';

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margins: { top: 62, bottom: 58, left: 64, right: 64 },
      bufferPages: true,
      info: {
        Title: pdfSafeText(input.title),
        Subject: pdfSafeText(input.subtitle),
        Author: pdfSafeText(input.submittedBy || input.authorName || 'Folio Editorial Studio'),
        Creator: 'Folio Editorial Studio',
      },
    });

    const chunks: Buffer[] = [];
    let totalPages = 1;
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => {
      resolve({ buffer: Buffer.concat(chunks), pageCount: totalPages });
    });
    doc.on('error', reject);

    const pageWidth = doc.page.width;
    const pageHeight = doc.page.height;
    const contentWidth = pageWidth - doc.page.margins.left - doc.page.margins.right;

    const kickerParts = [blueprintLabel, input.generatedDateLabel.toUpperCase()];
    const primaryAuthor = input.submittedBy?.trim() || input.authorName?.trim();
    if (primaryAuthor) {
      kickerParts.push(primaryAuthor.toUpperCase());
    }
    const titleSize = input.title.length > 62 ? 21 : 25;

    // --- PAGE 1: PRE-LAYOUT COVER PAGE ---
    if (style.coverVariant === 'banner') {
      // Executive Brief: Full-width Slate Banner with Gold Accent Rule
      const bannerStartY = 48;
      doc.font(style.pdfHeadingFont).fontSize(titleSize);
      const titleH = doc.heightOfString(pdfSafeText(input.title), {
        width: contentWidth - 36,
        lineGap: 3,
      });
      doc.font(style.pdfBodyFont).fontSize(10.5);
      const subH = input.subtitle
        ? doc.heightOfString(pdfSafeText(input.subtitle), { width: contentWidth - 36, lineGap: 3 })
        : 0;
      const bannerH = 44 + titleH + (subH > 0 ? subH + 10 : 0) + 18;

      doc
        .roundedRect(doc.page.margins.left, bannerStartY, contentWidth, bannerH, style.radius)
        .fill(`#${style.tableHeaderHex}`);
      doc
        .rect(doc.page.margins.left + 18, bannerStartY + 18, 48, 2.5)
        .fill(`#${style.accentHex}`);

      doc
        .font('Helvetica-Bold')
        .fontSize(8)
        .fillColor('#CBD5E1')
        .text(
          pdfSafeText(kickerParts.join('  ·  ')),
          doc.page.margins.left + 18,
          bannerStartY + 28,
          { width: contentWidth - 36 }
        );

      doc
        .font(style.pdfHeadingFont)
        .fontSize(titleSize)
        .fillColor('#FFFFFF')
        .text(pdfSafeText(input.title), doc.page.margins.left + 18, doc.y + 5, {
          width: contentWidth - 36,
          lineGap: 3,
        });

      if (input.subtitle) {
        doc
          .font(style.pdfBodyFont)
          .fontSize(10.5)
          .fillColor('#E2E8F0')
          .text(pdfSafeText(input.subtitle), doc.page.margins.left + 18, doc.y + 6, {
            width: contentWidth - 36,
            lineGap: 3,
          });
      }
      doc.y = bannerStartY + bannerH + 12;
    } else if (style.coverVariant === 'centered') {
      // Academic Monograph: Centered Formal Title Layout
      doc
        .moveTo(doc.page.margins.left, 56)
        .lineTo(pageWidth - doc.page.margins.right, 56)
        .lineWidth(1.5)
        .strokeColor(`#${style.inkHex}`)
        .stroke();

      doc
        .font('Helvetica-Bold')
        .fontSize(8.5)
        .fillColor(`#${style.accentHex}`)
        .text(pdfSafeText(kickerParts.join('  ·  ')), doc.page.margins.left, 68, {
          width: contentWidth,
          align: 'center',
        });

      doc.moveDown(0.5);
      doc
        .font(style.pdfHeadingFont)
        .fontSize(titleSize)
        .fillColor(`#${style.inkHex}`)
        .text(pdfSafeText(input.title), doc.page.margins.left, doc.y, {
          width: contentWidth,
          align: 'center',
          lineGap: 3.5,
        });

      if (input.subtitle) {
        doc.moveDown(0.35);
        doc
          .font(style.pdfBodyFont)
          .fontSize(11)
          .fillColor(`#${style.mutedHex}`)
          .text(pdfSafeText(input.subtitle), doc.page.margins.left, doc.y, {
            width: contentWidth,
            align: 'center',
            lineGap: 3.5,
          });
      }

      doc.moveDown(0.5);
      const centerRuleW = 120;
      const centerRuleX = doc.page.margins.left + (contentWidth - centerRuleW) / 2;
      doc
        .moveTo(centerRuleX, doc.y)
        .lineTo(centerRuleX + centerRuleW, doc.y)
        .lineWidth(1)
        .strokeColor(`#${style.accentHex}`)
        .stroke();
      doc.moveDown(0.4);
    } else if (style.coverVariant === 'swiss') {
      // Swiss Minimal Grid: Full-width bold top strip + crisp square grid
      doc.rect(doc.page.margins.left, 54, contentWidth, 5).fill(`#${style.accentHex}`);
      doc
        .font('Helvetica-Bold')
        .fontSize(8.5)
        .fillColor(`#${style.inkHex}`)
        .text(pdfSafeText(kickerParts.join('  /  ')), doc.page.margins.left, 70, {
          width: contentWidth,
        });

      doc.moveDown(0.55);
      doc
        .font(style.pdfHeadingFont)
        .fontSize(titleSize + 1)
        .fillColor(`#${style.inkHex}`)
        .text(pdfSafeText(input.title), {
          width: contentWidth,
          lineGap: 2.5,
        });

      if (input.subtitle) {
        doc.moveDown(0.3);
        doc
          .font(style.pdfBodyFont)
          .fontSize(11)
          .fillColor(`#${style.mutedHex}`)
          .text(pdfSafeText(input.subtitle), {
            width: contentWidth,
            lineGap: 3,
          });
      }
      doc.moveDown(0.35);
      doc
        .moveTo(doc.page.margins.left, doc.y)
        .lineTo(pageWidth - doc.page.margins.right, doc.y)
        .lineWidth(0.75)
        .strokeColor(`#${style.borderHex}`)
        .stroke();
    } else if (style.coverVariant === 'tech') {
      // Modern Tech Spec: Structured Header Frame with Cyan Accent Accentuated Tag
      doc.rect(doc.page.margins.left, 56, 72, 3).fill(`#${style.accentHex}`);
      doc
        .font('Helvetica-Bold')
        .fontSize(8)
        .fillColor(`#${style.accentHex}`)
        .text(pdfSafeText(`SPECIFICATION  ·  ${kickerParts.join('  ·  ')}`), doc.page.margins.left, 68, {
          width: contentWidth,
        });

      doc.moveDown(0.55);
      doc
        .font(style.pdfHeadingFont)
        .fontSize(titleSize)
        .fillColor(`#${style.inkHex}`)
        .text(pdfSafeText(input.title), {
          width: contentWidth,
          lineGap: 3,
        });

      if (input.subtitle) {
        doc.moveDown(0.3);
        doc
          .font(style.pdfBodyFont)
          .fontSize(11)
          .fillColor(`#${style.bodyHex}`)
          .text(pdfSafeText(input.subtitle), {
            width: contentWidth,
            lineGap: 3,
          });
      }
    } else {
      // Editorial Classic
      doc.rect(doc.page.margins.left, 64, 54, 2.5).fill(`#${style.accentHex}`);
      doc
        .font('Helvetica')
        .fontSize(8.5)
        .fillColor(`#${style.mutedHex}`)
        .text(pdfSafeText(kickerParts.join('  ·  ')), doc.page.margins.left, 78, {
          width: contentWidth,
        });

      doc.moveDown(0.7);
      doc
        .font(style.pdfHeadingFont)
        .fontSize(titleSize)
        .fillColor(`#${style.inkHex}`)
        .text(pdfSafeText(input.title), {
          width: contentWidth,
          lineGap: 3.5,
        });

      if (input.subtitle) {
        doc.moveDown(0.35);
        doc
          .font(style.pdfBodyFont)
          .fontSize(11.5)
          .fillColor(`#${style.bodyHex}`)
          .text(pdfSafeText(input.subtitle), {
            width: contentWidth,
            lineGap: 3.5,
          });
      }
    }

    // Optional Academic Credentials Box (zero placeholders if empty)
    const academicFields: Array<{ label: string; value: string }> = [
      input.submittedBy ? { label: 'Submitted By', value: input.submittedBy } : null,
      input.submittedTo ? { label: 'Submitted To', value: input.submittedTo } : null,
      input.subject ? { label: 'Subject', value: input.subject } : null,
      input.classGrade ? { label: 'Class / Grade', value: input.classGrade } : null,
      input.rollNumber ? { label: 'Roll No. / ID', value: input.rollNumber } : null,
      input.submissionDate ? { label: 'Date', value: input.submissionDate } : null,
    ].filter((item): item is { label: string; value: string } => Boolean(item));

    if (academicFields.length > 0) {
      doc.moveDown(0.5);
      const startBoxY = doc.y;
      const numRows = Math.ceil(academicFields.length / 2);
      const boxHeight = 14 + numRows * 17;

      doc
        .roundedRect(doc.page.margins.left, startBoxY, contentWidth, boxHeight, style.radius)
        .fillAndStroke(`#${style.tintHex}`, `#${style.borderHex}`);

      for (let fIdx = 0; fIdx < academicFields.length; fIdx++) {
        const field = academicFields[fIdx];
        const isRightCol = fIdx % 2 === 1;
        const rowIdx = Math.floor(fIdx / 2);
        const colX = isRightCol
          ? doc.page.margins.left + contentWidth * 0.52
          : doc.page.margins.left + 12;
        const rowY = startBoxY + 8 + rowIdx * 17;
        const colW = contentWidth * 0.45;

        doc
          .font('Helvetica-Bold')
          .fontSize(8)
          .fillColor(`#${style.mutedHex}`)
          .text(`${pdfSafeText(field.label)}: `, colX, rowY, { continued: true, width: colW })
          .font('Helvetica')
          .fillColor(`#${style.inkHex}`)
          .text(pdfSafeText(field.value), { width: colW, ellipsis: true });
      }

      doc.y = startBoxY + boxHeight + 10;
    } else {
      doc.moveDown(0.6);
    }

    // Measure available vertical space so Page 1 fits cleanly on 1 page without overflow
    const summaryEstHeight = input.executiveSummary
      ? Math.min(110, doc.heightOfString(pdfSafeText(input.executiveSummary), { width: contentWidth, lineGap: 3.5 }))
      : 0;
    const reservedBottom = summaryEstHeight + 108;
    const maxCoverHeight = Math.max(80, Math.min(215, pageHeight - doc.y - reservedBottom));
    const scale = Math.min(contentWidth / input.cover.width, maxCoverHeight / input.cover.height, 1);
    const drawWidth = Math.round(input.cover.width * scale);
    const drawHeight = Math.round(input.cover.height * scale);
    const imgX = doc.page.margins.left + Math.round((contentWidth - drawWidth) / 2);
    const imgY = doc.y;

    doc.image(input.cover.pngBuffer, imgX, imgY, {
      width: drawWidth,
      height: drawHeight,
    });
    doc
      .rect(imgX, imgY, drawWidth, drawHeight)
      .lineWidth(0.75)
      .strokeColor(`#${style.borderHex}`)
      .stroke();

    doc.y = imgY + drawHeight + 14;

    if (input.executiveSummary) {
      doc
        .font(style.pdfBodyFont)
        .fontSize(10)
        .fillColor(`#${style.mutedHex}`)
        .text(pdfSafeText(input.executiveSummary), doc.page.margins.left, doc.y, {
          width: contentWidth,
          lineGap: 3.5,
          align: style.coverVariant === 'centered' ? 'center' : 'left',
        });
    }

    const coverFooterY = pageHeight - 76;
    doc
      .moveTo(doc.page.margins.left, coverFooterY)
      .lineTo(pageWidth - doc.page.margins.right, coverFooterY)
      .lineWidth(0.75)
      .strokeColor(`#${style.borderHex}`)
      .stroke();

    const diagramTotal = input.sections.filter((s) => Boolean(s.diagram)).length;
    const metaItems = [
      `${input.wordCount.toLocaleString()} words`,
      `${input.sections.length} sections`,
      ...(diagramTotal > 0 ? [`${diagramTotal} figures`] : []),
      `${input.readingTimeMinutes} min read`,
    ];

    const prevPage1Bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc
      .font('Helvetica')
      .fontSize(8.5)
      .fillColor(`#${style.mutedHex}`)
      .text(pdfSafeText(metaItems.join('  ·  ')), doc.page.margins.left, coverFooterY + 11, {
        width: contentWidth,
        lineBreak: false,
      });
    doc.page.margins.bottom = prevPage1Bottom;

    // --- BODY PAGES ---
    const drawBodyHeader = () => {
      doc
        .font('Helvetica')
        .fontSize(8)
        .fillColor(`#${style.mutedHex}`)
        .text(pdfSafeText(input.title), doc.page.margins.left, 36, {
          width: contentWidth * 0.72,
          ellipsis: true,
          lineBreak: false,
        });

      doc
        .font('Helvetica-Bold')
        .fontSize(8)
        .fillColor(`#${style.accentHex}`)
        .text(pdfSafeText(blueprintLabel), doc.page.margins.left, 36, {
          width: contentWidth,
          align: 'right',
        });

      doc
        .moveTo(doc.page.margins.left, 50)
        .lineTo(pageWidth - doc.page.margins.right, 50)
        .lineWidth(0.5)
        .strokeColor(`#${style.borderHex}`)
        .stroke();

      doc.y = 66;
    };

    const startBodyPage = () => {
      doc.addPage();
      drawBodyHeader();
    };

    startBodyPage();

    let figureCounter = 0;
    const bodyFontSize = tuning.fontSize;
    const bodyLineGap = tuning.lineGap;
    const bodyParaGap = tuning.paraGap;
    const maxFigHeight = tuning.maxFigHeight;

    for (let i = 0; i < input.sections.length; i++) {
      const section = input.sections[i];

      if (i > 0 && tuning.forceBreakIndices?.has(i) && doc.y > 120) {
        startBodyPage();
      } else {
        // Prevent orphaned headings at bottom of a page
        const orphanThreshold = 68;
        if (doc.y > pageHeight - doc.page.margins.bottom - orphanThreshold) {
          startBodyPage();
        }
      }

      const chapterNum = String(i + 1).padStart(2, '0');
      const sectionEyebrow =
        style.coverVariant === 'swiss'
          ? `${chapterNum} /`
          : style.coverVariant === 'tech'
          ? `[${chapterNum}] SPECIFICATION`
          : style.coverVariant === 'centered'
          ? `CHAPTER ${chapterNum}`
          : `SECTION ${chapterNum}`;

      doc
        .font('Helvetica-Bold')
        .fontSize(8.5)
        .fillColor(`#${style.accentHex}`)
        .text(sectionEyebrow, doc.page.margins.left, doc.y, {
          width: contentWidth,
        });

      doc.moveDown(0.18);

      doc
        .font(style.pdfHeadingFont)
        .fontSize(14.5)
        .fillColor(`#${style.inkHex}`)
        .text(pdfSafeText(section.heading), {
          width: contentWidth,
          lineGap: 3,
        });

      if (section.subheading) {
        doc.moveDown(0.15);
        doc
          .font('Helvetica-Bold')
          .fontSize(10)
          .fillColor(`#${style.mutedHex}`)
          .text(pdfSafeText(section.subheading), {
            width: contentWidth,
            lineGap: 2.5,
          });
      }

      if (style.coverVariant === 'swiss' || style.coverVariant === 'tech') {
        doc.moveDown(0.25);
        doc
          .moveTo(doc.page.margins.left, doc.y)
          .lineTo(pageWidth - doc.page.margins.right, doc.y)
          .lineWidth(0.75)
          .strokeColor(`#${style.borderHex}`)
          .stroke();
      }

      doc.moveDown(0.35);

      const firstPara = section.paragraphs[0];
      if (firstPara) {
        doc
          .font(style.pdfBodyFont)
          .fontSize(bodyFontSize)
          .fillColor(`#${style.bodyHex}`)
          .text(pdfSafeText(firstPara), {
            width: contentWidth,
            lineGap: bodyLineGap,
            paragraphGap: bodyParaGap,
          });
      }

      // Render section diagram right after opening paragraph if attached
      if (section.diagram) {
        const imgBuf = decodeDataUrlToBuffer(section.diagram.dataUrl);
        if (imgBuf) {
          figureCounter++;
          const figScale = Math.min(
            contentWidth / section.diagram.width,
            maxFigHeight / section.diagram.height,
            1
          );
          const figW = Math.round(section.diagram.width * figScale);
          const figH = Math.round(section.diagram.height * figScale);
          const neededHeight = figH + 34;

          if (doc.y + neededHeight > pageHeight - doc.page.margins.bottom - 14) {
            startBodyPage();
          }

          doc.moveDown(0.2);
          const figX = doc.page.margins.left + Math.round((contentWidth - figW) / 2);
          const figY = doc.y;

          doc.image(imgBuf, figX, figY, { width: figW, height: figH });
          doc
            .rect(figX, figY, figW, figH)
            .lineWidth(0.75)
            .strokeColor(`#${style.borderHex}`)
            .stroke();

          doc.y = figY + figH + 5;
          doc
            .font('Helvetica')
            .fontSize(8)
            .fillColor(`#${style.mutedHex}`)
            .text(
              pdfSafeText(`Figure ${figureCounter}: ${section.diagram.caption}`),
              doc.page.margins.left,
              doc.y,
              { width: contentWidth, align: 'center' }
            );
          doc.moveDown(0.45);
        }
      }

      for (let pIdx = 1; pIdx < section.paragraphs.length; pIdx++) {
        if (doc.y > pageHeight - doc.page.margins.bottom - 45) {
          startBodyPage();
        }
        doc
          .font(style.pdfBodyFont)
          .fontSize(bodyFontSize)
          .fillColor(`#${style.bodyHex}`)
          .text(pdfSafeText(section.paragraphs[pIdx]), {
            width: contentWidth,
            lineGap: bodyLineGap,
            paragraphGap: bodyParaGap,
          });
      }

      // Render structured Callout Box if present
      if (section.callout) {
        const cTitle = pdfSafeText(section.callout.title);
        const cBody = pdfSafeText(section.callout.body);
        doc.font('Helvetica-Bold').fontSize(9.2);
        const tH = doc.heightOfString(cTitle, { width: contentWidth - 24 });
        doc.font(style.pdfBodyFont).fontSize(9.2);
        const bH = doc.heightOfString(cBody, { width: contentWidth - 24, lineGap: 3 });
        const boxH = tH + bH + 22;

        if (doc.y + boxH > pageHeight - doc.page.margins.bottom - 16) {
          startBodyPage();
        }

        doc.moveDown(0.25);
        const cY = doc.y;
        doc
          .roundedRect(doc.page.margins.left, cY, contentWidth, boxH, style.radius)
          .fillAndStroke(`#${style.tintHex}`, `#${style.borderHex}`);
        doc
          .rect(doc.page.margins.left, cY, contentWidth, 2)
          .fill(`#${style.accentHex}`);

        doc
          .font('Helvetica-Bold')
          .fontSize(9.2)
          .fillColor(`#${style.inkHex}`)
          .text(cTitle, doc.page.margins.left + 12, cY + 9, { width: contentWidth - 24 });

        doc
          .font(style.pdfBodyFont)
          .fontSize(9.2)
          .fillColor(`#${style.bodyHex}`)
          .text(cBody, doc.page.margins.left + 12, doc.y + 3, {
            width: contentWidth - 24,
            lineGap: 3,
          });

        doc.y = cY + boxH + 10;
      }

      // Render structured Data / Comparison Table if present
      if (section.table && section.table.headers.length >= 2 && section.table.rows.length > 0) {
        const colCount = section.table.headers.length;
        const colWidth = contentWidth / colCount;
        const headerH = 22;
        const rowHeights = section.table.rows.map((row) => {
          doc.font(style.pdfBodyFont).fontSize(8.5);
          const maxCellH = Math.max(
            ...row.slice(0, colCount).map((cell) =>
              doc.heightOfString(pdfSafeText(String(cell)), { width: colWidth - 12, lineGap: 2 })
            )
          );
          return Math.max(18, maxCellH + 10);
        });
        const totalTableH =
          (section.table.caption ? 16 : 0) +
          headerH +
          rowHeights.reduce((sum, h) => sum + h, 0) +
          10;

        if (doc.y + Math.min(totalTableH, 160) > pageHeight - doc.page.margins.bottom - 16) {
          startBodyPage();
        }

        doc.moveDown(0.2);
        if (section.table.caption) {
          doc
            .font('Helvetica-Bold')
            .fontSize(8.5)
            .fillColor(`#${style.mutedHex}`)
            .text(pdfSafeText(section.table.caption), doc.page.margins.left, doc.y, {
              width: contentWidth,
            });
          doc.moveDown(0.25);
        }

        const drawTableHeader = (yPos: number) => {
          doc
            .rect(doc.page.margins.left, yPos, contentWidth, headerH)
            .fill(`#${style.tableHeaderHex}`);
          section.table!.headers.forEach((h, colIdx) => {
            doc
              .font('Helvetica-Bold')
              .fontSize(8.5)
              .fillColor('#FFFFFF')
              .text(pdfSafeText(h), doc.page.margins.left + colIdx * colWidth + 6, yPos + 6, {
                width: colWidth - 12,
                ellipsis: true,
                lineBreak: false,
              });
          });
          return yPos + headerH;
        };

        let tableY = drawTableHeader(doc.y);
        for (let rIdx = 0; rIdx < section.table.rows.length; rIdx++) {
          const rH = rowHeights[rIdx];
          if (tableY + rH > pageHeight - doc.page.margins.bottom - 16) {
            startBodyPage();
            tableY = drawTableHeader(doc.y);
          }

          if (rIdx % 2 === 1) {
            doc
              .rect(doc.page.margins.left, tableY, contentWidth, rH)
              .fill('#F8FAFC');
          }
          doc
            .rect(doc.page.margins.left, tableY, contentWidth, rH)
            .lineWidth(0.4)
            .strokeColor(`#${style.borderHex}`)
            .stroke();

          const row = section.table.rows[rIdx];
          for (let cIdx = 0; cIdx < colCount; cIdx++) {
            doc
              .font(style.pdfBodyFont)
              .fontSize(8.5)
              .fillColor(`#${style.bodyHex}`)
              .text(
                pdfSafeText(String(row[cIdx] ?? '-')),
                doc.page.margins.left + cIdx * colWidth + 6,
                tableY + 5,
                { width: colWidth - 12, lineGap: 2 }
              );
          }
          tableY += rH;
        }
        doc.y = tableY + 10;
      }

      if (i < input.sections.length - 1) {
        doc.moveDown(0.35 * tuning.sectionRuleGap);
        if (doc.y < pageHeight - doc.page.margins.bottom - 95) {
          doc
            .moveTo(doc.page.margins.left, doc.y)
            .lineTo(pageWidth - doc.page.margins.right, doc.y)
            .lineWidth(0.4)
            .strokeColor(`#${style.borderHex}`)
            .stroke();
          doc.moveDown(0.55 * tuning.sectionRuleGap);
        }
      }
    }

    // Add page footers & numbers across body pages (pages 2..N)
    const range = doc.bufferedPageRange();
    totalPages = range.count;
    for (let idx = 1; idx < range.count; idx++) {
      doc.switchToPage(idx);
      const prevBottomMargin = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc
        .font('Helvetica')
        .fontSize(8)
        .fillColor(`#${style.mutedHex}`)
        .text(
          pdfSafeText(input.submittedBy || input.authorName || 'Folio Editorial Studio'),
          doc.page.margins.left,
          pageHeight - 38,
          { width: contentWidth * 0.6, lineBreak: false }
        );
      doc
        .font('Helvetica')
        .fontSize(8)
        .fillColor(`#${style.mutedHex}`)
        .text(
          `Page ${idx} of ${range.count - 1}`,
          doc.page.margins.left,
          pageHeight - 38,
          { width: contentWidth, align: 'right', lineBreak: false }
        );
      doc.page.margins.bottom = prevBottomMargin;
    }

    doc.end();
  });
}

export async function compilePdfBuffer(
  input: CompileInput
): Promise<{ buffer: Buffer; pageCount: number }> {
  const isShortDoc = Boolean(input.targetPages && input.targetPages <= 4);
  const tuning: PdfLayoutTuning = {
    fontSize: isShortDoc ? 9.8 : 10,
    lineGap: isShortDoc ? 3.4 : 3.6,
    paraGap: isShortDoc ? 5 : 6,
    maxFigHeight: isShortDoc ? 130 : 145,
    sectionRuleGap: 1,
  };

  let best = await renderPdfPass(input, tuning);
  const target = input.targetPages;
  if (!target || best.pageCount === target) {
    return best;
  }

  // Case 1: Rendered slightly too tall -> tighten smoothly across up to 3 passes
  if (best.pageCount > target) {
    for (let step = 0; step < 3 && best.pageCount > target; step++) {
      tuning.fontSize = Math.max(8.6, Number((tuning.fontSize - 0.45).toFixed(2)));
      tuning.lineGap = Math.max(2.0, Number((tuning.lineGap - 0.5).toFixed(2)));
      tuning.paraGap = Math.max(2.5, Number((tuning.paraGap - 1.2).toFixed(2)));
      tuning.maxFigHeight = Math.max(85, tuning.maxFigHeight - 22);
      tuning.sectionRuleGap = Math.max(0.3, Number((tuning.sectionRuleGap - 0.3).toFixed(2)));
      const candidate = await renderPdfPass(input, tuning);
      if (
        Math.abs(candidate.pageCount - target) <= Math.abs(best.pageCount - target) ||
        candidate.pageCount <= target
      ) {
        best = candidate;
      }
    }
    return best;
  }

  // Case 2: Rendered slightly short -> open rhythm cleanly and/or paginate final chapters without exceeding target
  for (let step = 0; step < 2 && best.pageCount < target; step++) {
    const nextTuning: PdfLayoutTuning = {
      fontSize: Math.min(10.8, Number((tuning.fontSize + 0.35).toFixed(2))),
      lineGap: Math.min(5.2, Number((tuning.lineGap + 0.7).toFixed(2))),
      paraGap: Math.min(10, Number((tuning.paraGap + 2).toFixed(2))),
      maxFigHeight: Math.min(195, tuning.maxFigHeight + 25),
      sectionRuleGap: Math.min(2, Number((tuning.sectionRuleGap + 0.5).toFixed(2))),
      forceBreakIndices: tuning.forceBreakIndices,
    };
    const candidate = await renderPdfPass(input, nextTuning);
    if (candidate.pageCount <= target) {
      Object.assign(tuning, nextTuning);
      best = candidate;
    } else {
      break;
    }
  }

  // If still under target and there are multiple chapters, try adding clean chapter breaks starting from later/spaced chapters
  if (best.pageCount < target && input.sections.length >= 2) {
    const breakSet = new Set<number>(tuning.forceBreakIndices ?? []);
    // Order candidate section break indices from last to first (or spaced)
    const candidates: number[] = [];
    for (let idx = input.sections.length - 1; idx >= 1; idx--) {
      candidates.push(idx);
    }
    for (const idx of candidates) {
      if (best.pageCount >= target) break;
      breakSet.add(idx);
      const candidate = await renderPdfPass(input, { ...tuning, forceBreakIndices: new Set(breakSet) });
      if (candidate.pageCount <= target && candidate.pageCount > best.pageCount) {
        best = candidate;
      } else if (candidate.pageCount > target) {
        breakSet.delete(idx);
      }
    }
  }

  return best;
}

export async function compileDocxBuffer(input: CompileInput): Promise<Buffer> {
  const style = THEME_STYLES[input.theme] ?? THEME_STYLES.editorial;
  const blueprintLabel =
    input.designBlueprint?.confidentialityLabel ||
    BLUEPRINT_LABELS[input.blueprint] ||
    'PROJECT DOCUMENT';

  const maxDocxImgWidth = 540;
  const maxDocxImgHeight = 310;
  const scale = Math.min(maxDocxImgWidth / input.cover.width, maxDocxImgHeight / input.cover.height, 1);
  const imgWidth = Math.max(120, Math.round(input.cover.width * scale));
  const imgHeight = Math.max(90, Math.round(input.cover.height * scale));

  const kickerParts = [blueprintLabel, input.generatedDateLabel.toUpperCase()];
  const primaryAuthor = input.submittedBy?.trim() || input.authorName?.trim();
  if (primaryAuthor) {
    kickerParts.push(primaryAuthor.toUpperCase());
  }

  const academicFields: Array<{ label: string; value: string }> = [
    input.submittedBy ? { label: 'Submitted By', value: input.submittedBy } : null,
    input.submittedTo ? { label: 'Submitted To', value: input.submittedTo } : null,
    input.subject ? { label: 'Subject', value: input.subject } : null,
    input.classGrade ? { label: 'Class / Grade', value: input.classGrade } : null,
    input.rollNumber ? { label: 'Roll No. / ID', value: input.rollNumber } : null,
    input.submissionDate ? { label: 'Date', value: input.submissionDate } : null,
  ].filter((item): item is { label: string; value: string } => Boolean(item));

  let academicTable: Table | null = null;
  if (academicFields.length > 0) {
    const tableRows: TableRow[] = [];
    for (let r = 0; r < academicFields.length; r += 2) {
      const left = academicFields[r];
      const right = academicFields[r + 1];
      tableRows.push(
        new TableRow({
          children: [
            new TableCell({
              width: { size: 50, type: WidthType.PERCENTAGE },
              shading: { fill: style.tintHex, type: ShadingType.CLEAR },
              margins: { top: 80, bottom: 80, left: 120, right: 120 },
              children: [
                new Paragraph({
                  children: [
                    new TextRun({ text: `${left.label}: `, bold: true, size: 18, color: style.mutedHex, font: style.docxBodyFont }),
                    new TextRun({ text: left.value, size: 18, color: style.inkHex, font: style.docxBodyFont }),
                  ],
                }),
              ],
            }),
            new TableCell({
              width: { size: 50, type: WidthType.PERCENTAGE },
              shading: { fill: style.tintHex, type: ShadingType.CLEAR },
              margins: { top: 80, bottom: 80, left: 120, right: 120 },
              children: right
                ? [
                    new Paragraph({
                      children: [
                        new TextRun({ text: `${right.label}: `, bold: true, size: 18, color: style.mutedHex, font: style.docxBodyFont }),
                        new TextRun({ text: right.value, size: 18, color: style.inkHex, font: style.docxBodyFont }),
                      ],
                    }),
                  ]
                : [],
            }),
          ],
        })
      );
    }
    academicTable = new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: {
        top: { style: BorderStyle.SINGLE, size: 4, color: style.borderHex },
        bottom: { style: BorderStyle.SINGLE, size: 4, color: style.borderHex },
        left: { style: BorderStyle.SINGLE, size: 4, color: style.borderHex },
        right: { style: BorderStyle.SINGLE, size: 4, color: style.borderHex },
        insideHorizontal: { style: BorderStyle.SINGLE, size: 2, color: style.borderHex },
        insideVertical: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
      },
      rows: tableRows,
    });
  }

  const isCenteredCover = style.coverVariant === 'centered';
  const coverAlignment = isCenteredCover ? AlignmentType.CENTER : AlignmentType.LEFT;

  const coverHeaderElements: (Paragraph | Table)[] = [];
  if (style.coverVariant === 'banner') {
    // Executive Dark Slate Banner Table on Cover
    coverHeaderElements.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        borders: {
          top: { style: BorderStyle.SINGLE, size: 12, color: style.accentHex },
          bottom: { style: BorderStyle.NONE, size: 0, color: style.tableHeaderHex },
          left: { style: BorderStyle.NONE, size: 0, color: style.tableHeaderHex },
          right: { style: BorderStyle.NONE, size: 0, color: style.tableHeaderHex },
        },
        rows: [
          new TableRow({
            children: [
              new TableCell({
                width: { size: 100, type: WidthType.PERCENTAGE },
                shading: { fill: style.tableHeaderHex, type: ShadingType.CLEAR },
                margins: { top: 220, bottom: 220, left: 260, right: 260 },
                children: [
                  new Paragraph({
                    spacing: { after: 100 },
                    children: [
                      new TextRun({
                        text: kickerParts.join('  ·  '),
                        font: style.docxBodyFont,
                        size: 17,
                        bold: true,
                        color: 'CBD5E1',
                      }),
                    ],
                  }),
                  new Paragraph({
                    spacing: { after: 120 },
                    children: [
                      new TextRun({
                        text: input.title,
                        font: style.docxHeadingFont,
                        size: 52,
                        bold: true,
                        color: 'FFFFFF',
                      }),
                    ],
                  }),
                  new Paragraph({
                    children: [
                      new TextRun({
                        text: input.subtitle,
                        font: style.docxBodyFont,
                        size: 22,
                        color: 'E2E8F0',
                      }),
                    ],
                  }),
                ],
              }),
            ],
          }),
        ],
      }),
      new Paragraph({ spacing: { before: 120, after: 80 }, children: [] })
    );
  } else {
    coverHeaderElements.push(
      new Paragraph({
        alignment: coverAlignment,
        spacing: { before: 80, after: 140 },
        border:
          style.coverVariant === 'swiss' || style.coverVariant === 'tech'
            ? {
                top: { style: BorderStyle.SINGLE, size: 18, color: style.accentHex, space: 10 },
              }
            : undefined,
        children: [
          new TextRun({
            text:
              style.coverVariant === 'swiss'
                ? kickerParts.join('  /  ')
                : kickerParts.join('  ·  '),
            font: style.docxBodyFont,
            size: 18,
            bold: true,
            color: style.accentHex,
          }),
        ],
      }),
      new Paragraph({
        alignment: coverAlignment,
        spacing: { after: 140 },
        children: [
          new TextRun({
            text: input.title,
            font: style.docxHeadingFont,
            size: 54,
            bold: true,
            color: style.inkHex,
          }),
        ],
      }),
      new Paragraph({
        alignment: coverAlignment,
        spacing: { after: 200 },
        children: [
          new TextRun({
            text: input.subtitle,
            font: style.docxBodyFont,
            size: 24,
            color: style.bodyHex,
          }),
        ],
      })
    );
  }

  const coverChildren: (Paragraph | Table)[] = [
    ...coverHeaderElements,
    ...(academicTable
      ? [
          academicTable,
          new Paragraph({
            spacing: { before: 100, after: 100 },
            children: [],
          }),
        ]
      : []),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 60, after: 240 },
      children: [
        new ImageRun({
          data: input.cover.pngBuffer,
          transformation: {
            width: imgWidth,
            height: imgHeight,
          },
          type: 'png',
        }),
      ],
    }),
    new Paragraph({
      alignment: coverAlignment,
      spacing: { after: 220 },
      border: {
        top: { style: BorderStyle.SINGLE, size: 4, color: style.borderHex, space: 12 },
        bottom: { style: BorderStyle.SINGLE, size: 4, color: style.borderHex, space: 12 },
      },
      children: [
        new TextRun({
          text: input.executiveSummary,
          font: style.docxBodyFont,
          size: 21,
          color: style.mutedHex,
        }),
      ],
    }),
    new Paragraph({
      alignment: coverAlignment,
      spacing: { before: 120 },
      children: [
        new TextRun({
          text: `${input.wordCount.toLocaleString()} words  ·  ${input.sections.length} sections  ·  ${input.readingTimeMinutes} min read`,
          font: style.docxBodyFont,
          size: 18,
          color: style.mutedHex,
        }),
      ],
    }),
    new Paragraph({
      children: [new PageBreak()],
    }),
  ];

  const bodyChildren: (Paragraph | Table)[] = [];
  let figureCounter = 0;

  for (let i = 0; i < input.sections.length; i++) {
    const section = input.sections[i];
    const chapterNum = String(i + 1).padStart(2, '0');
    const sectionEyebrow =
      style.coverVariant === 'swiss'
        ? `${chapterNum} /`
        : style.coverVariant === 'tech'
        ? `[${chapterNum}] SPECIFICATION`
        : style.coverVariant === 'centered'
        ? `CHAPTER ${chapterNum}`
        : `SECTION ${chapterNum}`;

    bodyChildren.push(
      new Paragraph({
        keepNext: true,
        spacing: { before: 280, after: 40 },
        children: [
          new TextRun({
            text: sectionEyebrow,
            font: style.docxBodyFont,
            size: 16,
            bold: true,
            color: style.accentHex,
          }),
        ],
      }),
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        keepNext: true,
        spacing: { before: 20, after: section.subheading ? 60 : 140 },
        border:
          style.coverVariant === 'swiss' || style.coverVariant === 'tech'
            ? { bottom: { style: BorderStyle.SINGLE, size: 4, color: style.borderHex, space: 6 } }
            : undefined,
        children: [
          new TextRun({
            text: section.heading,
            font: style.docxHeadingFont,
            size: 30,
            bold: true,
            color: style.inkHex,
          }),
        ],
      })
    );

    if (section.subheading) {
      bodyChildren.push(
        new Paragraph({
          keepNext: true,
          spacing: { before: 20, after: 120 },
          children: [
            new TextRun({
              text: section.subheading,
              font: style.docxBodyFont,
              size: 21,
              bold: true,
              color: style.mutedHex,
            }),
          ],
        })
      );
    }

    section.paragraphs.forEach((para, pIdx) => {
      bodyChildren.push(
        new Paragraph({
          spacing: { after: 160, line: 295 },
          children: [
            new TextRun({
              text: para,
              font: style.docxBodyFont,
              size: 21,
              color: style.bodyHex,
            }),
          ],
        })
      );

      // Embed diagram cleanly right after the opening paragraph
      if (pIdx === 0 && section.diagram) {
        const imgBuf = decodeDataUrlToBuffer(section.diagram.dataUrl);
        if (imgBuf) {
          figureCounter++;
          const figScale = Math.min(
            520 / section.diagram.width,
            250 / section.diagram.height,
            1
          );
          const figW = Math.max(160, Math.round(section.diagram.width * figScale));
          const figH = Math.max(90, Math.round(section.diagram.height * figScale));

          bodyChildren.push(
            new Paragraph({
              alignment: AlignmentType.CENTER,
              keepNext: true,
              spacing: { before: 120, after: 80 },
              children: [
                new ImageRun({
                  data: imgBuf,
                  transformation: { width: figW, height: figH },
                  type: 'png',
                }),
              ],
            }),
            new Paragraph({
              alignment: AlignmentType.CENTER,
              spacing: { after: 180 },
              children: [
                new TextRun({
                  text: `Figure ${figureCounter}: ${section.diagram.caption}`,
                  font: style.docxBodyFont,
                  size: 18,
                  italics: true,
                  color: style.mutedHex,
                }),
              ],
            })
          );
        }
      }
    });

    // Structured Callout Box in DOCX
    if (section.callout) {
      bodyChildren.push(
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          borders: {
            top: { style: BorderStyle.SINGLE, size: 12, color: style.accentHex },
            bottom: { style: BorderStyle.SINGLE, size: 4, color: style.borderHex },
            left: { style: BorderStyle.SINGLE, size: 4, color: style.borderHex },
            right: { style: BorderStyle.SINGLE, size: 4, color: style.borderHex },
          },
          rows: [
            new TableRow({
              children: [
                new TableCell({
                  width: { size: 100, type: WidthType.PERCENTAGE },
                  shading: { fill: style.tintHex, type: ShadingType.CLEAR },
                  margins: { top: 120, bottom: 120, left: 160, right: 160 },
                  children: [
                    new Paragraph({
                      spacing: { after: 60 },
                      children: [
                        new TextRun({
                          text: section.callout.title,
                          font: style.docxBodyFont,
                          size: 20,
                          bold: true,
                          color: style.inkHex,
                        }),
                      ],
                    }),
                    new Paragraph({
                      spacing: { line: 270 },
                      children: [
                        new TextRun({
                          text: section.callout.body,
                          font: style.docxBodyFont,
                          size: 19,
                          color: style.bodyHex,
                        }),
                      ],
                    }),
                  ],
                }),
              ],
            }),
          ],
        }),
        new Paragraph({ spacing: { after: 140 }, children: [] })
      );
    }

    // Structured Comparison / Data Table in DOCX
    if (section.table && section.table.headers.length >= 2 && section.table.rows.length > 0) {
      if (section.table.caption) {
        bodyChildren.push(
          new Paragraph({
            keepNext: true,
            spacing: { before: 120, after: 60 },
            children: [
              new TextRun({
                text: section.table.caption,
                font: style.docxBodyFont,
                size: 18,
                bold: true,
                color: style.mutedHex,
              }),
            ],
          })
        );
      }

      const colCount = section.table.headers.length;
      const colPct = Math.floor(100 / colCount);
      const headerRow = new TableRow({
        tableHeader: true,
        children: section.table.headers.map(
          (headerText) =>
            new TableCell({
              width: { size: colPct, type: WidthType.PERCENTAGE },
              shading: { fill: style.tableHeaderHex, type: ShadingType.CLEAR },
              margins: { top: 90, bottom: 90, left: 110, right: 110 },
              children: [
                new Paragraph({
                  children: [
                    new TextRun({
                      text: headerText,
                      font: style.docxBodyFont,
                      size: 18,
                      bold: true,
                      color: 'FFFFFF',
                    }),
                  ],
                }),
              ],
            })
        ),
      });

      const dataRows = section.table.rows.map(
        (row, rIdx) =>
          new TableRow({
            children: section.table!.headers.map(
              (_, cIdx) =>
                new TableCell({
                  width: { size: colPct, type: WidthType.PERCENTAGE },
                  shading:
                    rIdx % 2 === 1
                      ? { fill: 'F8FAFC', type: ShadingType.CLEAR }
                      : undefined,
                  margins: { top: 80, bottom: 80, left: 110, right: 110 },
                  children: [
                    new Paragraph({
                      children: [
                        new TextRun({
                          text: String(row[cIdx] ?? '-'),
                          font: style.docxBodyFont,
                          size: 18,
                          color: style.bodyHex,
                        }),
                      ],
                    }),
                  ],
                })
            ),
          })
      );

      bodyChildren.push(
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          borders: {
            top: { style: BorderStyle.SINGLE, size: 4, color: style.borderHex },
            bottom: { style: BorderStyle.SINGLE, size: 4, color: style.borderHex },
            left: { style: BorderStyle.SINGLE, size: 4, color: style.borderHex },
            right: { style: BorderStyle.SINGLE, size: 4, color: style.borderHex },
            insideHorizontal: { style: BorderStyle.SINGLE, size: 2, color: style.borderHex },
            insideVertical: { style: BorderStyle.SINGLE, size: 2, color: style.borderHex },
          },
          rows: [headerRow, ...dataRows],
        }),
        new Paragraph({ spacing: { after: 140 }, children: [] })
      );
    }
  }

  const doc = new Document({
    creator: input.submittedBy?.trim() || input.authorName?.trim() || 'Folio Editorial Studio',
    title: input.title,
    description: input.subtitle,
    sections: [
      {
        properties: {
          page: {
            margin: {
              top: 1008,
              right: 1008,
              bottom: 1008,
              left: 1008,
            },
          },
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [
                  new TextRun({
                    text: `${input.title}  ·  Page `,
                    font: style.docxBodyFont,
                    size: 17,
                    color: style.mutedHex,
                  }),
                  new TextRun({
                    children: [PageNumber.CURRENT],
                    font: style.docxBodyFont,
                    size: 17,
                    color: style.mutedHex,
                  }),
                ],
              }),
            ],
          }),
        },
        children: [...coverChildren, ...bodyChildren],
      },
    ],
  });

  return Packer.toBuffer(doc);
}

export async function compileAndStoreTempFile(input: CompileInput): Promise<TempExportRecord> {
  const isServerless = process.env.VERCEL === '1';

  let fileBuffer: Buffer;
  let pageCount: number | undefined;

  if (input.format === 'docx') {
    fileBuffer = await compileDocxBuffer(input);
  } else {
    const pdfOut = await compilePdfBuffer(input);
    fileBuffer = pdfOut.buffer;
    pageCount = pdfOut.pageCount;
  }

  const token = crypto.randomUUID();
  const slug = sanitizeFileSlug(input.title);
  const fileName = `${slug}.${input.format}`;
  const filePath = assertSafeTempPath(path.join(TEMP_DIR, `${token}.${input.format}`));

  const mimeType =
    input.format === 'docx'
      ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      : 'application/pdf';

  if (isServerless) {
    return {
      token,
      filePath,
      fileName,
      mimeType,
      sizeBytes: fileBuffer.length,
      pageCount,
      inlineBase64: fileBuffer.toString('base64'),
      createdAt: Date.now(),
    };
  }

  ensureTempDir();
  await fs.promises.writeFile(filePath, fileBuffer);

  const record: TempExportRecord = {
    token,
    filePath,
    fileName,
    mimeType,
    sizeBytes: fileBuffer.length,
    pageCount,
    createdAt: Date.now(),
  };
  tempRegistry.set(token, record);
  return record;
}

export function getTempExportRecord(token: string): TempExportRecord | null {
  if (!UUID_RE.test(token)) {
    return null;
  }
  const record = tempRegistry.get(token);
  if (!record) {
    return null;
  }
  const safePath = assertSafeTempPath(record.filePath);
  if (!fs.existsSync(safePath)) {
    tempRegistry.delete(token);
    return null;
  }
  return record;
}

export function cleanupTempExport(token: string): void {
  const record = tempRegistry.get(token);
  if (!record) return;
  tempRegistry.delete(token);
  try {
    const safePath = assertSafeTempPath(record.filePath);
    fs.promises.unlink(safePath).catch(() => undefined);
  } catch {
    // Ignore invalid path
  }
}
