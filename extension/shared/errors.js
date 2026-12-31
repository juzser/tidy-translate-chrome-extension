/** A failure with a code the UI can explain. It never carries page text, the key or a service's own message. */
export class TranslateError extends Error {
  constructor(code, { retryAfterMs } = {}) {
    super(code);
    this.name = 'TranslateError';
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

export const toErrorReply = (error) => (error instanceof TranslateError
  ? { code: error.code, ...(error.retryAfterMs ? { retryAfterMs: error.retryAfterMs } : {}) }
  : { code: 'INTERNAL' });
