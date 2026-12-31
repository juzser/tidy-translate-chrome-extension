// Stand-ins for the AI services, written from their documentation (see extension/worker/providers/).
// `answer(id, body, mode, translate)` returns `{ status, headers, chunks }`; the bytes are cut at awkward places.
const encoder = new TextEncoder();
const event = (data, name) => `${name ? `event: ${name}\n` : ''}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`;
const pieces = (text, size) => text.match(new RegExp(`[\\s\\S]{1,${size}}`, 'gu')) ?? [];

const promptOf = {
  'claude-api': ({ system, messages }) => [system, messages[0].content],
  'gpt-api': ({ instructions, input }) => [instructions, input],
  'gemini-api': ({ system_instruction: system, input }) => [system, input],
  'deepseek-api': ({ messages }) => messages.map(({ content }) => content),
};

const STREAMS = {
  'claude-api': (text, end) => [
    event({ type: 'message_start', message: { usage: { input_tokens: 20, output_tokens: 1 } } }, 'message_start'),
    event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, 'content_block_start'), event({ type: 'ping' }, 'ping'),
    ...pieces(text, 5).map((part) => event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: part } }, 'content_block_delta')),
    ...(end === 'overloadMid' ? [event({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, 'error')] : []),
    ...(end === 'cut' ? [] : [
      event({ type: 'message_delta', delta: { stop_reason: { length: 'max_tokens', refusal: 'refusal' }[end] ?? 'end_turn' }, usage: { output_tokens: 9 } }, 'message_delta'), event({ type: 'message_stop' }, 'message_stop'),
    ]),
  ],
  'gpt-api': (text, end) => [
    event({ type: 'response.created', response: { status: 'in_progress' }, sequence_number: 0 }, 'response.created'),
    ...(end === 'refusal' ? [event({ type: 'response.refusal.delta', delta: 'I cannot' }, 'response.refusal.delta')] : []),
    ...pieces(text, 4).map((delta) => event({ type: 'response.output_text.delta', delta, content_index: 0 }, 'response.output_text.delta')),
    ...(end === 'overloadMid' ? [event({ type: 'response.failed', response: { status: 'failed', error: { code: 'server_error', message: 'x' } } }, 'response.failed')] : []),
    ...(end === 'cut' ? [] : [end === 'length'
      ? event({ type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage: { input_tokens: 20, output_tokens: 9 } } }, 'response.incomplete')
      : event({ type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 20, output_tokens: 9 } } }, 'response.completed')]),
  ],
  'gemini-api': (text, end) => [
    event({ event_type: 'interaction.created', interaction: { status: 'in_progress' } }, 'interaction.created'),
    event({ event_type: 'step.start', index: 0, step: { type: 'thought' } }, 'step.start'), event({ event_type: 'step.delta', index: 0, delta: { type: 'thought_signature', signature: 'abc' } }, 'step.delta'),
    ...pieces(text, 6).map((part) => event({ event_type: 'step.delta', index: 1, delta: { type: 'text', text: part } }, 'step.delta')),
    ...(end === 'overloadMid' ? [event({ event_type: 'error', error: { code: 'service_unavailable', message: 'x' } }, 'error')] : []),
    ...(end === 'cut' ? [] : [event({ event_type: 'interaction.completed', interaction: { status: end === 'length' ? 'incomplete' : end === 'refusal' ? 'failed' : 'completed', usage: { total_input_tokens: 20, total_output_tokens: 9 } } }, 'interaction.completed'), event('[DONE]', 'done')]),
  ],
  'deepseek-api': (text, end) => [
    ': keep-alive\n\n', ': keep-alive\n\n', event({ choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] }),
    ...pieces(text, 3).flatMap((content, i) => [event({ choices: [{ index: 0, delta: { content }, finish_reason: null }] }), ...(i === 1 ? [': keep-alive\n\n'] : [])]),
    ...(end === 'cut' ? [] : [
      event({ choices: [{ index: 0, delta: { content: '' }, finish_reason: { length: 'length', refusal: 'content_filter', overloadMid: 'insufficient_system_resource' }[end] ?? 'stop' }] }),
      event({ choices: [], usage: { prompt_tokens: 20, completion_tokens: 9 } }), event('[DONE]'),
    ]),
  ],
};

