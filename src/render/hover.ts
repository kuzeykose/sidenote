/**
 * Hover copy for Layout A. The product widget in S3-hover.png is a custom
 * 340px card; the public API only offers VS Code's markdown hover, with
 * command URIs for actions. See docs/spikes/right-margin-rendering.md.
 */

export const SPIKE_COPY_COMMAND = 'sidenote.spikeCopy';
export const SPIKE_REGENERATE_COMMAND = 'sidenote.spikeRegenerate';

export interface HoverInput {
  summary: string;
  detail: string;
  /** Full / Truncate show actions. Bracket-only is summary only. */
  showActions: boolean;
  blockId: string;
}

export function buildHoverMarkdown(input: HoverInput): string {
  if (!input.showActions) {
    return input.summary;
  }

  const args = encodeURIComponent(
    JSON.stringify([
      {
        id: input.blockId,
        text: input.detail || input.summary,
      },
    ]),
  );

  const body = markdownParagraphs(input.detail.trim() || input.summary);
  return [
    body,
    '',
    `[Regenerate](command:${SPIKE_REGENERATE_COMMAND}?${args}) · [Copy](command:${SPIKE_COPY_COMMAND}?${args})`,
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
