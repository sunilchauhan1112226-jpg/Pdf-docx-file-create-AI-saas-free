import type { DiagramKind, DocumentTheme } from '../types/document.ts';

export type CoverMotif =
  | 'orbital'
  | 'grid-nodes'
  | 'wave-layers'
  | 'isometric-blocks'
  | 'radial-strata';

export interface CoverVisualSpec {
  motif: CoverMotif;
  accentHex?: string;
}

export interface DiagramItemSpec {
  label: string;
  detail?: string;
  value?: number;
}

export interface StructuredDiagramSpec {
  kind: DiagramKind;
  caption: string;
  items: DiagramItemSpec[];
}

const THEME_PALETTES: Record<
  DocumentTheme,
  { ink: string; accent: string; softAccent: string; paper: string; border: string; muted: string }
> = {
  editorial: {
    ink: '#0F172A',
    accent: '#2563EB',
    softAccent: '#DBEAFE',
    paper: '#F8FAFC',
    border: '#CBD5E1',
    muted: '#64748B',
  },
  swiss: {
    ink: '#18181B',
    accent: '#DC2626',
    softAccent: '#FEE2E2',
    paper: '#FAFAFA',
    border: '#D4D4D8',
    muted: '#71717A',
  },
  monograph: {
    ink: '#134E4A',
    accent: '#0F766E',
    softAccent: '#CCFBF1',
    paper: '#F0FDFA',
    border: '#99F6E4',
    muted: '#475569',
  },
  executive: {
    ink: '#1E293B',
    accent: '#B45309',
    softAccent: '#FEF3C7',
    paper: '#FFFBEB',
    border: '#FDE68A',
    muted: '#475569',
  },
  'modern-tech': {
    ink: '#0F172A',
    accent: '#0284C7',
    softAccent: '#E0F2FE',
    paper: '#F0F9FF',
    border: '#BAE6FD',
    muted: '#475569',
  },
};

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function truncateText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 3).trim()}...`;
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function sanitizeHex(candidate: string | undefined, fallback: string): string {
  if (candidate && /^#[0-9a-f]{6}$/i.test(candidate.trim())) {
    return candidate.trim();
  }
  return fallback;
}

export function renderCoverArtworkSvg(
  title: string,
  spec: CoverVisualSpec,
  theme: DocumentTheme
): string {
  const p = THEME_PALETTES[theme];
  const accent = sanitizeHex(spec.accentHex, p.accent);
  const seed = hashSeed(title);
  const offset = (seed % 60) - 30;

  const gridLines: string[] = [];
  for (let x = 80; x < 1200; x += 80) {
    gridLines.push(`<line x1="${x}" y1="0" x2="${x}" y2="720" stroke="${p.border}" stroke-width="0.7" opacity="0.45"/>`);
  }
  for (let y = 80; y < 720; y += 80) {
    gridLines.push(`<line x1="0" y1="${y}" x2="1200" y2="${y}" stroke="${p.border}" stroke-width="0.7" opacity="0.45"/>`);
  }

  let composition = '';
  switch (spec.motif) {
    case 'orbital': {
      const cx = 680 + offset;
      const cy = 360;
      composition = `
        <circle cx="${cx}" cy="${cy}" r="250" fill="none" stroke="${p.border}" stroke-width="1.5"/>
        <circle cx="${cx}" cy="${cy}" r="185" fill="none" stroke="${accent}" stroke-width="2" stroke-dasharray="10 8" opacity="0.8"/>
        <circle cx="${cx}" cy="${cy}" r="115" fill="${p.softAccent}" opacity="0.65"/>
        <circle cx="${cx}" cy="${cy}" r="54" fill="${p.ink}"/>
        <circle cx="${cx - 185}" cy="${cy}" r="12" fill="${accent}"/>
        <circle cx="${cx + 128}" cy="${cy - 132}" r="14" fill="${p.ink}"/>
        <circle cx="${cx + 95}" cy="${cy + 230}" r="10" fill="${accent}"/>
        <line x1="120" y1="${cy}" x2="${cx}" y2="${cy}" stroke="${p.ink}" stroke-width="1.5" opacity="0.35"/>
      `;
      break;
    }
    case 'wave-layers': {
      composition = `
        <path d="M0 440 Q 300 ${320 + offset}, 600 410 T 1200 350 L 1200 720 L 0 720 Z" fill="${p.softAccent}" opacity="0.7"/>
        <path d="M0 510 Q 320 ${410 - offset}, 640 490 T 1200 430 L 1200 720 L 0 720 Z" fill="${accent}" opacity="0.22"/>
        <path d="M0 440 Q 300 ${320 + offset}, 600 410 T 1200 350" fill="none" stroke="${accent}" stroke-width="3"/>
        <path d="M0 580 Q 350 510, 700 565 T 1200 520" fill="none" stroke="${p.ink}" stroke-width="2" opacity="0.7"/>
        <circle cx="600" cy="410" r="9" fill="${p.ink}"/>
        <circle cx="910" cy="368" r="7" fill="${accent}"/>
      `;
      break;
    }
    case 'isometric-blocks': {
      composition = `
        <rect x="${220 + offset}" y="170" width="280" height="380" rx="14" fill="#FFFFFF" stroke="${p.border}" stroke-width="2"/>
        <rect x="${420 + offset}" y="130" width="320" height="420" rx="14" fill="${p.softAccent}" opacity="0.8" stroke="${accent}" stroke-width="2"/>
        <rect x="${660 + offset}" y="210" width="300" height="340" rx="14" fill="${p.ink}" opacity="0.92"/>
        <rect x="${700 + offset}" y="260" width="120" height="10" rx="5" fill="${accent}"/>
        <rect x="${700 + offset}" y="290" width="190" height="8" rx="4" fill="#FFFFFF" opacity="0.5"/>
        <rect x="${700 + offset}" y="314" width="150" height="8" rx="4" fill="#FFFFFF" opacity="0.35"/>
      `;
      break;
    }
    case 'radial-strata': {
      const cx = 600;
      const cy = 540;
      composition = `
        <circle cx="${cx}" cy="${cy}" r="420" fill="${p.softAccent}" opacity="0.55"/>
        <circle cx="${cx}" cy="${cy}" r="320" fill="none" stroke="${accent}" stroke-width="2.5" opacity="0.7"/>
        <circle cx="${cx}" cy="${cy}" r="220" fill="#FFFFFF" stroke="${p.border}" stroke-width="1.5"/>
        <circle cx="${cx}" cy="${cy}" r="120" fill="${p.ink}"/>
        <rect x="140" y="130" width="920" height="2" fill="${p.ink}" opacity="0.18"/>
        <circle cx="${cx + offset * 2}" cy="130" r="8" fill="${accent}"/>
      `;
      break;
    }
    case 'grid-nodes':
    default: {
      composition = `
        <line x1="220" y1="220" x2="580" y2="380" stroke="${accent}" stroke-width="2.5"/>
        <line x1="580" y1="380" x2="940" y2="200" stroke="${p.ink}" stroke-width="2" opacity="0.55"/>
        <line x1="580" y1="380" x2="880" y2="510" stroke="${accent}" stroke-width="2" stroke-dasharray="8 6"/>
        <line x1="220" y1="220" x2="340" y2="520" stroke="${p.border}" stroke-width="2"/>
        <line x1="340" y1="520" x2="880" y2="510" stroke="${p.border}" stroke-width="2"/>
        <rect x="150" y="170" width="140" height="100" rx="10" fill="#FFFFFF" stroke="${p.ink}" stroke-width="2"/>
        <rect x="500" y="325" width="160" height="110" rx="10" fill="${p.ink}"/>
        <rect x="860" y="150" width="150" height="100" rx="10" fill="${p.softAccent}" stroke="${accent}" stroke-width="2"/>
        <rect x="270" y="470" width="140" height="90" rx="10" fill="#FFFFFF" stroke="${p.border}" stroke-width="2"/>
        <rect x="810" y="460" width="140" height="90" rx="10" fill="#FFFFFF" stroke="${accent}" stroke-width="2"/>
        <circle cx="580" cy="380" r="14" fill="${accent}"/>
      `;
      break;
    }
  }

  return [
    '<svg viewBox="0 0 1200 720" width="1200" height="720" xmlns="http://www.w3.org/2000/svg">',
    `<defs><linearGradient id="bgGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#FFFFFF"/><stop offset="100%" stop-color="${p.paper}"/></linearGradient></defs>`,
    '<rect width="1200" height="720" fill="url(#bgGrad)"/>',
    gridLines.join(''),
    composition,
    `<rect x="48" y="48" width="64" height="5" rx="2.5" fill="${accent}"/>`,
    '</svg>',
  ].join('');
}

export function renderDiagramSvg(
  spec: StructuredDiagramSpec,
  theme: DocumentTheme
): string {
  const p = THEME_PALETTES[theme];
  const items = spec.items.slice(0, 5);
  while (items.length < 3) {
    items.push({ label: `Stage ${items.length + 1}`, detail: 'Core step' });
  }

  const width = 1120;
  const height = 500;
  const parts: string[] = [
    `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">`,
    `<rect width="${width}" height="${height}" fill="#FFFFFF"/>`,
    `<rect x="16" y="16" width="${width - 32}" height="${height - 32}" rx="12" fill="${p.paper}" stroke="${p.border}" stroke-width="1.5"/>`,
  ];

  if (spec.kind === 'data-chart') {
    const maxVal = Math.max(...items.map((it) => (typeof it.value === 'number' && it.value > 0 ? it.value : 50)), 1);
    const startY = 85;
    const rowH = Math.floor(340 / items.length);

    items.forEach((item, idx) => {
      const val = typeof item.value === 'number' && item.value > 0 ? item.value : 40 + idx * 12;
      const barW = Math.max(48, Math.round((val / maxVal) * 560));
      const y = startY + idx * rowH;
      const label = escapeXml(truncateText(item.label, 28));
      const detail = escapeXml(truncateText(item.detail || String(val), 18));

      parts.push(
        `<text x="56" y="${y + 24}" font-family="Liberation Sans, DejaVu Sans, sans-serif" font-size="16" font-weight="600" fill="${p.ink}">${label}</text>`,
        `<rect x="330" y="${y + 4}" width="560" height="30" rx="6" fill="#E2E8F0" opacity="0.45"/>`,
        `<rect x="330" y="${y + 4}" width="${barW}" height="30" rx="6" fill="${idx === 0 ? p.accent : p.ink}"/>`,
        `<text x="910" y="${y + 24}" font-family="Liberation Sans, DejaVu Sans, sans-serif" font-size="15" font-weight="600" fill="${p.muted}">${detail}</text>`
      );
    });
  } else if (spec.kind === 'timeline') {
    const count = items.length;
    const span = 920;
    const stepX = count > 1 ? Math.floor(span / (count - 1)) : 0;
    const baseY = 250;

    parts.push(`<line x1="100" y1="${baseY}" x2="1020" y2="${baseY}" stroke="${p.border}" stroke-width="3"/>`);

    items.forEach((item, idx) => {
      const cx = count === 1 ? 560 : 100 + idx * stepX;
      const isTop = idx % 2 === 0;
      const cardY = isTop ? 74 : 292;
      const cardW = 190;
      const cardX = Math.max(36, Math.min(width - cardW - 36, cx - cardW / 2));

      parts.push(
        `<line x1="${cx}" y1="${baseY}" x2="${cx}" y2="${isTop ? cardY + 116 : cardY}" stroke="${p.accent}" stroke-width="2"/>`,
        `<circle cx="${cx}" cy="${baseY}" r="9" fill="${p.accent}" stroke="#FFFFFF" stroke-width="3"/>`,
        `<rect x="${cardX}" y="${cardY}" width="${cardW}" height="116" rx="10" fill="#FFFFFF" stroke="${p.border}" stroke-width="1.5"/>`,
        `<text x="${cardX + 14}" y="${cardY + 34}" font-family="Liberation Sans, DejaVu Sans, sans-serif" font-size="12" font-weight="700" fill="${p.accent}">PHASE 0${idx + 1}</text>`,
        `<text x="${cardX + 14}" y="${cardY + 60}" font-family="Liberation Sans, DejaVu Sans, sans-serif" font-size="15" font-weight="700" fill="${p.ink}">${escapeXml(truncateText(item.label, 20))}</text>`,
        `<text x="${cardX + 14}" y="${cardY + 86}" font-family="Liberation Sans, DejaVu Sans, sans-serif" font-size="12" fill="${p.muted}">${escapeXml(truncateText(item.detail || '', 24))}</text>`
      );
    });
  } else {
    // Clean horizontal architecture / flowchart / comparison cards
    const count = items.length;
    const gap = 24;
    const totalPad = 96;
    const boxW = Math.floor((width - totalPad - gap * (count - 1)) / count);
    const boxH = 220;
    const startX = 48;
    const boxY = 140;

    items.forEach((item, idx) => {
      const x = startX + idx * (boxW + gap);
      const isHighlight = idx === 0 || idx === count - 1;
      const fill = idx === 0 ? p.ink : '#FFFFFF';
      const titleFill = idx === 0 ? '#FFFFFF' : p.ink;
      const subFill = idx === 0 ? '#CBD5E1' : p.muted;
      const badgeFill = idx === 0 ? p.accent : p.softAccent;
      const badgeText = idx === 0 ? '#FFFFFF' : p.accent;

      parts.push(
        `<rect x="${x}" y="${boxY}" width="${boxW}" height="${boxH}" rx="12" fill="${fill}" stroke="${isHighlight ? p.accent : p.border}" stroke-width="1.8"/>`,
        `<rect x="${x + 18}" y="${boxY + 20}" width="38" height="24" rx="6" fill="${badgeFill}"/>`,
        `<text x="${x + 37}" y="${boxY + 36}" text-anchor="middle" font-family="Liberation Sans, DejaVu Sans, sans-serif" font-size="12" font-weight="700" fill="${badgeText}">0${idx + 1}</text>`,
        `<text x="${x + 18}" y="${boxY + 82}" font-family="Liberation Sans, DejaVu Sans, sans-serif" font-size="16" font-weight="700" fill="${titleFill}">${escapeXml(truncateText(item.label, 18))}</text>`,
        `<text x="${x + 18}" y="${boxY + 114}" font-family="Liberation Sans, DejaVu Sans, sans-serif" font-size="13" fill="${subFill}">${escapeXml(truncateText(item.detail || 'Operational stage', 24))}</text>`
      );

      if (idx < count - 1 && spec.kind !== 'comparison') {
        const ax1 = x + boxW + 2;
        const ax2 = x + boxW + gap - 4;
        const ay = boxY + boxH / 2;
        parts.push(
          `<line x1="${ax1}" y1="${ay}" x2="${ax2}" y2="${ay}" stroke="${p.accent}" stroke-width="2.5"/>`,
          `<polygon points="${ax2 - 6},${ay - 5} ${ax2 + 2},${ay} ${ax2 - 6},${ay + 5}" fill="${p.accent}"/>`
        );
      }
    });
  }

  parts.push('</svg>');
  return parts.join('');
}
