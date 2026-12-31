// One `codex app-server` process: JSON messages, one per line.
import { spawn } from 'node:child_process';
import { dirname } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { HostError } from './protocol.mjs';

const KILL_GRACE_MS = 1000;
/** Page text only; anything else means that Codex did more than translate. */
const ALLOWED_ITEMS = ['userMessage', 'agentMessage', 'reasoning'];
const ACTIONS = /^(?:item\/(?:commandExecution|fileChange|mcpToolCall|autoApprovalReview|plan)|command|process|hook|mcpServer|windowsSandbox)\//;

// Codex and whatever it starts are a process group of their own, so that a launcher never leaves the real program
// behind. If this host is killed, Codex ends because its standard input closes.
const groups = new Set();
function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch { /* nobody is left */ }
}
process.on('exit', () => groups.forEach((pid) => signalGroup(pid, 'SIGKILL')));

export class CodexRpc {
  #child;
  #calls = new Map(); // id -> { resolve, reject }
  #nextId = 1;
  #onNotification;
  #allowed;
  #failure = null;

  /** `allowed`: item types that do not end the process, for the check. */
  constructor({ codexPath, args, cwd, env, onNotification = () => {}, allowed = ALLOWED_ITEMS }) {
    this.#onNotification = onNotification;
    this.#allowed = allowed;
    this.#child = spawn(codexPath, args, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'], detached: true });
    const { pid } = this.#child;
    if (pid !== undefined) groups.add(pid);
    this.#child.once('exit', () => {
      signalGroup(pid, 'SIGKILL'); // a child of it would keep the output open
      groups.delete(pid);
    });
    /** Resolves with the reason when the process is gone (or never started). */
    this.closed = new Promise((resolve) => {
      const end = (error) => {
        this.#fail(error);
        resolve(this.#failure);
      };
      this.#child.once('error', () => { if (this.#child.pid === undefined) end(new HostError('CODEX_NOT_FOUND', 'the Codex CLI could not be started')); });
      this.#child.once('close', () => end(new HostError('INTERNAL', 'the Codex CLI ended')));
    });
    this.#child.stdin.on('error', () => {}); // the exit is reported by 'close'
    const decoder = new StringDecoder('utf8');
    let rest = '';
    this.#child.stdout.on('data', (chunk) => {
      const lines = (rest + decoder.write(chunk)).split('\n');
      rest = lines.pop();
      for (const line of lines) if (line.trim() !== '') this.#onLine(line);
    });
  }

  get failure() {
    return this.#failure;
  }

  request(method, params) {
    return new Promise((resolve, reject) => {
      if (this.#failure) return reject(this.#failure);
      const id = this.#nextId++;
      this.#calls.set(id, { resolve, reject });
      this.#send({ id, method, params });
    });
  }

  /** The start of every connection. Any MCP server would be a tool, so none may be there. */
  async open(version) {
    await this.request('initialize', { clientInfo: { name: 'tidy_translate', title: null, version }, capabilities: { experimentalApi: true, requestAttestation: false } });
    this.#send({ method: 'initialized' });
    const { data } = await this.request('mcpServerStatus/list', {});
    if (!Array.isArray(data) || data.length > 0) this.stop('there is an MCP server');
  }

  /** Something happened that must never happen: nothing more is read, and every caller gets an error. */
  stop(message) {
    this.#fail(new HostError('CODEX_STOPPED', message));
    this.kill();
    throw this.#failure;
  }

  kill() {
    const { pid } = this.#child;
    if (!groups.has(pid)) return;
    signalGroup(pid, this.#failure?.code === 'CODEX_STOPPED' ? 'SIGKILL' : 'SIGTERM');
    const timer = setTimeout(() => groups.has(pid) && signalGroup(pid, 'SIGKILL'), KILL_GRACE_MS);
    this.closed.then(() => clearTimeout(timer));
  }

  #send(message) {
    this.#child.stdin.write(JSON.stringify(message) + '\n');
  }

  #fail(error) {
    this.#failure ??= error;
    for (const { reject } of this.#calls.values()) reject(this.#failure);
    this.#calls.clear();
  }

  #onLine(line) {
    if (this.#failure) return;
    try {
      this.#onMessage(JSON.parse(line));
    } catch {
      // Not readable, or stopped; both are in #failure.
      if (!this.#failure) this.#fail(new HostError('INTERNAL', 'the answer of the Codex CLI could not be read'));
      this.kill();
    }
  }

  #onMessage({ id, method, params, result, error }) {
    if (method === undefined) {
      const call = this.#calls.get(id);
      this.#calls.delete(id);
      if (error) call?.reject(new HostError('INTERNAL', 'the Codex CLI refused a request'));
      else call?.resolve(result);
      return;
    }
    if (id !== undefined) this.stop('Codex asked for something'); // an approval, an answer, a tool
    if (ACTIONS.test(method)) this.stop('Codex did something else than translate');
    const type = params?.item?.type;
    if (method.startsWith('item/') && type !== undefined && !this.#allowed.includes(type)) this.stop('Codex did something else than translate');
    this.#onNotification(method, params);
  }
}

/** Only what Codex needs; Node is there for a launcher that npm installed. No API key of the user can get in, so it cannot be used by mistake. */
export function codexEnv({ home, user }, extra = {}) {
  const env = { HOME: user, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, CODEX_HOME: home, ...extra };
  for (const key of ['LANG', 'TMPDIR', 'SSL_CERT_FILE', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy']) {
    if (env[key] === undefined && process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}
