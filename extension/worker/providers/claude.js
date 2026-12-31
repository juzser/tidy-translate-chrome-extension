// The Claude API. Read on 2026-12-31: platform.claude.com/docs, "Errors", "Streaming messages",
// "Authentication" (requests from a browser) and the model's migration guide.
const NO_CREDIT = ['enforced_spend_limit_reached'];

export const claude = {
  url: 'https://api.anthropic.com/v1/messages',
  model: 'claude-haiku-5-5',

  // Chrome adds an Origin header, and then the API wants the last one.
  headers: (key) => ({ 'x-api-key': key, 'anthropic-version': '2026-10-21', 'anthropic-dangerous-direct-browser-access': 'true' }),

  body: ({ system, content, maxTokens }) => ({
    model: claude.model, max_tokens: maxTokens, stream: true,
    thinking: { type: 'disabled' }, output_config: { effort: 'low' },
    system, messages: [{ role: 'user', content }],
  }),

  read(event) {
    switch (event.type) {
      case 'content_block_delta':
        return event.delta?.type === 'text_delta' ? { text: event.delta.text } : {};
      case 'message_start':
        return { usage: { input: event.message?.usage?.input_tokens } };
      case 'message_delta': {
        const usage = { output: event.usage?.output_tokens };
        const reason = event.delta?.stop_reason;
        if (!reason || reason === 'end_turn') return { usage };
        return { usage, error: reason === 'refusal' ? 'AI_REFUSED' : 'AI_BAD_OUTPUT' };
      }
      case 'message_stop':
        return { done: true };
      case 'error':
        return { error: { overloaded_error: 'AI_SERVICE', api_error: 'AI_SERVICE', timeout_error: 'AI_TIMEOUT', rate_limit_error: 'AI_RATE_LIMITED', billing_error: 'AI_NO_CREDIT' }[event.error?.type] ?? 'AI_SERVICE' };
      default:
        return {};
    }
  },

  /** Only what the status alone does not say. The message is never passed on. */
  errorCode(status, { error } = {}) {
    const message = String(error?.message ?? '');
    if (status === 401 && message.startsWith('CORS requests are not allowed')) return 'AI_BROWSER_BLOCKED';
    if (status === 429 && NO_CREDIT.includes(error?.details?.error_code)) return 'AI_NO_CREDIT';
    // The spend limit of a workspace is a plain 400; there is no code for it.
    if (status === 400 && /credit balance|usage limits|spend limit/i.test(message)) return 'AI_NO_CREDIT';
    return undefined;
  },
};
