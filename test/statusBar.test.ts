import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { COMMANDS } from '../src/commandIds';
import { statusBarPresentation } from '../src/statusBar';

const root = fileURLToPath(new URL('..', import.meta.url));

describe('status bar presentation', () => {
  it('hides when no text editor is active', () => {
    expect(statusBarPresentation({ hasActiveTextEditor: false, explaining: false })).toEqual({
      visible: false,
      text: '',
      tooltip: '',
      command: COMMANDS.explainFile,
    });
  });

  it('shows sparkle Sidenote when a text editor is active', () => {
    expect(statusBarPresentation({ hasActiveTextEditor: true, explaining: false })).toEqual({
      visible: true,
      text: '$(sparkle) Sidenote',
      tooltip: 'Sidenote: Add sidenotes to this file',
      command: COMMANDS.explainFile,
    });
  });

  it('shows a spinner while explaining', () => {
    expect(statusBarPresentation({ hasActiveTextEditor: true, explaining: true })).toEqual({
      visible: true,
      text: '$(loading~spin) Adding sidenotes…',
      tooltip: 'Sidenote is explaining the current file',
      command: COMMANDS.explainFile,
    });
  });
});

describe('discoverability contributions', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    activationEvents: string[];
    contributes: {
      menus: {
        'editor/title': Array<{ command: string; when?: string }>;
        'editor/context': Array<{ command: string; when?: string }>;
      };
    };
  };

  it('activates on startup so the status bar exists before any command runs', () => {
    expect(pkg.activationEvents).toContain('onStartupFinished');
  });

  it('does not use editorIsOpen for editor/title (scoped resource/editor keys instead)', () => {
    for (const item of pkg.contributes.menus['editor/title']) {
      expect(item.when, item.command).not.toMatch(/\beditorIsOpen\b/);
      expect(item.when, item.command).toMatch(/resourceScheme == file/);
      expect(item.when, item.command).toMatch(/editorTextFocus/);
    }
  });

  it('adds editor context menu entries for file and selection', () => {
    expect(pkg.contributes.menus['editor/context']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          command: 'sidenote.explainFile',
          when: 'editorTextFocus',
        }),
        expect.objectContaining({
          command: 'sidenote.explainSelection',
          when: 'editorHasSelection',
        }),
      ]),
    );
  });
});
