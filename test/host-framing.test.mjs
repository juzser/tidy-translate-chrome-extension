import test from 'node:test';
import assert from 'node:assert/strict';
import { endianness } from 'node:os';
import { encodeFrame, FrameDecoder, FrameTooLargeError, MAX_OUTGOING_BYTES } from '../host/framing.mjs';

const messages = [{ id: 1, text: 'Buenos días 👋 世界' }, { id: 2, text: 'b' }];

test('a frame is a native-endian length followed by UTF-8 JSON', () => {
  const frame = encodeFrame({ a: 'é' });
  const length = endianness() === 'LE' ? frame.readUInt32LE(0) : frame.readUInt32BE(0);
  assert.equal(length, frame.length - 4);
  assert.equal(frame.subarray(4).toString('utf8'), '{"a":"é"}');
});

test('decodes frames delivered one byte at a time, including multibyte characters', () => {
  const decoder = new FrameDecoder();
  const bytes = Buffer.concat(messages.map(encodeFrame));
  const got = [];
  for (const byte of bytes) got.push(...decoder.push(Buffer.from([byte])));
  assert.deepEqual(got, messages);
});

test('decodes several frames joined in one chunk and keeps the incomplete rest', () => {
  const decoder = new FrameDecoder();
  const bytes = Buffer.concat(messages.map(encodeFrame));
  assert.deepEqual(decoder.push(bytes.subarray(0, bytes.length - 3)), [messages[0]]);
  assert.deepEqual(decoder.push(bytes.subarray(bytes.length - 3)), [messages[1]]);
});

test('invalid JSON becomes undefined and does not break the next frame', () => {
  const bad = Buffer.from('....{nope');
  bad.writeUInt32LE(5, 0);
  if (endianness() === 'BE') bad.writeUInt32BE(5, 0);
  assert.deepEqual(new FrameDecoder().push(Buffer.concat([bad, encodeFrame({ ok: 1 })])), [undefined, { ok: 1 }]);
});

test('an oversized incoming length is refused before its body arrives', () => {
  const header = Buffer.alloc(4, 0xff);
  assert.throws(() => new FrameDecoder().push(header), FrameTooLargeError);
});

test('an outgoing message of 1 MB or more is refused', () => {
  assert.throws(() => encodeFrame('x'.repeat(MAX_OUTGOING_BYTES)), FrameTooLargeError);
  assert.throws(() => encodeFrame('é'.repeat(MAX_OUTGOING_BYTES / 2)), FrameTooLargeError);
  assert.ok(encodeFrame('x'.repeat(MAX_OUTGOING_BYTES - 10)));
});
