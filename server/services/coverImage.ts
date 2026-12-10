import sharp from 'sharp';
import { GeminiServiceError } from './gemini.ts';

export interface ProcessedCoverImage {
  pngBuffer: Buffer;
  dataUrl: string;
  width: number;
  height: number;
}

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const ALLOWED_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i;

function xmlEscapeText(str: string): string {
  return str
    .replace(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function sanitizeSvgMarkup(rawSvg: string, options: { stripText: boolean }): string {
  let cleaned = rawSvg
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<image[\s\S]*?(?:\/>|<\/image>)/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(?:xlink:)?href\s*=\s*(?:"\s*(?:https?:|javascript:|data:)[^"]*"|'\s*(?:https?:|javascript:|data:)[^']*')/gi, '')
    .trim();

  const startIdx = cleaned.search(/<svg\b/i);
  const endIdx = cleaned.toLowerCase().lastIndexOf('</svg>');
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    throw new GeminiServiceError('Invalid SVG artwork markup.', 502, 'INVALID_SVG');
  }
  cleaned = cleaned.slice(startIdx, endIdx + 6).trim();

  // Escape any unescaped ampersands that crash librsvg XML parser
  cleaned = cleaned.replace(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/g, '&amp;');

  if (!/xmlns\s*=/i.test(cleaned)) {
    cleaned = cleaned.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }

  if (options.stripText) {
    cleaned = cleaned.replace(/<text[\s\S]*?<\/text>/gi, '');
  }

  return cleaned;
}

export function buildFallbackDiagramSvg(params: {
  heading: string;
  kind: string;
  primaryHex?: string;
  secondaryHex?: string;
}): string {
  const primary = `#${(params.primaryHex || '1B365D').replace('#', '')}`;
  const accent = `#${(params.secondaryHex || '2563EB').replace('#', '')}`;
  const title = xmlEscapeText(params.heading.slice(0, 56));
  const subtitle = xmlEscapeText(params.kind.toUpperCase());

  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1120 560" width="1120" height="560">',
    '<rect width="1120" height="560" fill="#FFFFFF"/>',
    `<rect x="48" y="36" width="1024" height="44" rx="6" fill="#F4F6F9"/>`,
    `<rect x="48" y="36" width="6" height="44" rx="2" fill="${primary}"/>`,
    `<text x="72" y="64" font-family="Liberation Sans, DejaVu Sans, sans-serif" font-size="16" font-weight="bold" fill="${primary}">${title}</text>`,
    `<text x="1048" y="64" text-anchor="end" font-family="Liberation Sans, DejaVu Sans, sans-serif" font-size="12" font-weight="bold" fill="${accent}">${subtitle}</text>`,
    `<rect x="80" y="140" width="260" height="150" rx="10" fill="#F4F6F9" stroke="${primary}" stroke-width="2"/>`,
    `<rect x="430" y="140" width="260" height="150" rx="10" fill="#F4F6F9" stroke="${accent}" stroke-width="2"/>`,
    `<rect x="780" y="140" width="260" height="150" rx="10" fill="#F4F6F9" stroke="${primary}" stroke-width="2"/>`,
    `<line x1="340" y1="215" x2="424" y2="215" stroke="${accent}" stroke-width="2.5"/>`,
    `<polygon points="424,209 434,215 424,221" fill="${accent}"/>`,
    `<line x1="690" y1="215" x2="774" y2="215" stroke="${accent}" stroke-width="2.5"/>`,
    `<polygon points="774,209 784,215 774,221" fill="${accent}"/>`,
    `<text x="210" y="205" text-anchor="middle" font-family="Liberation Sans, DejaVu Sans, sans-serif" font-size="15" font-weight="bold" fill="${primary}">01 · Input &amp; Context</text>`,
    `<text x="210" y="232" text-anchor="middle" font-family="Liberation Sans, DejaVu Sans, sans-serif" font-size="12" fill="#595959">Domain Constraints</text>`,
    `<text x="560" y="205" text-anchor="middle" font-family="Liberation Sans, DejaVu Sans, sans-serif" font-size="15" font-weight="bold" fill="${accent}">02 · Core Architecture</text>`,
    `<text x="560" y="232" text-anchor="middle" font-family="Liberation Sans, DejaVu Sans, sans-serif" font-size="12" fill="#595959">Execution Mechanism</text>`,
    `<text x="910" y="205" text-anchor="middle" font-family="Liberation Sans, DejaVu Sans, sans-serif" font-size="15" font-weight="bold" fill="${primary}">03 · Verified Outcome</text>`,
    `<text x="910" y="232" text-anchor="middle" font-family="Liberation Sans, DejaVu Sans, sans-serif" font-size="12" fill="#595959">Measurable Impact</text>`,
    `<rect x="80" y="340" width="960" height="120" rx="8" fill="#F9FAFB" stroke="#D9D9D9" stroke-width="1.5"/>`,
    `<text x="560" y="395" text-anchor="middle" font-family="Liberation Sans, DejaVu Sans, sans-serif" font-size="14" font-weight="bold" fill="${primary}">Structured Analytical Synthesis</text>`,
    `<text x="560" y="422" text-anchor="middle" font-family="Liberation Sans, DejaVu Sans, sans-serif" font-size="12" fill="#595959">${title}</text>`,
    '</svg>',
  ].join('');
}

