import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { homedir as nodeHomedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CLAUDE_CODE_PATH, getConfig } from '../config';
import {
  LlmError,
  isLlmError,
  resolveTimeoutMs,
  type LlmErrorKind,
  type LlmProvider,
  type LlmProviderDeps,
  type LlmSendRequest,
  type LlmSendResult,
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
 * Headless argv. Prompt is written to stdin, never passed as a positional argument.
 * Verified against Claude Code 2.1.337 (`claude --help`) and
 * https://code.claude.com/docs/en/cli-reference: `-p`/`--print`,
 * `--output-format json`, `--tools ""` disables built-in tools, `--model` is optional.
 */
export function buildClaudeCodeArgs(model: string): string[] {
  const args = ['-p', '--output-format', 'json', '--tools', ''];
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
  const timeoutMs = resolveTimeoutMs(deps);
  const spawnFn = deps.spawn ?? defaultSpawn;
  const home = deps.homedir?.() ?? nodeHomedir();
  const candidates = claudeCodeCandidatePaths({
    configuredPath: settings.claudeCodePath,
    homedir: home,
  });
  const args = buildClaudeCodeArgs(settings.model);

  if (request.signal?.aborted) {
    throw cancelledError();
  }

  const run = await spawnWithFallback({
    candidates,
    args,
    prompt: request.prompt,
    signal: request.signal,
    timeoutMs,
    spawn: spawnFn,
  });

  return { text: parseClaudeCodeOutput(run, request.prompt) };
}

async function spawnWithFallback(input: {
  candidates: string[];
  args: string[];
  prompt: string;
  signal: AbortSignal | undefined;
  timeoutMs: number;
  spawn: SpawnFn;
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
      });
    } catch (error) {
      if (isLlmError(error)) {
        throw error;
      }
      if (isEnoent(error)) {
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
}): Promise<{ stdout: string; stderr: string; code: number | null }> {
  const timeoutSignal = AbortSignal.timeout(input.timeoutMs);
  const signal = input.signal ? AbortSignal.any([input.signal, timeoutSignal]) : timeoutSignal;

  const options: SpawnOptions = {
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
  };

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
    if (input.signal?.aborted) {
      throw cancelledError();
    }
    if (timeoutSignal.aborted) {
      throw timeoutError();
    }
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

function timeoutError(): LlmError {
  return new LlmError({
    kind: 'timeout',
    message: 'The request timed out.',
    provider: PROVIDER,
  });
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
