interface RgbColor {
  r: number;
  g: number;
  b: number;
}

interface InlineState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  fontSizeHalfPt: number;
  colorIndex: number; // 0 = default (ink), 1+ = index into colortbl
}

const DEFAULT_BODY_FONT_SIZE_HALF_PT = 28; // 14pt
const TITLE_FONT_SIZE_HALF_PT = 44; // 22pt

function parseColor(raw: string): RgbColor | null {
  const trimmed = raw.trim();
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) {
    return {
      r: Number.parseInt(trimmed.slice(1, 3), 16),
      g: Number.parseInt(trimmed.slice(3, 5), 16),
      b: Number.parseInt(trimmed.slice(5, 7), 16),
    };
  }
  if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
    return {
      r: Number.parseInt(trimmed[1] + trimmed[1], 16),
      g: Number.parseInt(trimmed[2] + trimmed[2], 16),
      b: Number.parseInt(trimmed[3] + trimmed[3], 16),
    };
  }
  const rgbMatch = trimmed.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbMatch) {
    return {
      r: Math.max(0, Math.min(255, Number.parseInt(rgbMatch[1], 10))),
      g: Math.max(0, Math.min(255, Number.parseInt(rgbMatch[2], 10))),
      b: Math.max(0, Math.min(255, Number.parseInt(rgbMatch[3], 10))),
    };
  }
  return null;
}

function parseFontSizeHalfPt(raw: string): number | null {
  const pxMatch = raw.trim().match(/^([\d.]+)\s*px$/i);
  if (pxMatch) {
    const px = Number.parseFloat(pxMatch[1]);
    if (Number.isFinite(px) && px > 0) {
      // 1px = 0.75pt = 1.5 half-points
      return Math.max(12, Math.round(px * 1.5));
    }
  }
  const ptMatch = raw.trim().match(/^([\d.]+)\s*pt$/i);
  if (ptMatch) {
    const pt = Number.parseFloat(ptMatch[1]);
    if (Number.isFinite(pt) && pt > 0) {
      return Math.max(12, Math.round(pt * 2));
    }
  }
  return null;
}

function escapeRtfText(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 92) {
      out += '\\\\';
    } else if (code === 123) {
      out += '\\{';
    } else if (code === 125) {
      out += '\\}';
    } else if (code === 10 || code === 13) {
      out += ' ';
    } else if (code >= 32 && code <= 126) {
      out += text[i];
    } else {
      // RTF \uN expects a signed 16-bit integer
      const signed = code > 32767 ? code - 65536 : code;
      out += `\\u${signed}?`;
    }
  }
  return out;
}

function renderInlineNodes(
  node: Node,
  state: InlineState,
  registerColor: (rgb: RgbColor) => number
): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent ?? '';
    if (!text) return '';
    const prefix =
      (state.bold ? '\\b' : '') +
      (state.italic ? '\\i' : '') +
      (state.underline ? '\\ul' : '') +
      `\\fs${state.fontSizeHalfPt}` +
      (state.colorIndex > 0 ? `\\cf${state.colorIndex}` : '\\cf0');
    return `{${prefix} ${escapeRtfText(text)}}`;
  }

  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();

  if (tag === 'br') {
    return '\\line ';
  }

  const nextState: InlineState = { ...state };
  if (tag === 'strong' || tag === 'b') nextState.bold = true;
  if (tag === 'em' || tag === 'i') nextState.italic = true;
  if (tag === 'u') nextState.underline = true;

  if (el.style.fontWeight === 'bold' || Number.parseInt(el.style.fontWeight, 10) >= 600) {
    nextState.bold = true;
  }
  if (el.style.fontStyle === 'italic') {
    nextState.italic = true;
  }
  if (el.style.textDecoration.includes('underline')) {
    nextState.underline = true;
  }
  if (el.style.fontSize) {
    const parsedSize = parseFontSizeHalfPt(el.style.fontSize);
    if (parsedSize !== null) {
      nextState.fontSizeHalfPt = parsedSize;
    }
  }
  if (el.style.color) {
    const parsedColor = parseColor(el.style.color);
    if (parsedColor) {
      nextState.colorIndex = registerColor(parsedColor);
    }
  }

  let out = '';
  for (const child of Array.from(el.childNodes)) {
    out += renderInlineNodes(child, nextState, registerColor);
  }
  return out;
}

