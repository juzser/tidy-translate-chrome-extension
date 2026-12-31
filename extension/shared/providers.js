/**
 * The AI services the user can choose from, in the order of the options page. `via: 'host'`: a
 * CLI on this computer, started by the native host as `host`. `via: 'api'`: called by the service
 * worker with the user's key; how to talk to it is in worker/providers/. `name` is what a sentence
 * needs ("Translate with Claude"), `title` tells two ways to the same service apart.
 */
export const PROVIDERS = [
  { id: 'claude-cli', name: 'Claude', title: 'Claude (CLI)', company: 'Anthropic', via: 'host', host: 'claude' },
  { id: 'claude-api', name: 'Claude', title: 'Claude (API key)', company: 'Anthropic', via: 'api', keyUrl: 'https://platform.claude.com/settings/keys' },
  { id: 'gpt-cli', name: 'GPT', title: 'GPT (Codex CLI)', company: 'OpenAI', via: 'host', host: 'gpt' },
  { id: 'gpt-api', name: 'GPT', title: 'GPT (API key)', company: 'OpenAI', via: 'api', keyUrl: 'https://platform.openai.com/api-keys', keyNote: 'similarKeys' },
  { id: 'gemini-api', name: 'Gemini', title: 'Gemini (API key)', company: 'Google', via: 'api', keyUrl: 'https://aistudio.google.com/api-keys', note: 'geminiNote' },
  {
    id: 'deepseek-api', name: 'DeepSeek', title: 'DeepSeek (API key)', company: 'DeepSeek', via: 'api', keyUrl: 'https://platform.deepseek.com/api_keys', keyNote: 'similarKeys',
    policyUrl: 'https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html',
  },
];

export const providerOf = (id) => PROVIDERS.find((provider) => provider.id === id);