/** `[status, body, headers?]` of the errors that come before a stream. */
const ERRORS = {
  'claude-api': {
    badKey: [401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }], noCredit: [402, { error: { type: 'billing_error', message: 'x' } }],
    rate: [429, { error: { type: 'rate_limit_error', message: 'x' } }, { 'retry-after': '7' }], overload: [529, { error: { type: 'overloaded_error', message: 'Overloaded' } }],
    spend: [429, { error: { type: 'rate_limit_error', details: { error_code: 'enforced_spend_limit_reached' } } }], cors: [401, { error: { type: 'authentication_error', message: 'CORS requests are not allowed for this Organization because of its settings' } }],
  },
  'gpt-api': {
    badKey: [401, { error: { code: 'invalid_api_key', message: 'Incorrect API key provided' } }], noCredit: [429, { error: { type: 'insufficient_quota', code: 'credit_balance_exhausted' } }],
    rate: [429, { error: { code: 'rate_limit_exceeded' } }, { 'retry-after': '7' }], overload: [503, { error: { code: 'server_is_overloaded' } }],
  },
  'gemini-api': {
    badKey: [401, { error: { code: 'authentication', message: 'API key not valid' } }], badKey400: [400, { error: { code: 'invalid_request', message: 'API key not valid. Please pass a valid API key.' } }],
    noCredit: [402, { error: { code: 'payment_required' } }], rate: [429, { error: { code: 'rate_limit_exceeded' } }], overload: [503, { error: { code: 'service_unavailable' } }],
  },
  'deepseek-api': {
    badKey: [401, { error: { message: 'Authentication Fails' } }], noCredit: [402, { error: { message: 'Insufficient Balance' } }],
    rate: [429, { error: { message: 'Rate limit reached' } }], overload: [503, 'Service overloaded'],
  },
};

const isBatch = (system) => system.includes('segments');

function reply(system, content, translate) {
  const [settings, json] = [content.slice(0, content.indexOf('\n')), JSON.parse(content.slice(content.indexOf('\n') + 1))];
  const named = (label) => new RegExp(`${label} = ([\\w-]+) \\(`).exec(settings)?.[1];
  if (isBatch(system)) return json.segments.map(([n, ...parts]) => JSON.stringify([n, ...parts.map((part) => (part.trim() ? translate(part, named('target')) : part))])).join('\n');
  const source = named('forced source') ?? 'en';
  const target = named('forced target') ?? (source === named('primary') ? named('secondary') : named('primary'));
  return `${source}>${target}\n${translate(json.text, target)}`;
}

export function answer(id, body, mode = 'ok', translate = (text) => `Añadió: ${text}`) {
  if (ERRORS[id][mode]) {
    const [status, error, headers = {}] = ERRORS[id][mode];
    return { status, headers, chunks: [encoder.encode(typeof error === 'string' ? error : JSON.stringify(error))] };
  }
  const [system, content] = promptOf[id](body);
  const text = mode === 'blank' ? '   \n ' : mode === 'garbage' ? 'I cannot do that' : mode === 'length' ? reply(system, content, translate).slice(0, -2) : reply(system, content, translate);
  const bytes = encoder.encode(STREAMS[id](text, mode).join('').replaceAll('\n', id === 'gemini-api' ? '\r\n' : '\n'));
  const chunks = [];
  for (let at = 0; at < bytes.length; at += 37) chunks.push(bytes.slice(at, at + 37)); // through characters, lines and JSON
  return { status: 200, headers: { 'content-type': 'text/event-stream' }, chunks };
}

export const AI_KEYS = { 'claude-api': 'sk-ant-Mock_1111', 'gpt-api': 'sk-proj-Mock_2222', 'gemini-api': 'AIzaMock_3333', 'deepseek-api': 'sk-Mock_4444' };
