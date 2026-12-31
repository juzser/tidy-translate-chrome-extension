// The DeepSeek API. Read on 2026-12-31: api-docs.deepseek.com, "Create Chat Completion", "Error
// Codes", "Rate Limit" (keep-alive comments) and "JSON Output" (blank answers).
export const deepseek = {
  url: 'https://api.deepseek.com/chat/completions',
  model: 'deepseek-flash',

  headers: (key) => ({ Authorization: `Bearer ${key}` }),

  body: ({ system, content, maxTokens }) => ({
    model: deepseek.model, max_tokens: maxTokens, stream: true, stream_options: { include_usage: true },
    thinking: { type: 'disabled' }, messages: [{ role: 'system', content: system }, { role: 'user', content }],
  }),

  read(event) {
    if (event === '[DONE]') return { done: true };
    if (event.error) return { error: 'AI_SERVICE' };
    const [choice] = event.choices ?? [];
    const usage = event.usage ? { input: event.usage.prompt_tokens, output: event.usage.completion_tokens } : undefined;
    const reason = choice?.finish_reason;
    return {
      usage,
      text: choice?.delta?.content ?? undefined,
      error: !reason || reason === 'stop' ? undefined : { content_filter: 'AI_REFUSED', insufficient_system_resource: 'AI_SERVICE', aborted: 'AI_SERVICE' }[reason] ?? 'AI_BAD_OUTPUT',
    };
  },

  errorCode: () => undefined,
};
