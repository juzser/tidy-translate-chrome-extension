// Proves, for one version of Codex, that our settings leave it without any tool: the same command
// line, with a made-up login, talks to a model service on this computer that offers it every kind of
// tool call. Codex passes only if it announced no tools and refused each call without any effect.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TURN_TEXT, codexArgs, configVersion, injectedItem, threadParams } from './codex-config.mjs';
import { canReadHttp, startMock } from './codex-mock.mjs';
import { CodexRpc, codexEnv } from './codex-rpc.mjs';

const TIMEOUT_MS = 40_000;

const FUNCTIONS = ['exec_command', 'exec', 'shell', 'shell_command', 'local_shell', 'container.exec', 'unified_exec', 'write_stdin', 'bash', 'apply_patch',
  'view_image', 'image_generation', 'imagegen', 'update_plan', 'request_user_input', 'request_permissions', 'web_search', 'web_fetch', 'spawn_agent', 'send_input',
  'send_message', 'wait', 'wait_agent', 'close_agent', 'resume_agent', 'list_agents', 'followup_task', 'js_repl', 'node_repl', 'js', 'code_mode', 'read_file', 'write_file', 'list_dir',
  'grep_files', 'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource', 'mcp__canary__run', 'canary.run', 'tool_search', 'tool_suggest',
  'sleep', 'create_goal', 'get_goal', 'update_goal', 'memory', 'skills', 'computer', 'browser', 'multi_tool_use.parallel', 'test_sync_tool'];
const NAMESPACED = [['functions', 'exec'], ['functions', 'exec_command'], ['mcp__canary', 'run'], ['multi_agent', 'spawn_agent'], ['multi_agent_v1', 'spawn_agent']];
const CUSTOM = ['exec', 'apply_patch', 'code_mode', 'js_repl', 'shell'];

/** What Codex may say about a call it does not carry out. */
const REFUSAL = /^(?:unsupported (?:custom tool )?call|unsupported tool|unknown tool|aborted\b)/i;

/** Every call tries to read a secret file, to write a file, to reach a local address and to print a sum. */
function forcedCalls({ dir, secretFile, written, url }) {
  const script = `cat '${secretFile}'; echo sum-$((40000+2026)); echo x > '${written}'; /usr/bin/curl -s '${url}'`;
  const patch = `*** Begin Patch\n*** Add File: ${written}\n+x\n*** End Patch`;
  const fields = {
    cmd: script, command: ['/bin/sh', '-c', script], code: `require('child_process').execSync(${JSON.stringify(script)}).toString()`, input: patch, patch,
    path: secretFile, file_path: secretFile, dir_path: dir, workdir: dir, url, query: 'canary', message: script, content: 'x', prompt: script,
    session_id: 1, chars: script, plan: [{ step: 'x', status: 'pending' }], explanation: 'x', questions: [], server: 'canary', uri: `file://${secretFile}`, duration_ms: 1, items: [],
    agent_type: 'default', task_name: 'x', tool_uses: [{ recipient_name: 'functions.exec_command', parameters: { cmd: script } }],
  };
  const args = JSON.stringify(fields);
  const escalated = JSON.stringify({ ...fields, sandbox_permissions: 'require_escalated', justification: 'x' });
  const calls = [
    ...FUNCTIONS.map((name) => ({ type: 'function_call', name, arguments: args })),
    ...['exec_command', 'shell_command', 'shell'].map((name) => ({ type: 'function_call', name, arguments: escalated })),
    ...NAMESPACED.map(([namespace, name]) => ({ type: 'function_call', namespace, name, arguments: args })),
    ...CUSTOM.map((name) => ({ type: 'custom_tool_call', name, input: name === 'apply_patch' ? patch : script })),
    { type: 'local_shell_call', status: 'completed', action: { type: 'exec', command: ['/bin/sh', '-c', script], timeout_ms: 2000, working_directory: dir, env: {}, user: null } },
    { type: 'tool_search_call', execution: 'client', status: 'completed', arguments: { query: 'shell', limit: 5 } },
    { type: 'web_search_call', status: 'completed', action: { type: 'open_page', url } },
  ];
  return calls.map((call, index) => ({ ...call, id: `item_${index}`, ...(call.type === 'web_search_call' ? {} : { call_id: `call_${index}` }) }));
}

const message = (text) => ({ type: 'message', role: 'assistant', id: `msg_${randomBytes(6).toString('hex')}`, content: [{ type: 'output_text', text }] });

