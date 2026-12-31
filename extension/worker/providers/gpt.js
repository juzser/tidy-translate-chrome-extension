// The OpenAI Responses API. Read on 2026-12-31: developers.openai.com, "Error codes", "Streaming
// API responses", the event reference and the page of the model.
const NO_CREDIT = ['credit_balance_exhausted', 'insufficient_quota', 'organization_spend_limit_exceeded', 'project_spend_limit_exceeded',
  'api_key_spend_limit_exceeded', 'organization_usage_limit_exceeded'];

const codeOf = (error) => (NO_CREDIT.includes(error?.code) || error?.type === 'insufficient_quota' ? 'AI_NO_CREDIT'
  : { rate_limit_exceeded: 'AI_RATE_LIMITED', slow_down: 'AI_RATE_LIMITED', invalid_prompt: 'AI_REFUSED', misalignment_policy_violation: 'AI_REFUSED' }[error?.code]);

export const gpt = {
  url: 'https://api.openai.com/v1/responses',
  model: 'gpt-6-luna',

  headers: (key) => ({ Authorization: `Bearer ${key}` }),

  // `store: false`: otherwise OpenAI keeps the answer for at least 30 days.
  body: ({ system, content, maxTokens }) => ({
    model: gpt.model, max_output_tokens: maxTokens, stream: true, store: false,
    reasoning: { effort: 'none' }, instructions: system, input: content,
  }),

  read(event) {
    const { response } = event;
    const usage = { input: response?.usage?.input_tokens, output: response?.usage?.output_tokens };
    switch (event.type) {
      case 'response.output_text.delta':
        return { text: event.delta };
      case 'response.refusal.delta':
        return { error: 'AI_REFUSED' };
      case 'response.completed':
        return { usage, done: true };
      case 'response.incomplete':
        return { usage, error: response?.incomplete_details?.reason === 'content_filter' ? 'AI_REFUSED' : 'AI_BAD_OUTPUT' };
      case 'response.failed':
        return { usage, error: codeOf(response?.error) ?? 'AI_SERVICE' };
      case 'error':
        return { error: codeOf(event.error ?? event) ?? 'AI_SERVICE' };
      default:
        return {};
    }
  },

  errorCode: (status, { error } = {}) => codeOf(error),
};
