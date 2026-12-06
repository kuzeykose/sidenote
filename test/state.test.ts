import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  beginExplain,
  cancelExplain,
  finishExplain,
  getFileState,
  isExplaining,
  loadingMessage,
  resetFileState,
} from '../src/state';

const root = fileURLToPath(new URL('..', import.meta.url));
const FILE = 'file:///workspace/main.tf';

afterEach(() => {
  resetFileState();
});

describe('file loading state', () => {
  it('marks in-flight blocks loading and reports Explaining <filename>…', () => {
    beginExplain(FILE, 'main.tf', ['variable.environments', 'resource.aws_s3_bucket.deploys']);
    expect(isExplaining()).toBe(true);
    expect(isExplaining(FILE)).toBe(true);
    expect(isExplaining('file:///other')).toBe(false);
    expect(loadingMessage()).toBe('Explaining main.tf…');
    expect(getFileState(FILE).get('variable.environments')).toBe('loading');
    expect(getFileState(FILE).get('resource.aws_s3_bucket.deploys')).toBe('loading');
  });

  it('finishExplain marks returned blocks fresh and clears the in-flight flag', () => {
    beginExplain(FILE, 'main.tf', ['a', 'b']);
    finishExplain(FILE, ['a']);
    expect(isExplaining()).toBe(false);
    expect(loadingMessage()).toBeUndefined();
    expect(getFileState(FILE).get('a')).toBe('fresh');
    expect(getFileState(FILE).has('b')).toBe(false);
  });

  it('cancelExplain drops loading and does not mark blocks fresh', () => {
    beginExplain(FILE, 'main.tf', ['a']);
    cancelExplain(FILE);
    expect(isExplaining()).toBe(false);
    expect(getFileState(FILE).has('a')).toBe(false);
    expect(loadingMessage()).toBeUndefined();
  });

  it('finishExplain stores hashes so later reconcile can mark stale', () => {
    beginExplain(FILE, 'main.tf', ['a', 'b']);
    finishExplain(FILE, [
      { id: 'a', hash: 'aaa' },
      { id: 'b', hash: 'bbb' },
    ]);
    expect(getFileState(FILE).get('a')).toBe('fresh');
    expect(getFileState(FILE).get('b')).toBe('fresh');
  });

  it('does not import vscode', () => {
    const source = readFileSync(join(root, 'src/state.ts'), 'utf8');
    expect(source).not.toMatch(/from ['"]vscode['"]/);
    expect(source).not.toMatch(/require\(['"]vscode['"]\)/);
  });
});
