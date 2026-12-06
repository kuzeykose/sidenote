import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir as nodeHomedir, tmpdir as nodeTmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { DEFAULT_CLAUDE_CODE_PATH, getConfig } from '../config';
import {
  DEFAULT_CLAUDE_CODE_TIMEOUT_MS,
  LlmError,
  isLlmError,
  resolveTimeoutMs,
  type LlmErrorKind,
  type LlmProvider,
  type LlmProviderDeps,
  type LlmSendRequest,
  type LlmSendResult,
  type PathExistsFn,
  type ReadFileFn,
  type SpawnFn,
} from './provider';

const PROVIDER = 'claude-code' as const;
const ERROR_SNIPPET_MAX = 180;
const PROMPT_SNIPPET_MAX = 40;

/** Absolute locations tried after PATH when GUI-launched editors hide `claude`. */
export function claudeCodeFallbackPaths(home: string): string[] {
  return [
    join(home, '.claude', 'local', 'claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    join(home, '.npm-global', 'bin', 'claude'),
  ];
}

export function claudeCodeCandidatePaths(input: { configuredPath: string; homedir: string }): string[] {
  const configured = input.configuredPath.trim() || DEFAULT_CLAUDE_CODE_PATH;
  const ordered = [configured, ...claudeCodeFallbackPaths(input.homedir)];
  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const path of ordered) {
    if (!seen.has(path)) {
      seen.add(path);
      candidates.push(path);
    }
  }
  return candidates;
}

/**
 * Directories prepended to PATH so GUI-launched editors (macOS) can find `node`
 * when `claude` is an npm script with `#!/usr/bin/env node`.
 */
export function claudeCodePathPrefixes(home: string): string[] {
  return ['/opt/homebrew/bin', '/usr/local/bin', join(home, '.claude', 'local'), join(home, '.npm-global', 'bin')];
}

export function nvmCurrentBinDir(
  home: string,
  exists: PathExistsFn,
  readFile: ReadFileFn,
): string | undefined {
  const aliasPath = join(home, '.nvm', 'alias', 'default');
  if (!exists(aliasPath)) {
    return undefined;
  }
  const raw = readFile(aliasPath)?.trim();
  if (raw === undefined || raw.length === 0) {
    return undefined;
  }
  const version = raw.startsWith('v') ? raw : `v${raw}`;
  const bin = join(home, '.nvm', 'versions', 'node', version, 'bin');
  return exists(bin) ? bin : undefined;
}

export function pathEnvKey(env: NodeJS.ProcessEnv): string {
  const found = Object.keys(env).find((key) => key.toLowerCase() === 'path');
  return found ?? 'PATH';
}

export function augmentClaudeCodeEnv(input: {
  env: NodeJS.ProcessEnv;
  home: string;
  command: string;
  existsSync?: PathExistsFn;
  readFileSync?: ReadFileFn;
}): NodeJS.ProcessEnv {
  const exists = input.existsSync ?? defaultExists;
  const readFile = input.readFileSync ?? defaultReadFile;
  const extras: string[] = [...claudeCodePathPrefixes(input.home)];
  const nvmBin = nvmCurrentBinDir(input.home, exists, readFile);
  if (nvmBin !== undefined) {
    extras.push(nvmBin);
  }
  if (isAbsolute(input.command)) {
    extras.push(dirname(input.command));
  }
  const key = pathEnvKey(input.env);
  const current = input.env[key] ?? '';
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const part of [...extras, ...current.split(delimiter)]) {
    if (part.length === 0 || seen.has(part)) {
      continue;
    }
    seen.add(part);
    merged.push(part);
  }
  return { ...input.env, [key]: merged.join(delimiter) };
}

export function resolveClaudeCodeCwd(input: {
  workspaceFolder: string | undefined;
  fileDirectory: string | undefined;
  tmpdir: string;
}): string {
  if (input.workspaceFolder !== undefined && input.workspaceFolder.length > 0) {
    return input.workspaceFolder;
  }
  if (input.fileDirectory !== undefined && input.fileDirectory.length > 0) {
    return input.fileDirectory;
  }
  return input.tmpdir;
}

/**
 * Headless argv. Prompt is written to stdin, never passed as a positional argument.
 * Verified against Claude Code (`claude --help`) and
 * https://code.claude.com/docs/en/cli-reference: `-p`/`--print`,
 * `--output-format json`, `--tools ""` disables built-in tools, `--model` is optional.
 * `--strict-mcp-config` without `--mcp-config` skips user MCP servers.
 * `--no-session-persistence` (print mode) skips writing a session to disk.
 * `--bare` is intentionally not used: it skips OAuth/keychain auth.
 */