export async function rasterizeCoverSvg(rawSvg: string): Promise<ProcessedCoverImage> {
  const safeSvg = sanitizeSvgMarkup(rawSvg, { stripText: true });

  try {
    const pngBuffer = await sharp(Buffer.from(safeSvg, 'utf-8'), { density: 150 })
      .resize(1200, 720, { fit: 'cover' })
      .png({ compressionLevel: 9 })
      .toBuffer();

    const meta = await sharp(pngBuffer).metadata();
    return {
      pngBuffer,
      dataUrl: `data:image/png;base64,${pngBuffer.toString('base64')}`,
      width: meta.width ?? 1200,
      height: meta.height ?? 720,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new GeminiServiceError(`Failed to render cover illustration: ${msg}`, 500, 'SVG_RASTER_ERROR');
  }
}

export async function rasterizeDiagramSvg(rawSvg: string): Promise<ProcessedCoverImage> {
  const safeSvg = sanitizeSvgMarkup(rawSvg, { stripText: false });

  try {
    const pngBuffer = await sharp(Buffer.from(safeSvg, 'utf-8'), { density: 150 })
      .resize(1120, 560, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 1 } })
      .png({ compressionLevel: 9 })
      .toBuffer();

    const meta = await sharp(pngBuffer).metadata();
    return {
      pngBuffer,
      dataUrl: `data:image/png;base64,${pngBuffer.toString('base64')}`,
      width: meta.width ?? 1120,
      height: meta.height ?? 560,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new GeminiServiceError(`Failed to render diagram SVG: ${msg}`, 500, 'DIAGRAM_RASTER_ERROR');
  }
}

export async function processUploadedCoverImage(dataUrl: string): Promise<ProcessedCoverImage> {
  const match = ALLOWED_DATA_URL_RE.exec(dataUrl.trim());
  if (!match) {
    throw new GeminiServiceError(
      'Unsupported image format. Please use PNG, JPEG, or WebP.',
      400,
      'INVALID_IMAGE_FORMAT'
    );
  }

  const base64Body = match[2].replace(/\s+/g, '');
  const rawBuffer = Buffer.from(base64Body, 'base64');

  if (rawBuffer.length === 0) {
    throw new GeminiServiceError('Uploaded image file is empty.', 400, 'EMPTY_IMAGE');
  }
  if (rawBuffer.length > MAX_UPLOAD_BYTES) {
    throw new GeminiServiceError('Uploaded image exceeds the 5 MB size limit.', 400, 'IMAGE_TOO_LARGE');
  }

  try {
    const resizedPipeline = sharp(rawBuffer)
      .rotate()
      .resize(1200, 800, { fit: 'inside', withoutEnlargement: true });

    const pngBuffer = await resizedPipeline.clone().png({ compressionLevel: 9 }).toBuffer();
    const meta = await sharp(pngBuffer).metadata();
    if (!meta.width || !meta.height) {
      throw new GeminiServiceError('Could not read uploaded image dimensions.', 400, 'CORRUPT_IMAGE');
    }

    let previewDataUrl: string;
    if (pngBuffer.length > 450 * 1024) {
      const jpegBuffer = await resizedPipeline.clone().jpeg({ quality: 86, mozjpeg: true }).toBuffer();
      previewDataUrl = `data:image/jpeg;base64,${jpegBuffer.toString('base64')}`;
    } else {
      previewDataUrl = `data:image/png;base64,${pngBuffer.toString('base64')}`;
    }

    return {
      pngBuffer,
      dataUrl: previewDataUrl,
      width: meta.width,
      height: meta.height,
    };
  } catch (err) {
    if (err instanceof GeminiServiceError) throw err;
    throw new GeminiServiceError(
      'The uploaded file could not be decoded as a valid image.',
      400,
      'CORRUPT_IMAGE'
    );
  }
}
