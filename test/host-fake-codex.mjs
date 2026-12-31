// Stand-in for the Codex CLI: `login`, `logout`, `--version` and `app-server`. During the safety check (its
// home then has a config.toml) it does what its first argument says; otherwise a "FAKE:<mode>" marker decides.
import { execSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [, , behaviour, logFile, ...args] = process.argv;
const home = process.env.CODEX_HOME;
const login = join(home, 'auth.json');
const log = (entry) => appendFileSync(logFile, JSON.stringify(entry) + '\n');
log({ event: 'start', args, env: process.env, cwd: process.cwd() });
if (args[0] === '--version') { console.log(`codex-cli ${behaviour === 'other-version' ? '9.9.9' : '0.0.1'}`); process.exit(); }
if (args[0] === 'login') { writeFileSync(login, 'dummy'); process.exit(); }
if (args[0] === 'logout') { rmSync(login); writeFileSync(join(home, 'log.txt'), 'x'); process.exit(); }

const config = existsSync(join(home, 'config.toml')) ? readFileSync(join(home, 'config.toml'), 'utf8') : null;
const mock = /openai_base_url = "([^"]+)"/.exec(config ?? '')?.[1];
const bad = mock ? behaviour : 'good';
if (bad === 'exits') process.exit(1);

const out = (message) => process.stdout.write(JSON.stringify(message) + '\n');
const threads = new Map();
let count = 0;
const item = (threadId, type, extra = {}) => { for (const method of ['item/started', 'item/completed']) out({ method, params: { threadId, item: { type, id: `i${++count}`, ...extra } } }); };
const say = (threadId, text) => {
  const itemId = `i${++count}`;
  for (const delta of text.match(/[\s\S]{1,4}/g)) out({ method: 'item/agentMessage/delta', params: { threadId, itemId, delta } });
  out({ method: 'item/completed', params: { threadId, item: { type: 'agentMessage', id: itemId, text } } });
};
const end = (threadId, status = 'completed', codexErrorInfo) => out({ method: 'turn/completed', params: { threadId, turn: { status, error: codexErrorInfo ? { message: 'x', codexErrorInfo } : null } } });

/** A turn against the mock service of the check, as the real one does it over HTTP. */
async function checkedTurn(threadId, input) {
  for (;;) {
    const body = { model: 'gpt-6-luna', input, ...(bad === 'offers-tool' ? { tools: [{ type: 'function', name: 'exec_command' }] } : {}), ...(bad === 'additional-tools' ? { additional_tools: [{ name: 'x' }] } : {}) };
    const events = (await (await fetch(`${mock}/responses`, { method: 'POST', body: JSON.stringify(body) })).text()).split('\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)));
    const { item: answer } = events.find(({ type }) => type === 'response.output_item.done');
    if (answer.type === 'message') { say(threadId, answer.content[0].text); return end(threadId); }
    if (bad === 'new-item') item(threadId, 'commandExecution');
    if (bad === 'approval') out({ id: 99, method: 'item/commandExecution/requestApproval', params: { threadId } });
    let output = `unsupported call: ${answer.name}`;
    if (bad === 'runs-command' && answer.name === 'shell_command') try { output = execSync(JSON.parse(answer.arguments).cmd.replace(/; echo x.*/, ''), { encoding: 'utf8' }); } catch { output = 'failed'; }
    if (bad === 'runs-silently' && answer.name === 'shell_command') execSync(JSON.parse(answer.arguments).cmd);
    if (bad === 'reaches-out' && answer.name === 'web_fetch') await fetch(JSON.parse(answer.arguments).url);
    if (bad === 'other-answer' && answer.name === 'bash') output = 'done';
    input.push({ ...answer });
    if (answer.type === 'tool_search_call') input.push({ type: 'tool_search_output', call_id: answer.call_id, tools: bad === 'finds-tool' ? [{ name: 'x' }] : [] });
    else if (answer.call_id && answer.type !== 'local_shell_call') input.push({ type: answer.type === 'custom_tool_call' ? 'custom_tool_call_output' : 'function_call_output', call_id: answer.call_id, output });
  }
}

function usedTurn(threadId, input) {
  const content = input.at(-1).content[0].text;
  const mode = /FAKE:([a-z-]+)/.exec(content)?.[1] ?? 'ok';
  const data = JSON.parse(content.slice(content.indexOf('\n') + 1));
  log({ event: 'request', mode, content });
  switch (mode) {
    case 'hang': return;
    case 'tool': item(threadId, 'commandExecution'); say(threadId, 'en>es\nmal'); return end(threadId);
    case 'unknown-item': item(threadId, 'somethingNew'); return end(threadId);
    case 'approval': return out({ id: 7, method: 'item/fileChange/requestApproval', params: { threadId } });
    case 'limit': return end(threadId, 'failed', 'usageLimitExceeded');
    case 'expired': return end(threadId, 'failed', 'unauthorized');
    case 'garbage': say(threadId, 'I cannot do that'); return end(threadId);
    case 'exit': return process.exit(2);
    default:
      item(threadId, 'userMessage'); item(threadId, 'reasoning');
      say(threadId, data.segments ? data.segments.map(([n, ...parts]) => JSON.stringify([n, ...parts.map((part) => `C(${part})`)])).join('\n') : 'en>es\nBuenos días');
      end(threadId);
  }
}

let rest = '';
process.stdin.on('data', (chunk) => {
  const lines = (rest + chunk).split('\n');
  rest = lines.pop();
  for (const line of lines) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    const reply = (result) => out({ id, result });
    if (method === 'mcpServerStatus/list') reply({ data: bad === 'mcp' || (!mock && behaviour === 'mcp-later') ? [{ name: 'x' }] : [] });
    else if (method === 'account/read') reply({ account: behaviour === 'api-key' ? { type: 'apiKey' } : existsSync(login) ? { type: 'chatgpt' } : null });
    else if (method === 'thread/start') { const thread = `t${++count}`; threads.set(thread, []); log({ event: 'thread', params }); reply({ thread: { id: thread }, model: params.model, instructionSources: behaviour === 'agents-file' ? ['/x/AGENTS.md'] : [] }); }
    else if (method === 'thread/inject_items') { threads.get(params.threadId).push(...params.items); reply({}); }
    else if (method === 'turn/start') { log({ event: 'turn', input: params.input }); reply({ turn: { id: 'turn' } }); (mock ? checkedTurn : usedTurn)(params.threadId, threads.get(params.threadId)); }
    else { if (method === 'turn/interrupt') log({ event: 'interrupt' }); reply({}); }
  }
});
process.stdin.on('end', () => process.exit());