export function buildClaudeCodeArgs(model: string): string[] {
  const args = [
    '-p',
    '--output-format',
    'json',
    '--tools',
    '',
    '--strict-mcp-config',
    '--no-session-persistence',
  ];
  if (model.length > 0) {
    args.push('--model', model);
  }
  return args;
}

const defaultSpawn: SpawnFn = (command, args, options) => nodeSpawn(command, [...args], options ?? {});

export function createClaudeCodeProvider(deps: LlmProviderDeps = {}): LlmProvider {
  return {
    get id() {
      return PROVIDER;
    },
    send(request) {
      return sendClaudeCode(request, deps);
    },
  };
}

async function sendClaudeCode(request: LlmSendRequest, deps: LlmProviderDeps): Promise<LlmSendResult> {
  const settings = getConfig();
  const timeoutMs = resolveTimeoutMs(deps, DEFAULT_CLAUDE_CODE_TIMEOUT_MS);
  const spawnFn = deps.spawn ?? defaultSpawn;
  const home = deps.homedir?.() ?? nodeHomedir();
  const cwd = deps.cwd ?? nodeTmpdir();
  const parentEnv = deps.env ?? process.env;
  const candidates = claudeCodeCandidatePaths({
    configuredPath: settings.claudeCodePath,
    homedir: home,
  });
  const args = buildClaudeCodeArgs(settings.model);

  if (request.signal?.aborted) {
    throw cancelledError();
  }

  appendLog(deps.log, `--- prompt (${request.prompt.length} chars) ---`);
  appendLog(deps.log, request.prompt);

  const run = await spawnWithFallback({
    candidates,
    args,
    prompt: request.prompt,
    signal: request.signal,
    timeoutMs,
    spawn: spawnFn,
    cwd,
    env: parentEnv,
    home,
    log: deps.log,
    existsSync: deps.existsSync,
    readFileSync: deps.readFileSync,
  });

  appendLog(deps.log, '--- stdout ---');
  appendLog(deps.log, run.stdout.length > 0 ? run.stdout : '(empty)');
  const text = parseClaudeCodeOutput(run, request.prompt);
  appendLog(deps.log, '--- result text ---');
  appendLog(deps.log, text);
  return { text };
}

async function spawnWithFallback(input: {
  candidates: string[];
  args: string[];
  prompt: string;
  signal: AbortSignal | undefined;
  timeoutMs: number;
  spawn: SpawnFn;
  cwd: string;
  env: NodeJS.ProcessEnv;
  home: string;
  log: ((line: string) => void) | undefined;
  existsSync: PathExistsFn | undefined;
  readFileSync: ReadFileFn | undefined;
}): Promise<{ stdout: string; stderr: string; code: number | null }> {
  for (const command of input.candidates) {
    try {
      return await runClaudeProcess({
        command,
        args: input.args,
        prompt: input.prompt,
        signal: input.signal,
        timeoutMs: input.timeoutMs,
        spawn: input.spawn,
        cwd: input.cwd,
        env: input.env,
        home: input.home,
        log: input.log,
        existsSync: input.existsSync,
        readFileSync: input.readFileSync,
      });
    } catch (error) {
      if (isLlmError(error)) {
        throw error;
      }
      if (isEnoent(error)) {
        appendLog(input.log, `claude-code ENOENT: ${command}`);
        continue;
      }
      throw mapUnexpectedSpawnError(error, input.prompt);
    }
  }

  throw notFoundError();
}

