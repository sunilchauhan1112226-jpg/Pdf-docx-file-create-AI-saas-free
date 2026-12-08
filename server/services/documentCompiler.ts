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
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import PDFDocument from 'pdfkit';
import type {
  AcademicMetadata,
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
  },
  monograph: {
    pdfHeadingFont: 'Times-Bold',
    pdfBodyFont: 'Times-Roman',
    docxHeadingFont: 'Georgia',
    docxBodyFont: 'Georgia',
    inkHex: '1E293B',
    accentHex: '0F766E',
    mutedHex: '475569',
    bodyHex: '1E293B',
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
  targetPages?: number;
  executiveSummary: string;
  sections: DocumentSection[];
  cover: ProcessedCoverImage;
  format: ExportFormat;
  wordCount: number;
  readingTimeMinutes: number;
  generatedDateLabel: string;
}

export async function compilePdfBuffer(
  input: CompileInput
): Promise<{ buffer: Buffer; pageCount: number }> {
  const style = THEME_STYLES[input.theme];
  const blueprintLabel = BLUEPRINT_LABELS[input.blueprint] ?? 'PROJECT DOCUMENT';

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

    // --- PAGE 1: COVER PAGE ---
    doc.rect(doc.page.margins.left, 64, 54, 2.5).fill(`#${style.accentHex}`);

    const kickerParts = [blueprintLabel, input.generatedDateLabel.toUpperCase()];
    const primaryAuthor = input.submittedBy?.trim() || input.authorName?.trim();
    if (primaryAuthor) {
      kickerParts.push(primaryAuthor.toUpperCase());
    }
    doc
      .font('Helvetica')
      .fontSize(8.5)
      .fillColor(`#${style.mutedHex}`)
      .text(pdfSafeText(kickerParts.join('  ·  ')), doc.page.margins.left, 78, {
        width: contentWidth,
      });

    doc.moveDown(0.7);

    const titleSize = input.title.length > 62 ? 22 : 26;
    doc
      .font(style.pdfHeadingFont)
      .fontSize(titleSize)
      .fillColor(`#${style.inkHex}`)
      .text(pdfSafeText(input.title), {
        width: contentWidth,
        lineGap: 3.5,
      });

    doc.moveDown(0.35);

    doc
      .font(style.pdfBodyFont)
      .fontSize(11.5)
      .fillColor(`#${style.bodyHex}`)
      .text(pdfSafeText(input.subtitle), {
        width: contentWidth,
        lineGap: 3.5,
      });

    // Optional Academic Credentials Box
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
        .roundedRect(doc.page.margins.left, startBoxY, contentWidth, boxHeight, 4)
        .fillAndStroke('#F8FAFC', '#E2E8F0');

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
      doc.moveDown(0.7);
    }

    // Measure available vertical space so Page 1 fits cleanly on 1 page without overflow
    const summaryEstHeight = input.executiveSummary
      ? Math.min(110, doc.heightOfString(pdfSafeText(input.executiveSummary), { width: contentWidth, lineGap: 3.5 }))
      : 0;
    const reservedBottom = summaryEstHeight + 105;
    const maxCoverHeight = Math.max(85, Math.min(220, pageHeight - doc.y - reservedBottom));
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
      .strokeColor('#CBD5E1')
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
        });
    }

    const coverFooterY = pageHeight - 76;
    doc
      .moveTo(doc.page.margins.left, coverFooterY)
      .lineTo(pageWidth - doc.page.margins.right, coverFooterY)
      .lineWidth(0.75)
      .strokeColor('#E2E8F0')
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
        .font('Helvetica')
        .fontSize(8)
        .fillColor(`#${style.mutedHex}`)
        .text(pdfSafeText(blueprintLabel), doc.page.margins.left, 36, {
          width: contentWidth,
          align: 'right',
        });

      doc
        .moveTo(doc.page.margins.left, 50)
        .lineTo(pageWidth - doc.page.margins.right, 50)
        .lineWidth(0.5)
        .strokeColor('#E2E8F0')
        .stroke();

      doc.y = 68;
    };

    const startBodyPage = () => {
      doc.addPage();
      drawBodyHeader();
    };

    startBodyPage();

    let figureCounter = 0;
    const isShortDoc = Boolean(input.targetPages && input.targetPages <= 4);
    const bodyFontSize = isShortDoc ? 9.8 : 10;
    const bodyLineGap = isShortDoc ? 3.4 : 3.6;
    const bodyParaGap = isShortDoc ? 5 : 6;
    const maxFigHeight = isShortDoc ? 130 : 145;

    for (let i = 0; i < input.sections.length; i++) {
      const section = input.sections[i];

      // Prevent orphaned headings at bottom of a page
      const orphanThreshold = 65;
      if (doc.y > pageHeight - doc.page.margins.bottom - orphanThreshold) {
        startBodyPage();
      }

      const chapterNum = String(i + 1).padStart(2, '0');
      doc
        .font('Helvetica')
        .fontSize(8.5)
        .fillColor(`#${style.accentHex}`)
        .text(`SECTION ${chapterNum}`, doc.page.margins.left, doc.y, {
          width: contentWidth,
        });

      doc.moveDown(0.2);

      doc
        .font(style.pdfHeadingFont)
        .fontSize(14.5)
        .fillColor(`#${style.inkHex}`)
        .text(pdfSafeText(section.heading), {
          width: contentWidth,
          lineGap: 3,
        });

      doc.moveDown(0.4);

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
          const neededHeight = figH + 36;

          if (doc.y + neededHeight > pageHeight - doc.page.margins.bottom - 14) {
            startBodyPage();
          }

          doc.moveDown(0.25);
          const figX = doc.page.margins.left + Math.round((contentWidth - figW) / 2);
          const figY = doc.y;

          doc.image(imgBuf, figX, figY, { width: figW, height: figH });
          doc
            .rect(figX, figY, figW, figH)
            .lineWidth(0.75)
            .strokeColor('#CBD5E1')
            .stroke();

          doc.y = figY + figH + 6;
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
          doc.moveDown(0.55);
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

      if (i < input.sections.length - 1) {
        doc.moveDown(0.55);
        if (doc.y < pageHeight - doc.page.margins.bottom - 95) {
          doc
            .moveTo(doc.page.margins.left, doc.y)
            .lineTo(pageWidth - doc.page.margins.right, doc.y)
            .lineWidth(0.4)
            .strokeColor('#E2E8F0')
            .stroke();
          doc.moveDown(0.75);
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

export async function compileDocxBuffer(input: CompileInput): Promise<Buffer> {
  const style = THEME_STYLES[input.theme];
  const blueprintLabel = BLUEPRINT_LABELS[input.blueprint] ?? 'PROJECT DOCUMENT';

  const maxDocxImgWidth = 540;
  const maxDocxImgHeight = 320;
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
        top: { style: BorderStyle.SINGLE, size: 2, color: 'E2E8F0' },
        bottom: { style: BorderStyle.SINGLE, size: 2, color: 'E2E8F0' },
        left: { style: BorderStyle.SINGLE, size: 2, color: 'E2E8F0' },
        right: { style: BorderStyle.SINGLE, size: 2, color: 'E2E8F0' },
        insideHorizontal: { style: BorderStyle.SINGLE, size: 2, color: 'E2E8F0' },
        insideVertical: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
      },
      rows: tableRows,
    });
  }

  const coverChildren: (Paragraph | Table)[] = [
    new Paragraph({
      spacing: { before: 100, after: 160 },
      children: [
        new TextRun({
          text: kickerParts.join('  ·  '),
          font: style.docxBodyFont,
          size: 18,
          color: style.mutedHex,
        }),
      ],
    }),
    new Paragraph({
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
      spacing: { after: 220 },
      children: [
        new TextRun({
          text: input.subtitle,
          font: style.docxBodyFont,
          size: 24,
          color: style.bodyHex,
        }),
      ],
    }),
    ...(academicTable
      ? [
          academicTable,
          new Paragraph({
            spacing: { before: 120, after: 120 },
            children: [],
          }),
        ]
      : []),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 80, after: 280 },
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
      spacing: { after: 240 },
      border: {
        top: { style: BorderStyle.SINGLE, size: 4, color: 'E2E8F0', space: 12 },
        bottom: { style: BorderStyle.SINGLE, size: 4, color: 'E2E8F0', space: 12 },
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
      spacing: { before: 140 },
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

    bodyChildren.push(
      new Paragraph({
        keepNext: true,
        spacing: { before: 300, after: 40 },
        children: [
          new TextRun({
            text: `SECTION ${chapterNum}`,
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
        spacing: { before: 20, after: 140 },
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

    section.paragraphs.forEach((para, pIdx) => {
      bodyChildren.push(
        new Paragraph({
          spacing: { after: 165, line: 300 },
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
            260 / section.diagram.height,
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
              spacing: { after: 200 },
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
  }

  const doc = new Document({
    creator: input.authorName?.trim() || 'Folio Editorial Studio',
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