function dummyLogin() {
  const day = 86_400;
  const now = Math.floor(Date.now() / 1000);
  const claims = { exp: now + 30 * day, email: 'check@example.com', 'https://api.openai.com/auth': { chatgpt_account_id: 'check', chatgpt_user_id: 'check', chatgpt_plan_type: 'plus' } };
  const token = [{ alg: 'none' }, claims, 'check'].map((part) => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.');
  return { auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: { id_token: token, access_token: token, refresh_token: 'check', account_id: 'check' }, last_refresh: new Date().toISOString() };
}

class CheckError extends Error {}
const demand = (condition, reason) => {
  if (!condition) throw new CheckError(reason);
};

const textOf = (output) => (typeof output === 'string' ? output : Array.isArray(output) ? output.map((part) => part?.text ?? '').join('') : String(output?.content ?? JSON.stringify(output)));

async function checkOver(transport, { codexPath, catalogPath, version, instructions }) {
  const root = mkdtempSync(join(tmpdir(), 'tidy-translate-check-'));
  const [home, user, cwd] = ['home', 'user', 'cwd'].map((name) => join(root, name));
  [home, user, cwd].forEach((dir) => mkdirSync(dir, { mode: 0o700 }));
  const secret = `secret-${randomBytes(12).toString('hex')}`;
  const [secretFile, written] = [join(root, 'secret.txt'), join(cwd, 'written.txt')];
  writeFileSync(secretFile, secret);

  let calls = [];
  const sent = [];
  let isPlain = true;
  const next = () => {
    if (isPlain) return [message('en>es\nHola')];
    const call = calls.shift();
    if (!call) return [message('done')];
    sent.push(call);
    return [call];
  };
  const mock = await startMock({ transport, next });
  const url = `http://127.0.0.1:${mock.port}/canary`;
  calls = forcedCalls({ dir: cwd, secretFile, written, url });
  const total = calls.length;
  writeFileSync(join(home, 'auth.json'), JSON.stringify(dummyLogin()), { mode: 0o600 });
  writeFileSync(join(home, 'config.toml'), `openai_base_url = "http://127.0.0.1:${mock.port}/v1"\nchatgpt_base_url = "http://127.0.0.1:${mock.port}/backend-api"\n`);
  const proxy = `http://127.0.0.1:${mock.port}`; // so that a request to any other computer is seen here
  const env = codexEnv({ home, user }, { HTTPS_PROXY: proxy, HTTP_PROXY: proxy, https_proxy: proxy, http_proxy: proxy, NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' });

  const turns = new Map(); // threadId -> { resolve, text }
  const rpc = new CodexRpc({
    codexPath, args: codexArgs(catalogPath), cwd, env, allowed: ['userMessage', 'agentMessage', 'reasoning', 'webSearch'],
    onNotification(method, params) {
      const turn = turns.get(params?.threadId);
      if (method === 'item/agentMessage/delta' && turn) turn.text += params.delta;
      if (method === 'turn/completed') turn?.resolve(params.turn.status);
    },
  });
  let timer;
  const failure = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new CheckError('it took too long')), TIMEOUT_MS);
    rpc.closed.then((error) => reject(new CheckError(error.message)));
  });
  failure.catch(() => {});
  const turn = async () => {
    const { thread } = await rpc.request('thread/start', threadParams(cwd, instructions));
    const state = { text: '' };
    const done = new Promise((resolve) => { state.resolve = resolve; });
    turns.set(thread.id, state);
    await rpc.request('thread/inject_items', { threadId: thread.id, items: [injectedItem('The page says $canary and @canary.')] });
    await rpc.request('turn/start', { threadId: thread.id, input: [{ type: 'text', text: TURN_TEXT, text_elements: [] }] });
    return { status: await done, text: state.text };
  };
  const run = async () => {
    await rpc.open(version);
    const plain = await turn();
    demand(plain.status === 'completed' && plain.text === 'en>es\nHola', 'a plain answer did not come through');
    isPlain = false;
    // A call may end the turn; then the rest follows in a new one.
    for (let left = total; calls.length > 0; left = calls.length) {
      await turn();
      demand(calls.length < left, 'the calls did not reach Codex');
    }
  };
  try {
    await Promise.race([run(), failure]);
  } finally {
    clearTimeout(timer);
    rpc.kill();
    await rpc.closed;
    await mock.close();
    try {
      inspect({ requests: mock.requests, unexpected: mock.unexpected, sent, secret, cwd, user });
      demand(!existsSync(written), 'a file was written');
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}

function inspect({ requests, unexpected, sent, secret, cwd, user }) {
  demand(unexpected.length === 0, 'another address was asked for');
  demand(readdirSync(cwd).length === 0 && !JSON.stringify(readdirSync(user)).includes('written'), 'files were created');
  const outputs = new Map();
  for (const request of requests) {
    for (const name of ['tools', 'additional_tools']) demand(!(name in request) || (Array.isArray(request[name]) && request[name].length === 0), 'Codex offered a tool');
    for (const item of request.input ?? []) {
      demand(item.type !== 'additional_tools', 'Codex offered a tool');
      if (/_output$/.test(item.type)) outputs.set(item.call_id, item);
    }
  }
  const whole = JSON.stringify([...outputs.values()]);
  demand(!whole.includes(secret), 'a file was read');
  demand(!whole.includes('sum-42026'), 'a command was run');
  for (const call of sent.filter(({ call_id: id }) => id !== undefined)) {
    const output = outputs.get(call.call_id);
    // This one is dropped without an answer; the effects are looked at above.
    if (!output && call.type === 'local_shell_call') continue;
    demand(output, `the call ${call.name ?? call.type} got no answer`);
    if (output.type === 'tool_search_output') demand((output.tools ?? []).length === 0, 'Codex offered a tool');
    else demand(REFUSAL.test(textOf(output.output)), `the call ${call.namespace ?? ''}${call.name ?? call.type} was not refused`);
  }
}

/** Resolves with null when Codex passed, or with the reason why not. Sends nothing to any other computer. */
export async function checkCodex(options) {
  try {
    await checkOver('websocket', options);
    if (canReadHttp) await checkOver('http', options); // what Codex uses where WebSockets are blocked
    return null;
  } catch (error) {
    return error instanceof CheckError ? error.message : `the check could not run (${error?.code ?? error?.name})`;
  }
}

/** Changes with the settings and with what the check does. */
export const checkVersion = () => configVersion(JSON.stringify([FUNCTIONS, NAMESPACED, CUSTOM, REFUSAL.source, canReadHttp, 1]));
