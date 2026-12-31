// Translates with the Codex CLI and the user's ChatGPT plan. One `codex app-server` with a home of
// its own does all requests, each in a new thread that is not saved. Nothing is sent before
// this very version of Codex has passed codex-check.mjs.
import { execFileSync } from 'node:child_process';
import { accessSync, closeSync, constants, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { checkCodex, checkVersion } from './codex-check.mjs';
import { CATALOG, CODEX_MODEL, TURN_TEXT, codexArgs, injectedItem, threadParams } from './codex-config.mjs';
import { CodexRpc, codexEnv } from './codex-rpc.mjs';
import { HostError, SYSTEM_PROMPTS } from './protocol.mjs';

/** Everything of ours for Codex. `home` is Codex's own folder: it keeps its login there, which we never open. */
export function codexPaths(dir) {
  return { dir, home: join(dir, 'home'), user: join(dir, 'user'), cwd: join(dir, 'empty'), catalog: join(dir, 'catalog.json'), where: join(dir, 'codex.json'), checked: join(dir, 'check.json') };
}

export function makeCodexFolders(paths) {
  for (const dir of [paths.dir, paths.home, paths.user, paths.cwd]) mkdirSync(dir, { recursive: true, mode: 0o700 });
}

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
};

/** npm installs a launcher for Node, and the native program in a package for the platform. Returns that program, or null for another kind of file. */
function nativeOf(launcher) {
  const about = readJson(join(dirname(launcher), '..', 'package.json'));
  if (about?.name !== '@openai/codex') return null;
  let root = join(dirname(launcher), '..');
  try {
    root = dirname(createRequire(launcher).resolve(`@openai/codex-${process.platform}-${process.arch}/package.json`));
  } catch { /* older versions carry it themselves */ }
  const vendor = join(root, 'vendor');
  const [target, ...others] = readdirSync(vendor).filter((name) => !name.startsWith('.'));
  if (!target || others.length > 0) throw new Error('unknown layout');
  return { path: realpathSync(join(vendor, target, 'bin', 'codex')), version: `${about.version} ${readJson(join(root, 'package.json'))?.version}` };
}

function isScript(path) {
  const start = Buffer.alloc(2);
  const file = openSync(path, 'r');
  readSync(file, start, 0, 2, 0);
  closeSync(file);
  return start.toString() === '#!';
}

/**
 * The program that is really run, and what tells it apart from every other version. A launcher from npm is
 * left out: it stays the same when an update replaces the native program. What any other script starts is
 * unknown (`isScript`), so it is checked at every start.
 */
export function codexProgram(path) {
  try {
    const real = realpathSync(path);
    const native = nativeOf(real);
    const program = native?.path ?? real;
    accessSync(program, constants.X_OK);
    const { size, mtimeMs, ctimeMs } = statSync(program);
    return { path: program, size, mtimeMs, ctimeMs, version: native?.version ?? null, isScript: !native && isScript(program) };
  } catch {
    throw new HostError('CODEX_NOT_FOUND', 'the Codex CLI was not found');
  }
}

const LIMITS = /^(?:usageLimitExceeded|rateLimitExceeded|sessionBudgetExceeded|serverOverloaded|.*SpendLimitExceeded)$/;

function turnFailure(info) {
  const kind = typeof info === 'string' ? info : '';
  if (LIMITS.test(kind)) return new HostError('RATE_LIMITED', 'the ChatGPT usage limit is reached or the service is busy');
  if (kind === 'unauthorized') return new HostError('CODEX_NOT_LOGGED_IN', 'the Codex CLI is not logged in');
  return new HostError('INTERNAL', 'the Codex CLI reported an error');
}

export class Codex {
  #paths;
  #version;
  #check;
  #server = null; // Promise<{ rpc, turns, threads }>

  /** `check` is replaced in tests. */
  constructor({ dir, version, check = checkCodex }) {
    this.#paths = codexPaths(dir);
    this.#version = version;
    this.#check = check;
  }

