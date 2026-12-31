// Stand-in for the Claude CLI. A "FAKE:<mode>" marker in the page text selects the behaviour.
import { appendFileSync } from 'node:fs';

const [, , logFile, ...args] = process.argv;
const log = (entry) => appendFileSync(logFile, JSON.stringify({ pid: process.pid, ...entry }) + '\n');
const out = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');
const delta = (text) => out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
const result = (extra = {}) => out({ type: 'result', subtype: 'success', is_error: false, stop_reason: 'end_turn', ...extra });
const answer = (chunks) => { chunks.forEach(delta); result({ result: chunks.join('') }); };
const apiError = (kind, status, text) => {
  out({ type: 'assistant', error: kind, message: { model: '<synthetic>', content: [{ type: 'text', text }] } });
  result({ is_error: true, api_error_status: status, result: text });
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

log({ event: 'start', args, cwd: process.cwd(), env: process.env });
process.on('SIGTERM', () => { log({ event: 'sigterm' }); process.exit(143); });

let input = '';
for await (const chunk of process.stdin) input += chunk;
const lines = input.split('\n').filter(Boolean);
if (lines.length === 0) process.exit(0);
const content = JSON.parse(lines[0]).message.content;
log({ event: 'request', count: lines.length, content });

const mode = /FAKE:([a-z-]+)/.exec(content)?.[1] ?? 'ok';
const data = JSON.parse(content.slice(content.indexOf('\n') + 1));
const isBatch = args[args.indexOf('--system-prompt') + 1].includes('segments');
const echo = () => data.segments.map(([n, ...parts]) => JSON.stringify([n, ...parts.map((p) => `T(${p})`)]));

const header = `en>${/target = ([\w-]+) \(/.exec(content)?.[1] ?? 'es'}`;

switch (mode) {
  case 'hang': await sleep(60_000); break;
  case 'slow': await sleep(300); answer(isBatch ? [echo().join('\n')] : ['en>es\n', 'ok']); break;
  case 'late': await sleep(1200); delta(`${header}\nHalf`); await sleep(500); delta(' done'); result({ result: `${header}\nHalf done` }); break;
  case 'forced': answer([`${header}\nC(${header})`]); break;
  case 'split': answer(['e', 'n>', 'e', 's', '\nBuenos', ' días', ' amigos\n']); break;
  case 'partial-then-hang': delta('en>es\nBuenos'); await sleep(60_000); break;
  case 'fence': answer(isBatch ? ['```json\n', echo().join('\n'), '\n```'] : ['```', '\nen>es\nBuenos días\n``', '`\n']); break;
  case 'noheader': answer(['Hola, aquí está la traducción\nabc']); break;
  case 'wrongtarget': answer(['es>es\nBuenos días']); break;
  case 'from-es': answer(['es>en\nHello']); break;
  case 'empty': answer(['en>es\n']); break;
  case 'truncated': delta('en>es\nBuenos'); result({ stop_reason: 'max_tokens' }); break;
  case 'nodelta': result({ result: 'en>es\nBuenos días' }); break;
  case 'badcount': answer([`${echo()[0]}\n[2,"only one"]\n[3,"x",5]\n[99,"unknown"]`]); break;
  case 'wholearray': answer([JSON.stringify(data.segments, null, 2)]); break;
  case 'garbage': answer(['I cannot do that']); break;
  case 'auth': apiError('authentication_failed', null, 'Not logged in · Please run /login'); break;
  case 'rate': apiError('rate_limit', 429, "You've hit your limit"); break;
  case 'server': apiError('server_error', 500, 'API Error 500'); break;
  case 'crash': process.exit(3); break;
  case 'huge': answer(['en>es\n' + 'x'.repeat(1_100_000)]); break;
  default: answer(isBatch ? [echo().join('\n')] : ['en>es\n', 'Buenos ', 'días']);
}
