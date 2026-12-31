import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { HostError, SYSTEM_PROMPTS } from './protocol.mjs';

export const MODELS = ['sonnet', 'haiku'];

const KILL_GRACE_MS = 1000;
const EXIT_GRACE_MS = 5000;

/** Only what the CLI needs, so that an API key or a parent session never leaks into it. */
const ENV_KEYS = ['HOME', 'USER', 'LOGNAME', 'PATH', 'TMPDIR', 'LANG', 'CLAUDE_CONFIG_DIR', 'NODE_EXTRA_CA_CERTS',
  'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy'];

function childEnv() {
  const env = { MAX_THINKING_TOKENS: '0' };
  for (const key of ENV_KEYS) if (process.env[key] !== undefined) env[key] = process.env[key];
  return env;
}

const cliArgs = (kind, model) => [
  '-p', '--model', model, '--effort', 'low', '--tools', '', '--strict-mcp-config', '--setting-sources', '',
  '--no-session-persistence', '--system-prompt', SYSTEM_PROMPTS[kind],
  '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
];

/** One Claude CLI process. It can be started ahead of time and answers a single request. */
export class ClaudeProcess {
  #child;
  #job = null;
  #failure = null;
  #apiError = '';
  #streamed = false;

  constructor(kind, { claudePath, model, workDir }) {
    this.#child = spawn(claudePath, cliArgs(kind, model), { cwd: workDir, env: childEnv(), stdio: ['pipe', 'pipe', 'ignore'] });
    /** Resolves when the process is gone (or never started). */
    this.closed = new Promise((resolve) => {
      this.#child.once('error', (error) => {
        this.#fail(['ENOENT', 'EACCES', 'ENOEXEC'].includes(error.code)
          ? new HostError('CLAUDE_NOT_FOUND', 'the Claude CLI could not be started')
          : new HostError('INTERNAL', 'the Claude CLI failed'));
        if (this.#child.pid === undefined) resolve();
      });
      this.#child.once('close', () => {
        this.#fail(new HostError('INTERNAL', 'the Claude CLI exited without an answer'));
        resolve();
      });
    });
    this.#child.stdin.on('error', () => {}); // the exit is reported by 'close'
    this.#readLines((line) => this.#onLine(line));
  }

  /** Sends the only request; `onText` gets streamed text. Rejects with a HostError. */
  run(content, onText) {
    return new Promise((resolve, reject) => {
      if (this.#failure) return reject(this.#failure);
      this.#job = { resolve, reject, onText };
      this.#child.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n');
    });
  }

  kill() {
    if (this.#child.pid === undefined || this.#child.exitCode !== null || this.#child.signalCode !== null) return;
    this.#child.kill('SIGTERM');
    this.#afterGrace(KILL_GRACE_MS, () => this.#child.kill('SIGKILL'));
  }

  /** Runs `action` after `ms`, unless the process is gone by then. */
  #afterGrace(ms, action) {
    const timer = setTimeout(action, ms);
    this.closed.then(() => clearTimeout(timer));
  }

  #readLines(onLine) {
    const decoder = new StringDecoder('utf8');
    let rest = '';
    this.#child.stdout.on('data', (chunk) => {
      const lines = (rest + decoder.write(chunk)).split('\n');
      rest = lines.pop();
      lines.forEach(onLine);
    });
  }

  #onLine(line) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    if (!this.#job) return;
    try {
      this.#onEvent(event);
    } catch (error) {
      this.#fail(error instanceof HostError ? error : new HostError('INTERNAL', 'the answer could not be read'));
    }
  }

  #onEvent(event) {
    if (event.type === 'stream_event' && event.event?.delta?.type === 'text_delta') {
      this.#streamed = true;
      this.#job.onText(event.event.delta.text);
    } else if (event.type === 'assistant' && event.error) {
      this.#apiError = String(event.error);
    } else if (event.type === 'result') {
      this.#onResult(event);
    }
  }

  #onResult(event) {
    if (event.is_error || this.#apiError) throw apiFailure(this.#apiError, event);
    if (event.stop_reason && event.stop_reason !== 'end_turn') throw new HostError('BAD_OUTPUT', 'the answer is incomplete');
    if (!this.#streamed) this.#job.onText(String(event.result ?? ''));
    const { resolve } = this.#job;
    this.#job = null;
    this.#afterGrace(EXIT_GRACE_MS, () => this.kill()); // normally it exits by itself now
    resolve();
  }

  #fail(error) {
    this.#failure ??= error;
    this.#job?.reject(error);
    this.#job = null;
  }
}

function apiFailure(kind, { api_error_status: status, result = '' }) {
  if (/auth/.test(kind) || status === 401 || /not logged in|\/login/i.test(result)) {
    return new HostError('NOT_LOGGED_IN', 'the Claude CLI is not logged in');
  }
  if (/rate_limit|overloaded/.test(kind) || status === 429 || status === 529) {
    return new HostError('RATE_LIMITED', 'the Claude usage limit is reached or the service is busy');
  }
  return new HostError('INTERNAL', `the Claude CLI reported an error${status ? ` (${status})` : ''}`);
}
