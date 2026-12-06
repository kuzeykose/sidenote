/**
 * Hover copy for Layout A. The product widget in S3-hover.png is a custom
 * 340px card; the public API only offers VS Code's markdown hover, with
 * command URIs for actions. See docs/spikes/right-margin-rendering.md.
 *
 * This module is vscode-free. Decorations attach the string via
 * `DecorationOptions.hoverMessage`. Copy / Regenerate are registered
 * commands; this file only builds the URIs. Hover never calls a provider.
 * Stale blocks show a Re-explain command instead of detail / Copy.
 */

export const COPY_COMMAND = 'sidenote.copy';
export const REGENERATE_COMMAND = 'sidenote.regenerate';

/** Spike-era aliases. Product hover uses the same command ids. */
export const SPIKE_COPY_COMMAND = COPY_COMMAND;
export const SPIKE_REGENERATE_COMMAND = REGENERATE_COMMAND;

export const STALE_HOVER_MESSAGE = 'Code changed since this was explained.';

export interface HoverInput {
  label: string;
  detail: string;
  /** Full / Truncate show actions. Bracket-only is the one-line label. */
  showActions: boolean;
  blockId: string;
  /** Stale hover replaces detail with a Re-explain prompt. */
  stale?: boolean;
}

export type HoverCommandPayload = {
  id: string;
  text: string;
};

/** Clipboard / regenerate payload: cached `detail`, or the margin `label`. */
export function hoverCommandPayload(
  input: Pick<HoverInput, 'blockId' | 'label' | 'detail'>,
): HoverCommandPayload {
  return {
    id: input.blockId,
    text: input.detail.trim() || input.label,
  };
}

export function buildHoverMarkdown(input: HoverInput): string {
  if (input.stale) {
    const payload = hoverCommandPayload(input);
    const args = encodeURIComponent(JSON.stringify([payload]));
    return [
      STALE_HOVER_MESSAGE,
      '',
      `[Re-explain](command:${REGENERATE_COMMAND}?${args})`,
    ].join('\n');
  }

  if (!input.showActions) {
    return input.label.trim();
  }

  const payload = hoverCommandPayload(input);
  const args = encodeURIComponent(JSON.stringify([payload]));
  const body = markdownParagraphs(payload.text);
  return [
    body,
    '',
    `[Regenerate](command:${REGENERATE_COMMAND}?${args}) · [Copy](command:${COPY_COMMAND}?${args})`,
  ].join('\n');
}

/** VS Code markdown hovers treat a single `\n` as a space. */
function markdownParagraphs(text: string): string {
  return text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n\n');
}

/** Architecture stub from #1. Margin hovers attach via DecorationOptions.hoverMessage. */
export function registerHover(_context: unknown): void {}
