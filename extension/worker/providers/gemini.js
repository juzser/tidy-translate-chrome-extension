// The Gemini Interactions API. Read on 2026-12-31: aistudio.google.com/docs (moved from
// ai.google.dev), "Streaming", "Thinking", "API errors", "Troubleshooting" and the API reference.
export const gemini = {
  url: 'https://generativelanguage.googleapis.com/v1beta/interactions',
  model: 'gemini-3.5-flash-lite',

  headers: (key) => ({ 'x-goog-api-key': key, 'Api-Revision': '2026-05-20' }),

  // Thinking cannot be switched off for this model; `minimal` is the least. `store` is on unless it is refused.
  body: ({ system, content, maxTokens }) => ({
    model: gemini.model, stream: true, store: false, system_instruction: system, input: content,
    generation_config: { thinking_level: 'minimal', max_output_tokens: maxTokens },
  }),

  read(event) {
    switch (event.event_type) {
      case 'step.delta':
        return event.delta?.type === 'text' ? { text: event.delta.text } : {}; // the others are thoughts
      case 'interaction.completed': {
        const { status, usage } = event.interaction ?? {};
        const spent = { input: usage?.total_input_tokens, output: (usage?.total_output_tokens ?? 0) + (usage?.total_thought_tokens ?? 0) };
        if (status === 'completed') return { usage: spent, done: true };
        return { usage: spent, error: status === 'incomplete' ? 'AI_BAD_OUTPUT' : 'AI_SERVICE' };
      }
      case 'error':
        return { error: { rate_limit_exceeded: 'AI_RATE_LIMITED', quota_exceeded: 'AI_RATE_LIMITED', too_many_requests: 'AI_RATE_LIMITED', payment_required: 'AI_NO_CREDIT', deadline_exceeded: 'AI_TIMEOUT', authentication: 'AI_BAD_KEY' }[event.error?.code] ?? 'AI_SERVICE' };
      default:
        return {};
    }
  },

  /** One page of the docs says 401 for a wrong key, another one 400. */
  errorCode: (status, { error } = {}) => (status === 400 && /api key/i.test(String(error?.message ?? '')) ? 'AI_BAD_KEY' : undefined),
};