  /** The program the installer or `codex-login` found. */
  get isInstalled() {
    try {
      return Boolean(this.#program());
    } catch {
      return false;
    }
  }

  #program() {
    return codexProgram(readJson(this.#paths.where)?.path);
  }

  /** Resolves once requests can be answered; rejects with the reason why they cannot. */
  async ready() {
    await this.#open();
  }

  /** Same shape as a ClaudeProcess: `run(content, onText)`, `kill()`. */
  job(kind) {
    const job = { stopped: false, stop: () => {} };
    return {
      run: (content, onText) => this.#translate(job, kind, content, onText),
      kill: () => {
        job.stopped = true;
        job.stop();
      },
    };
  }

  /** Starts a thread of each kind that is missing, which saves a second. */
  async warm() {
    const server = await this.#open();
    for (const kind of Object.keys(SYSTEM_PROMPTS)) {
      if (server.threads.has(kind)) continue;
      const thread = this.#startThread(server, kind);
      server.threads.set(kind, thread);
      thread.catch(() => server.threads.delete(kind));
    }
  }

  async stop() {
    const server = await this.#server?.catch(() => null);
    server?.rpc.kill();
    await server?.rpc.closed;
  }

  #open() {
    if (this.#server) return this.#server;
    const server = this.#start(() => { if (this.#server === server) this.#server = null; });
    this.#server = server;
    return server;
  }

  /** `onEnd`: it could not start, or its process is gone. */
  async #start(onEnd) {
    try {
      return await this.#connect(onEnd);
    } catch (error) {
      onEnd();
      throw error;
    }
  }

  async #connect(onEnd) {
    const binary = this.#program();
    makeCodexFolders(this.#paths);
    writeFileSync(this.#paths.catalog, JSON.stringify(CATALOG));
    await this.#requireChecked(binary);
    const turns = new Map(); // threadId -> { onText, resolve, reject, streamed }
    const { home, user, cwd, catalog } = this.#paths;
    const rpc = new CodexRpc({ codexPath: binary.path, args: codexArgs(catalog), cwd, env: codexEnv({ home, user }), onNotification: (method, params) => this.#onNotification(turns, method, params) });
    rpc.closed.then((error) => {
      onEnd();
      for (const { reject } of turns.values()) reject(error);
    });
    try {
      await rpc.open(this.#version);
      // Without a network this fails, and then the translation itself says so.
      const login = await rpc.request('account/read', { refreshToken: false }).catch((error) => { if (rpc.failure) throw error; });
      // A login with an API key would cost money for each use; this choice is for the plan.
      if (login && login.account?.type !== 'chatgpt') throw new HostError('CODEX_NOT_LOGGED_IN', 'the Codex CLI is not logged in with ChatGPT');
    } catch (error) {
      rpc.kill();
      await rpc.closed;
      throw error;
    }
    return { rpc, turns, threads: new Map() };
  }

  /** The result is kept for exactly this program with exactly these settings. */
  async #requireChecked(binary) {
    let version;
    try {
      version = execFileSync(binary.path, ['--version'], { encoding: 'utf8', timeout: 10_000, env: codexEnv(this.#paths), cwd: this.#paths.cwd, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      throw new HostError('CODEX_NOT_FOUND', 'the Codex CLI could not be started');
    }
    const subject = JSON.stringify([binary, version, checkVersion()]);
    const known = binary.isScript ? null : readJson(this.#paths.checked);
    let passed = known?.subject === subject && known.passed === true;
    if (!passed) {
      const reason = await this.#check({ codexPath: binary.path, catalogPath: this.#paths.catalog, version: this.#version, instructions: SYSTEM_PROMPTS.text });
      passed = reason === null && JSON.stringify(this.#program()) === JSON.stringify(binary);
      writeFileSync(this.#paths.checked, JSON.stringify({ subject, passed, reason }, null, 2) + '\n');
    }
    if (!passed) throw new HostError('CODEX_UNSAFE', 'this Codex version has not passed the safety check');
  }

  async #startThread({ rpc }, kind) {
    const { thread, model, instructionSources = [] } = await rpc.request('thread/start', threadParams(this.#paths.cwd, SYSTEM_PROMPTS[kind]));
    if (model !== CODEX_MODEL || instructionSources.length > 0) rpc.stop('Codex did not take the settings');
    return thread.id;
  }

  async #translate(job, kind, content, onText) {
    const server = await this.#open();
    const ahead = server.threads.get(kind) ?? this.#startThread(server, kind);
    server.threads.delete(kind);
    const threadId = await ahead;
    if (job.stopped) return;
    const { rpc, turns } = server;
    const done = new Promise((resolve, reject) => { turns.set(threadId, { onText, resolve, reject, streamed: new Set() }); });
    done.catch(() => {}); // it may fail before anyone waits for it
    let turnId;
    job.stop = () => {
      turns.get(threadId)?.resolve();
      if (turnId) rpc.request('turn/interrupt', { threadId, turnId }).catch(() => {});
    };
    try {
      await rpc.request('thread/inject_items', { threadId, items: [injectedItem(content)] });
      if (job.stopped) return;
      ({ turn: { id: turnId } } = await rpc.request('turn/start', { threadId, input: [{ type: 'text', text: TURN_TEXT, text_elements: [] }] }));
      if (job.stopped) job.stop();
      await done;
    } finally {
      turns.delete(threadId);
      rpc.request('thread/unsubscribe', { threadId }).catch(() => {});
    }
  }

  #onNotification(turns, method, params) {
    const turn = turns.get(params?.threadId);
    if (!turn) return;
    try {
      if (method === 'item/agentMessage/delta') {
        turn.streamed.add(params.itemId);
        turn.onText(String(params.delta));
      } else if (method === 'item/completed' && params.item.type === 'agentMessage' && !turn.streamed.has(params.item.id)) {
        turn.onText(String(params.item.text));
      } else if (method === 'turn/completed') {
        if (params.turn.status === 'completed') turn.resolve();
        else turn.reject(turnFailure(params.turn.error?.codexErrorInfo));
      }
    } catch (error) {
      turn.reject(error); // the answer is not in the expected form
    }
  }
}