function renderBlockElement(
  el: HTMLElement,
  registerColor: (rgb: RgbColor) => number
): string[] {
  const tag = el.tagName.toLowerCase();
  const baseState: InlineState = {
    bold: false,
    italic: false,
    underline: false,
    fontSizeHalfPt: DEFAULT_BODY_FONT_SIZE_HALF_PT,
    colorIndex: 0,
  };

  if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
    const headingSize = tag === 'h1' ? 40 : tag === 'h2' ? 34 : 30;
    const inner = Array.from(el.childNodes)
      .map((child) =>
        renderInlineNodes(child, { ...baseState, bold: true, fontSizeHalfPt: headingSize }, registerColor)
      )
      .join('');
    return [`\\pard\\sa180\\sl276\\slmult1 ${inner}\\par`];
  }

  if (tag === 'blockquote') {
    const nestedBlocks: string[] = [];
    for (const child of Array.from(el.children)) {
      const inner = Array.from(child.childNodes)
        .map((c) => renderInlineNodes(c, { ...baseState, italic: true }, registerColor))
        .join('');
      nestedBlocks.push(`\\pard\\li720\\sa140\\sl276\\slmult1 ${inner}\\par`);
    }
    if (nestedBlocks.length > 0) return nestedBlocks;
    const inner = Array.from(el.childNodes)
      .map((c) => renderInlineNodes(c, { ...baseState, italic: true }, registerColor))
      .join('');
    return [`\\pard\\li720\\sa140\\sl276\\slmult1 ${inner}\\par`];
  }

  if (tag === 'ul' || tag === 'ol') {
    const items: string[] = [];
    let index = 1;
    for (const child of Array.from(el.children)) {
      if (child.tagName.toLowerCase() !== 'li') continue;
      const prefix = tag === 'ol' ? `${index}. ` : '\\bullet  ';
      index++;
      const inner = Array.from(child.childNodes)
        .map((c) => renderInlineNodes(c, baseState, registerColor))
        .join('');
      items.push(`\\pard\\fi-360\\li720\\sa120\\sl276\\slmult1 {\\fs${DEFAULT_BODY_FONT_SIZE_HALF_PT} ${prefix}}${inner}\\par`);
    }
    return items;
  }

  const inner = Array.from(el.childNodes)
    .map((child) => renderInlineNodes(child, baseState, registerColor))
    .join('');
  return [`\\pard\\sa160\\sl276\\slmult1 ${inner}\\par`];
}

export function storyHtmlToRtf(title: string, htmlContent: string): string {
  const colors: RgbColor[] = [];
  const colorMap = new Map<string, number>();

  const registerColor = (rgb: RgbColor): number => {
    const key = `${rgb.r},${rgb.g},${rgb.b}`;
    const existing = colorMap.get(key);
    if (existing !== undefined) return existing;
    const idx = colors.length + 1; // 1-based because index 0 is auto/default ';'
    colors.push(rgb);
    colorMap.set(key, idx);
    return idx;
  };

  const container = document.createElement('div');
  container.innerHTML = htmlContent || '<p></p>';

  const paragraphs: string[] = [];
  const cleanTitle = title.trim() || 'My Story';
  paragraphs.push(
    `\\pard\\sa240\\sl276\\slmult1 {\\b\\fs${TITLE_FONT_SIZE_HALF_PT} ${escapeRtfText(cleanTitle)}}\\par`
  );

  const children = Array.from(container.childNodes);
  if (children.length === 0) {
    paragraphs.push('\\pard\\sa160\\sl276\\slmult1 \\par');
  } else {
    for (const child of children) {
      if (child.nodeType === Node.ELEMENT_NODE) {
        paragraphs.push(...renderBlockElement(child as HTMLElement, registerColor));
      } else if (child.nodeType === Node.TEXT_NODE && child.textContent?.trim()) {
        const text = escapeRtfText(child.textContent);
        paragraphs.push(
          `\\pard\\sa160\\sl276\\slmult1 {\\fs${DEFAULT_BODY_FONT_SIZE_HALF_PT} ${text}}\\par`
        );
      }
    }
  }

  const colorEntries = colors.map((c) => `\\red${c.r}\\green${c.g}\\blue${c.b};`).join('');
  const colorTable = `{\\colortbl ;${colorEntries}}`;

  return [
    '{\\rtf1\\ansi\\ansicpg1252\\deff0',
    '{\\fonttbl{\\f0\\fswiss\\fcharset0 Helvetica;}}',
    colorTable,
    '\\viewkind4\\uc1',
    ...paragraphs,
    '}',
  ].join('\n');
}

function sanitizeFilename(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 80);
  return cleaned || 'My Story';
}

export function downloadStoryAsRtf(title: string, htmlContent: string): void {
  const rtf = storyHtmlToRtf(title, htmlContent);
  const blob = new Blob([rtf], { type: 'application/rtf;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${sanitizeFilename(title)}.rtf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
