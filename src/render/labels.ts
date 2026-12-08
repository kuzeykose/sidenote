/**
 * Label wrapping and font estimates for Layout A.
 *
 * Geometry (stage, lanes, bar x) lives in layout.ts. This module turns a
 * description into the 0–2 SVG text lines that sit next to a bracket.
 */
import { LAYOUT } from './layout';

/** 12px italic sans, matched to Host overflow vs a 200px label box. */
export const LABEL = {
  fontCharWidthPx: 6.2,
} as const;

export function visibleCharCount(text: string, tabSize = 4): number {
  let count = 0;
  for (const char of text) {
    if (char === '\t') {
      count += tabSize - (count % tabSize);
    } else {
      count += 1;
    }
  }
  return count;
}

/**
 * VS Code `BareFontInfo` golden ratio when `editor.lineHeight` is 0:
 * 1.5 on macOS, 1.35 elsewhere.
 *
 * This is only a drawing-coordinate estimate (label baselines inside the SVG).
 * The on-screen slice height must NOT rely on this value — decorations use
 * CSS `1lh` so they match the host row. Guessing px here is what made brackets
 * look dashed whenever Cursor’s real line box disagreed.
 */
export function goldenLineHeightRatio(platform: NodeJS.Platform = process.platform): number {
  return platform === 'darwin' ? 1.5 : 1.35;
}

export function editorLineHeightPx(
  fontSize: number,
  lineHeightSetting: number,
  platform: NodeJS.Platform = process.platform,
): number {
  if (lineHeightSetting === 0) {
    return Math.ceil(fontSize * goldenLineHeightRatio(platform));
  }
  if (lineHeightSetting < 8) {
    return Math.ceil(fontSize * lineHeightSetting);
  }
  return lineHeightSetting;
}

/** Scale the mock 8.4px/ch (JetBrains Mono 14) to the running editor font size. */
export function estimatedCharWidthPx(fontSize: number): number {
  return LAYOUT.characterWidthPx * (fontSize / 14);
}

export function ellipsis(text: string, maxChars: number): string {
  if (maxChars <= 0) {
    return '';
  }
  if (text.length <= maxChars) {
    return text;
  }
  if (maxChars === 1) {
    return '…';
  }
  return `${text.slice(0, maxChars - 1)}…`;
}

/**
 * Word-wrap `text` to at most `maxLines` lines of `maxWidthPx`. Only the last
 * line is cut with an ellipsis, and only when the text still does not fit.
 */
export function wrapLabel(
  text: string,
  maxWidthPx: number,
  fontCharWidthPx: number,
  maxLines: number,
): string[] {
  const maxChars = Math.max(1, Math.floor(maxWidthPx / fontCharWidthPx));
  const lines: string[] = [];
  let rest = text;
  while (lines.length < maxLines - 1 && rest.length > maxChars) {
    const breakAt = lastBreak(rest, maxChars);
    lines.push(rest.slice(0, breakAt).trimEnd());
    rest = rest.slice(breakAt).trimStart();
  }
  lines.push(ellipsis(rest, maxChars));
  return lines;
}

/**
 * Width per label character used for wrapping. Labels are always drawn at
 * 12px (bracketSvg), so a smaller editor font must not shrink this: that
 * packed more text per line than the label box holds and it spilled out.
 */
export function labelCharWidthPx(characterWidthPx: number): number {
  return Math.max(
    LABEL.fontCharWidthPx,
    LABEL.fontCharWidthPx * (characterWidthPx / LAYOUT.characterWidthPx),
  );
}

function lastBreak(text: string, maxChars: number): number {
  const window = text.slice(0, maxChars);
  const space = window.lastIndexOf(' ');
  if (space >= Math.floor(maxChars * 0.4)) {
    return space;
  }
  return maxChars;
}
