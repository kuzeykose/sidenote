/**
 * Builds a dark-theme geometry preview from the same layout + SVG code the
 * extension decorations use. This is not a VS Code screenshot.
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLineSvg, planLineDrawings } from '../src/render/bracketSvg';
import { LAYOUT } from '../src/render/layout';
import { layoutSpike } from '../src/render/spikeLayout';
import { SPIKE_FIXTURE_SOURCE, locateSpikeBlocks } from '../src/render/spikeFixture';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const lines = SPIKE_FIXTURE_SOURCE.replace(/\n$/, '').split('\n');
const lineChars = lines.map((line) => line.length);
const located = locateSpikeBlocks(SPIKE_FIXTURE_SOURCE);
const layout = layoutSpike({
  editorWidthPx: 1400,
  longestLineChars: Math.max(...lineChars),
  characterWidthPx: LAYOUT.characterWidthPx,
  lineCharCounts: lineChars,
  blocks: located.map((block) => ({
    id: block.id,
    startLine: block.startLine,
    endLine: block.endLine,
    depth: block.depth,
    description: block.summary,
    firstLineChars: block.firstLineChars,
    lastLineChars: block.lastLineChars,
  })),
});

const lineHeight = 22;
const codeLeft = 56;
const charW = LAYOUT.characterWidthPx;
const models = planLineDrawings(layout, lineChars, charW, lineHeight, 'fresh', 'applyDiscount');
const byLine = new Map(models.map((model) => [model.line, model]));
const start = located.find((block) => block.id === 'processOrder')!.startLine;
const end = located.find((block) => block.id === 'listOrders')!.endLine;
const slice = lines.slice(start, end + 1);
const width = 1680;
const height = 40 + slice.length * lineHeight + 24;

const body: string[] = [];
body.push(`<rect width="${width}" height="${height}" fill="#1e1e1e"/>`);
body.push(
  `<text x="16" y="24" fill="#6a6a6a" font-family="ui-sans-serif, system-ui, sans-serif" font-size="11">Geometry preview from the decoration SVG builder (not a VS Code screenshot). Inner lane = applyDiscount / charge; outer = processOrder / listOrders. Active = applyDiscount.</text>`,
);

slice.forEach((text, index) => {
  const line = start + index;
  const y = 36 + index * lineHeight;
  const model = byLine.get(line);
  body.push(
    `<text x="28" y="${y + 15}" fill="#5a5a5a" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="12" text-anchor="end">${line + 1}</text>`,
  );
  body.push(
    `<text x="${codeLeft}" y="${y + 15}" fill="#d4d4d4" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="14">${escapeXml(text)}</text>`,
  );
  if (model) {
    const svg = buildLineSvg(model, 'applyDiscount');
    const inner = svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
    const x = codeLeft + model.lineEndPx;
    body.push(`<g transform="translate(${x.toFixed(1)}, ${y})">${inner}</g>`);
  }
});

const out = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body.join('')}</svg>\n`;
const dest = join(root, 'docs/spikes/geometry-preview.svg');
writeFileSync(dest, out);
console.log(`wrote ${dest}`);

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
