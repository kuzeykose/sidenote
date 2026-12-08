import { describe, expect, it } from 'vitest';
import { renderOverviewHtml } from '../src/overview/html';
import { buildOverviewState, parseOverviewMessage, type OverviewBlockInput } from '../src/overview/model';

function block(overrides: Partial<OverviewBlockInput> = {}): OverviewBlockInput {
  return {
    path: 'function.load',
    name: 'load',
    kind: 'Function',
    depth: 0,
    startLine: 9,
    label: undefined,
    status: undefined,
    ...overrides,
  };
}

function state(blocks: OverviewBlockInput[], overrides: Partial<Parameters<typeof buildOverviewState>[0]> = {}) {
  return buildOverviewState({
    providerLabel: 'Claude Code',
    model: '',
    warnings: [],
    explainingFile: undefined,
    file: { name: 'store.ts', blocks },
    cachedCount: 0,
    lastError: undefined,
    ...overrides,
  });
}

describe('overview state', () => {
  it('counts explained and outdated blocks and shows 1-based lines', () => {
    const overview = state([
      block({ path: 'a', label: 'Loads the cache', status: 'fresh' }),
      block({ path: 'b', label: 'Cached before this session' }),
      block({ path: 'c', status: 'stale' }),
      block({ path: 'd', status: 'loading', label: 'Old label' }),
      block({ path: 'e' }),
    ]);

    expect(overview.file?.blocks.map((item) => item.state)).toEqual([
      'explained',
      'explained',
      'outdated',
      'explaining',
      'not-explained',
    ]);
    expect(overview.file).toMatchObject({ explained: 2, outdated: 1, total: 5 });
    expect(overview.file?.blocks[0]?.line).toBe(10);
  });

  it('is ready only without warnings and names the model when set', () => {
    expect(state([], { model: 'claude-sonnet-5-5' })).toMatchObject({
      ready: true,
      providerLine: 'Claude Code · claude-sonnet-5-5',
    });
    expect(state([], { warnings: ['Add your Gemini API key below before explaining.'] }).ready).toBe(false);
  });

  it('has no file when no text editor is active', () => {
    expect(state([], { file: undefined }).file).toBeUndefined();
  });
});

describe('overview messages', () => {
  it('accepts the page buttons and a positive whole line to reveal', () => {
    for (const type of ['ready', 'explainFile', 'openSettings', 'clearCache', 'showLog'] as const) {
      expect(parseOverviewMessage({ type })).toEqual({ type });
    }
    expect(parseOverviewMessage({ type: 'reveal', line: 12 })).toEqual({ type: 'reveal', line: 12 });
  });

  it('rejects unknown types and bad lines', () => {
    expect(parseOverviewMessage({ type: 'runShell' })).toBeUndefined();
    expect(parseOverviewMessage({ type: 'reveal', line: 0 })).toBeUndefined();
    expect(parseOverviewMessage({ type: 'reveal', line: 1.5 })).toBeUndefined();
    expect(parseOverviewMessage({ type: 'reveal', line: '3' })).toBeUndefined();
    expect(parseOverviewMessage(null)).toBeUndefined();
  });
});

describe('overview html', () => {
  it('locks scripts to the nonce and has a Settings button', () => {
    const html = renderOverviewHtml({ cspSource: 'vscode-resource:', nonce: 'abc123' });
    expect(html).toContain("script-src 'nonce-abc123'");
    expect(html).toContain("default-src 'none'");
    expect(html).toContain('id="settings"');
    expect(html).not.toContain('innerHTML');
  });
});
