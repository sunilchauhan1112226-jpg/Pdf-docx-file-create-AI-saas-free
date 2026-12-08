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

export function sanitizeSvgMarkup(rawSvg: string, options: { stripText: boolean }): string {
  let cleaned = rawSvg
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<image[\s\S]*?(?:\/>|<\/image>)/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(?:xlink:)?href\s*=\s*(?:"\s*(?:https?:|javascript:|data:)[^"]*"|'\s*(?:https?:|javascript:|data:)[^']*')/gi, '')
    .trim();

  if (options.stripText) {
    cleaned = cleaned.replace(/<text[\s\S]*?<\/text>/gi, '');
  }

  if (!cleaned.toLowerCase().startsWith('<svg') || !cleaned.toLowerCase().endsWith('</svg>')) {
    throw new GeminiServiceError('Invalid SVG artwork markup.', 502, 'INVALID_SVG');
  }

  return cleaned;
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
