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

export function editorLineHeightPx(fontSize: number, lineHeightSetting: number): number {
  if (lineHeightSetting === 0) {
    return Math.round(fontSize * 1.35);
  }
  if (lineHeightSetting < 8) {
    return fontSize * lineHeightSetting;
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

export function wrapLabel(
  text: string,
  maxWidthPx: number,
  fontCharWidthPx: number,
  maxLines: 1 | 2,
): string[] {
  const maxChars = Math.max(1, Math.floor(maxWidthPx / fontCharWidthPx));
  if (maxLines === 1) {
    return [ellipsis(text, maxChars)];
  }
  if (text.length <= maxChars) {
    return [text];
  }

  const breakAt = lastBreak(text, maxChars);
  const first = text.slice(0, breakAt).trimEnd();
  const rest = text.slice(breakAt).trimStart();
  return [first, ellipsis(rest, maxChars)];
}

export function labelCharWidthPx(characterWidthPx: number): number {
  return Math.max(5, LABEL.fontCharWidthPx * (characterWidthPx / LAYOUT.characterWidthPx));
}

function lastBreak(text: string, maxChars: number): number {
  const window = text.slice(0, maxChars);
  const space = window.lastIndexOf(' ');
  if (space >= Math.floor(maxChars * 0.4)) {
    return space;
  }
  return maxChars;
}
