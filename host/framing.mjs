import { endianness } from 'node:os';

/** Chrome drops the connection when a host message reaches 1 MB. */
export const MAX_OUTGOING_BYTES = 1024 * 1024;
/** Far above any valid request (see LIMITS in protocol.mjs). */
export const MAX_INCOMING_BYTES = 4 * 1024 * 1024;

const LITTLE = endianness() === 'LE';

export class FrameTooLargeError extends Error {}

export function encodeFrame(message) {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  if (body.length >= MAX_OUTGOING_BYTES) throw new FrameTooLargeError('outgoing message is too large');
  const header = Buffer.alloc(4);
  if (LITTLE) header.writeUInt32LE(body.length);
  else header.writeUInt32BE(body.length);
  return Buffer.concat([header, body]);
}

export class FrameDecoder {
  #buffer = Buffer.alloc(0);

  /** Returns the messages completed by this chunk; a body that is not JSON is `undefined`. */
  push(chunk) {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    const messages = [];
    while (this.#buffer.length >= 4) {
      const length = LITTLE ? this.#buffer.readUInt32LE(0) : this.#buffer.readUInt32BE(0);
      if (length > MAX_INCOMING_BYTES) throw new FrameTooLargeError('incoming message is too large');
      if (this.#buffer.length < 4 + length) break;
      messages.push(parse(this.#buffer.toString('utf8', 4, 4 + length)));
      this.#buffer = this.#buffer.subarray(4 + length);
    }
    return messages;
  }
}

function parse(body) {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}