async function runClaudeProcess(input: {
  command: string;
  args: string[];
  prompt: string;
  signal: AbortSignal | undefined;
  timeoutMs: number;
  spawn: SpawnFn;
  cwd: string;
  env: NodeJS.ProcessEnv;
  home: string;
  log: ((line: string) => void) | undefined;
  existsSync: PathExistsFn | undefined;
  readFileSync: ReadFileFn | undefined;
}): Promise<{ stdout: string; stderr: string; code: number | null }> {
  const timeoutSignal = AbortSignal.timeout(input.timeoutMs);
  const signal = input.signal ? AbortSignal.any([input.signal, timeoutSignal]) : timeoutSignal;
  const env = augmentClaudeCodeEnv({
    env: input.env,
    home: input.home,
    command: input.command,
    existsSync: input.existsSync,
    readFileSync: input.readFileSync,
  });

  const options: SpawnOptions = {
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
    cwd: input.cwd,
    env,
  };

  const started = Date.now();
  appendLog(input.log, `claude-code spawn: ${formatArgv(input.command, input.args)}`);
  appendLog(input.log, `cwd: ${input.cwd}`);
  appendLog(input.log, `timeoutMs: ${input.timeoutMs}`);

  let child: ChildProcess;
  try {
    child = input.spawn(input.command, input.args, options);
  } catch (error) {
    if (isEnoent(error)) {
      throw error;
    }
    throw mapUnexpectedSpawnError(error, input.prompt);
  }

  let stdout = '';
  let stderr = '';
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr?.on('data', (chunk: string) => {
    stderr += chunk;
  });

  let spawnError: unknown;
  const closed = new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
    child.once('error', (error) => {
      spawnError = error;
      if (isEnoent(error)) {
        reject(error);
        return;
      }
      reject(mapUnexpectedSpawnError(error, input.prompt));
    });
    child.once('close', (code) => {
      if (spawnError !== undefined && isEnoent(spawnError)) {
        return;
      }
      resolve({ stdout, stderr, code });
    });
  });

  const killOnAbort = () => {
    child.kill('SIGTERM');
  };
  if (signal.aborted) {
    killOnAbort();
  } else {
    signal.addEventListener('abort', killOnAbort, { once: true });
  }

  writePrompt(child, input.prompt);

  try {
    const result = await closed;
    const elapsedMs = Date.now() - started;
    if (input.signal?.aborted) {
      appendLog(input.log, `elapsedMs: ${elapsedMs}`);
      appendLog(input.log, 'result: cancelled');
      throw cancelledError();
    }
    if (timeoutSignal.aborted) {
      logRunOutcome(input.log, elapsedMs, result.stderr, 'timeout');
      throw timeoutError(result.stderr);
    }
    logRunOutcome(input.log, elapsedMs, result.stderr, result.code === 0 ? 'ok' : `exit ${result.code}`);
    return result;
  } finally {
    signal.removeEventListener('abort', killOnAbort);
  }
}

function writePrompt(child: ChildProcess, prompt: string): void {
  const stdin = child.stdin;
  if (stdin === null || stdin === undefined) {
    return;
  }
  stdin.on('error', () => {
    /* ENOENT / EPIPE while the binary is missing */
  });
  stdin.end(prompt);
}

function parseClaudeCodeOutput(
  run: { stdout: string; stderr: string; code: number | null },
  prompt: string,
): string {
  const payload = tryParseJsonEnvelope(run.stdout);
  if (payload === undefined) {
    if (run.code === 0) {
      throw parseError(run.stdout, prompt);
    }
    throw mapCliFailure({
      stdout: run.stdout,
      stderr: run.stderr,
      code: run.code,
      prompt,
    });
  }

  const extracted = extractClaudeCodeResult(payload);
  if (extracted === undefined) {
    if (run.code !== 0) {
      throw mapCliFailure({
        stdout: run.stdout,
        stderr: run.stderr,
        code: run.code,
        prompt,
      });
    }
    throw parseError(run.stdout, prompt);
  }

  if (extracted.isError || run.code !== 0) {
    throw mapCliFailure({
      stdout: extracted.text.length > 0 ? extracted.text : run.stdout,
      stderr: run.stderr,
      code: run.code,
      prompt,
    });
  }

  return extracted.text;
}

function tryParseJsonEnvelope(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1)) as unknown;
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
}

function extractClaudeCodeResult(payload: unknown): { text: string; isError: boolean } | undefined {
  if (typeof payload !== 'object' || payload === null) {
    return undefined;
  }
  const record = payload as Record<string, unknown>;
  if (!('result' in record) || typeof record.result !== 'string') {
    return undefined;
  }
  const subtype = typeof record.subtype === 'string' ? record.subtype : '';
  const isError = record.is_error === true || subtype.includes('error');
  return { text: record.result, isError };
}

function mapCliFailure(input: {
  stdout: string;
  stderr: string;
  code: number | null;
  prompt: string;
}): LlmError {
  const combined = `${input.stdout}\n${input.stderr}`;
  const kind = classifyCliFailure(combined);
  if (kind === 'auth') {
    return new LlmError({
      kind: 'auth',
      message: 'Claude Code is not logged in. Run `claude` in a terminal and sign in with your Claude subscription.',
      provider: PROVIDER,
    });
  }
  if (kind === 'rate_limit') {
    return new LlmError({
      kind: 'rate_limit',
      message: 'Claude Code hit a usage or rate limit.',
      provider: PROVIDER,
      status: 429,
    });
  }

  const detail = sanitizeErrorDetail(shortSnippet(combined), input.prompt);
  if (kind === 'config') {
    return new LlmError({
      kind: 'config',
      message: detail.length > 0 ? `Claude Code rejected the invocation. ${detail}` : 'Claude Code rejected the invocation.',
      provider: PROVIDER,
      status: input.code ?? undefined,
    });
  }

  const exit = input.code === null ? 'an unknown status' : `code ${input.code}`;
  return new LlmError({
    kind: 'http',
    message: detail.length > 0 ? `Claude Code exited with ${exit}. ${detail}` : `Claude Code exited with ${exit}.`,
    provider: PROVIDER,
    status: input.code ?? undefined,
  });
}

