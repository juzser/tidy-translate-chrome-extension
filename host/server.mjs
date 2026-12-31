import { accessSync, constants, mkdirSync, readFileSync } from 'node:fs';
import { ClaudeProcess, MODELS } from './claude.mjs';
import { Codex } from './codex.mjs';
import { FrameTooLargeError } from './framing.mjs';
import { HostError, TextOutput, buildContent, isId, parseBatchOutput, validateRequest } from './protocol.mjs';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const KINDS = ['text', 'batch'];

/** Answers requests with Claude CLI processes, keeping one of each kind started ahead of time, or with the Codex CLI. */
export class HostServer {
  #options;
  #jobs = new Map(); // id -> { request, process? }, in order of arrival
  #busy = 0;
  #idle = new Map(); // kind -> process
  #processes = new Set();
  #idleTimer;
  #codex;
  #stopped = false;

  constructor({ claudePath, workDir, codex, codexDir, send, model = MODELS[0], maxBusy = 4, requestTimeoutMs = 60_000, idleMs = 600_000 }) {
    if (!MODELS.includes(model)) throw new Error(`unknown model, use one of: ${MODELS.join(', ')}`);
    this.#options = { claudePath, workDir, send, model, maxBusy, requestTimeoutMs, idleMs };
    mkdirSync(workDir, { recursive: true, mode: 0o700 });
    this.#codex = codex ?? (codexDir ? new Codex({ dir: codexDir, version }) : null);
  }

  handle(message) {
    if (this.#stopped) return;
    try {
      const request = validateRequest(message);
      if (request.type === 'cancel') return this.#cancel(request.id);
      if (request.type === 'ping') this.#ping(request);
      else this.#enqueue(request);
      this.warm(request.provider);
    } catch (error) {
      this.#sendError(isId(message?.id) ? message.id : null, error);
    }
  }

  /** With `provider: 'gpt'` the answer waits until Codex has passed its check and says whether it is logged in. */
  async #ping({ id, provider }) {
    try {
      if (provider === 'gpt') await this.#requireCodex().ready();
      if (!this.#stopped) this.#send({ id, type: 'pong', version, claude: this.#hasClaude(), providers: { claude: this.#hasClaude(), gpt: Boolean(this.#codex?.isInstalled) } });
    } catch (error) {
      if (!this.#stopped) this.#sendError(id, error);
    }
  }

  #requireCodex() {
    if (!this.#codex) throw new HostError('CODEX_NOT_FOUND', 'the Codex CLI was not found');
    return this.#codex;
  }

  /** Starts what is missing for the provider in use and restarts the idle countdown. */
  warm(provider = 'claude') {
    if (this.#stopped) return;
    if (provider === 'gpt') this.#codex?.warm().catch(() => {}); // the request itself reports it
    else if (!this.#hasClaude()) return;
    else for (const kind of KINDS) if (!this.#idle.has(kind)) this.#idle.set(kind, this.#start(kind));
    clearTimeout(this.#idleTimer);
    this.#idleTimer = setTimeout(() => this.#stopIdle(), this.#options.idleMs);
  }

  /** Stops every process; resolves when all are gone. */
  async shutdown() {
    this.#stopped = true;
    clearTimeout(this.#idleTimer);
    this.#jobs.clear();
    const processes = [...this.#processes];
    processes.forEach((process) => process.kill());
    await Promise.all([this.#codex?.stop(), ...processes.map((process) => process.closed)]);
  }

  #hasClaude() {
    try {
      accessSync(this.#options.claudePath, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  #start(kind) {
    const process = new ClaudeProcess(kind, this.#options);
    this.#processes.add(process);
    process.closed.then(() => {
      this.#processes.delete(process);
      if (this.#idle.get(kind) === process) this.#idle.delete(kind);
    });
    return process;
  }

  #stopIdle() {
    for (const process of this.#idle.values()) process.kill();
    this.#idle.clear();
    if (this.#jobs.size === 0) this.#codex?.stop();
  }

  #enqueue(request) {
    if (this.#jobs.has(request.id)) throw new HostError('BAD_REQUEST', 'this id is still in use');
    this.#jobs.set(request.id, { request });
    this.#next();
  }

  #cancel(id) {
    const job = this.#jobs.get(id);
    this.#jobs.delete(id);
    job?.process?.kill();
  }

  #next() {
    while (!this.#stopped && this.#busy < this.#options.maxBusy) {
      const waiting = [...this.#jobs.values()].filter((job) => !job.process);
      const job = waiting.find(({ request }) => request.type === 'text') ?? waiting[0];
      if (!job) return;
      this.#run(job);
    }
  }

  async #run(job) {
    const { type, id, provider } = job.request;
    if (provider === 'gpt') job.process = this.#codex?.job(type) ?? { run: async () => this.#requireCodex(), kill() {} };
    else {
      job.process = this.#idle.get(type) ?? this.#start(type);
      this.#idle.delete(type);
    }
    this.#busy++;
    const isCurrent = () => this.#jobs.get(id) === job; // false once cancelled
    let timer;
    let isWorking = false;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new HostError('TIMEOUT', 'the translation took too long')), this.#options.requestTimeoutMs);
      });
      const reply = await Promise.race([this.#translate(job, isCurrent), timeout]);
      if (isCurrent()) this.#send({ id, type: 'done', ...reply });
      isWorking = true;
    } catch (error) {
      job.process.kill();
      if (error.code === 'NOT_LOGGED_IN') this.#stopIdle(); // they started without the login too
      if (isCurrent()) this.#sendError(id, error);
    } finally {
      clearTimeout(timer);
      if (isCurrent()) this.#jobs.delete(id);
      this.#busy--;
      this.#next();
      if (isWorking || provider !== 'gpt') this.warm(provider);
    }
  }

  async #translate({ request, process }, isCurrent) {
    if (request.type === 'text') {
      const output = new TextOutput(request, (text) => {
        if (isCurrent()) this.#send({ id: request.id, type: 'delta', text });
      });
      await process.run(buildContent(request), (chunk) => output.push(chunk));
      return output.end();
    }
    let output = '';
    await process.run(buildContent(request), (chunk) => { output += chunk; });
    return parseBatchOutput(output, request.segments);
  }

  #send(message) {
    try {
      this.#options.send(message);
    } catch (error) {
      if (error instanceof FrameTooLargeError) throw new HostError('BAD_OUTPUT', 'the answer is too large');
      throw error;
    }
  }

  #sendError(id, error) {
    const known = error instanceof HostError;
    this.#send({ id, type: 'error', code: known ? error.code : 'INTERNAL', message: known ? error.message : 'unexpected error in the host' });
  }
}