function classifyCliFailure(text: string): LlmErrorKind {
  const lower = text.toLowerCase();
  if (
    lower.includes('not logged in') ||
    lower.includes('not authenticated') ||
    lower.includes('please sign in') ||
    lower.includes('please log in') ||
    lower.includes('/login') ||
    lower.includes('claude auth login') ||
    lower.includes('authentication required') ||
    lower.includes('authentication failed') ||
    lower.includes('unauthorized')
  ) {
    return 'auth';
  }
  if (
    lower.includes('rate limit') ||
    lower.includes('usage limit') ||
    lower.includes('too many requests') ||
    lower.includes("you've hit your limit") ||
    lower.includes('you have hit your limit') ||
    lower.includes('exceeded your') ||
    /\b429\b/.test(lower) ||
    /\bquota\b/.test(lower)
  ) {
    return 'rate_limit';
  }
  if (
    lower.includes('unknown option') ||
    lower.includes('unknown flag') ||
    lower.includes('invalid option') ||
    lower.includes('invalid flag') ||
    lower.includes('invalid argument') ||
    lower.includes('invalid model') ||
    /model .* not found/.test(lower)
  ) {
    return 'config';
  }
  return 'http';
}

function mapUnexpectedSpawnError(error: unknown, prompt: string): LlmError {
  const detail = sanitizeErrorDetail(error instanceof Error ? error.message : 'Failed to start Claude Code.', prompt);
  return new LlmError({
    kind: 'config',
    message: detail.length > 0 ? `Could not start Claude Code. ${detail}` : 'Could not start Claude Code.',
    provider: PROVIDER,
    cause: error,
  });
}

function notFoundError(): LlmError {
  return new LlmError({
    kind: 'config',
    message:
      'Claude Code CLI was not found. Install Claude Code or set sidenote.claudeCodePath to the claude binary. Sidenote looks up `claude` on PATH, then ~/.claude/local/claude, /opt/homebrew/bin/claude, /usr/local/bin/claude, and ~/.npm-global/bin/claude.',
    provider: PROVIDER,
  });
}

function cancelledError(): LlmError {
  return new LlmError({
    kind: 'cancelled',
    message: 'The request was cancelled.',
    provider: PROVIDER,
  });
}

function timeoutError(stderr: string): LlmError {
  const snippet = sanitizeErrorDetail(shortSnippet(stderr), '');
  return new LlmError({
    kind: 'timeout',
    message: snippet.length > 0 ? `The request timed out. ${snippet}` : 'The request timed out.',
    provider: PROVIDER,
  });
}

function appendLog(log: ((line: string) => void) | undefined, line: string): void {
  log?.(line);
}

function logRunOutcome(
  log: ((line: string) => void) | undefined,
  elapsedMs: number,
  stderr: string,
  result: string,
): void {
  appendLog(log, `elapsedMs: ${elapsedMs}`);
  appendLog(log, `result: ${result}`);
  if (stderr.length > 0) {
    appendLog(log, `stderr:\n${stderr}`);
  }
}

function formatArgv(command: string, args: readonly string[]): string {
  return [command, ...args.map((arg) => (arg.length === 0 ? '""' : arg))].join(' ');
}

function defaultExists(path: string): boolean {
  try {
    return existsSync(path);
  } catch {
    return false;
  }
}

function defaultReadFile(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

function parseError(stdout: string, prompt: string): LlmError {
  const detail = sanitizeErrorDetail(shortSnippet(stdout), prompt);
  return new LlmError({
    kind: 'parse',
    message:
      detail.length > 0
        ? `The provider returned a response that could not be parsed. ${detail}`
        : 'The provider returned a response that could not be parsed.',
    provider: PROVIDER,
  });
}

function isEnoent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code: unknown }).code === 'ENOENT';
}

function shortSnippet(text: string, max = ERROR_SNIPPET_MAX): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length === 0) {
    return '';
  }
  return normalized.length <= max ? normalized : `${normalized.slice(0, max)}…`;
}

function sanitizeErrorDetail(detail: string, prompt: string): string {
  if (detail.length === 0) {
    return '';
  }
  let result = detail;
  if (prompt.length >= PROMPT_SNIPPET_MAX) {
    const needle = prompt.slice(0, PROMPT_SNIPPET_MAX);
    if (result.includes(needle)) {
      result = result.split(prompt).join('[prompt omitted]');
      result = result.split(needle).join('[prompt omitted]');
    }
  } else if (prompt.length > 0 && result.includes(prompt)) {
    result = result.split(prompt).join('[prompt omitted]');
  }
  return shortSnippet(result);
}
