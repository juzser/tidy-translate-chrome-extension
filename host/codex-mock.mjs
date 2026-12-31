// A model service on this computer that Codex is pointed at during its safety check. It speaks
// as much of the Responses API as Codex needs, over WebSocket and plain HTTP, records every
// request, and answers with whatever `next(request)` returns: a list of output items.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import * as zlib from 'node:zlib';

const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function frame(text) {
  const data = Buffer.from(text);
  const head = data.length < 126 ? Buffer.from([0x81, data.length]) : Buffer.alloc(data.length < 65536 ? 4 : 10);
  if (data.length >= 126) {
    head[0] = 0x81;
    head[1] = data.length < 65536 ? 126 : 127;
    if (data.length < 65536) head.writeUInt16BE(data.length, 2);
    else head.writeBigUInt64BE(BigInt(data.length), 2);
  }
  return Buffer.concat([head, data]);
}

/** Calls `onText` for each whole message; clients mask their frames and may split messages. */
function readFrames(socket, onText) {
  let buffer = Buffer.alloc(0);
  let parts = [];
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 2) return;
      let [length, at] = [buffer[1] & 127, 2];
      if (length > 125) {
        const size = length === 126 ? 2 : 8;
        if (buffer.length < 2 + size) return;
        length = size === 2 ? buffer.readUInt16BE(2) : Number(buffer.readBigUInt64BE(2));
        at += size;
      }
      if (buffer.length < at + 4 + length) return;
      const mask = buffer.subarray(at, at + 4);
      const data = Buffer.from(buffer.subarray(at + 4, at + 4 + length)).map((byte, i) => byte ^ mask[i % 4]);
      const [isLast, kind] = [buffer[0] & 0x80, buffer[0] & 15];
      buffer = buffer.subarray(at + 4 + length);
      if (kind === 8) return void socket.end();
      if (kind > 2) continue; // ping and pong
      parts.push(data);
      if (!isLast) continue;
      onText(Buffer.concat(parts).toString());
      parts = [];
    }
  });
}

let count = 0;

function eventsFor(items) {
  const id = `resp_${++count}`;
  return [
    { type: 'response.created', response: { id } },
    ...items.flatMap((item, index) => [
      { type: 'response.output_item.added', output_index: index, item },
      ...(item.type === 'message' ? [{ type: 'response.output_text.delta', item_id: item.id, output_index: index, content_index: 0, delta: item.content[0].text }] : []),
      { type: 'response.output_item.done', output_index: index, item },
    ]),
    { type: 'response.completed', response: { id, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } },
  ];
}

export const canReadHttp = typeof zlib.zstdDecompressSync === 'function';

/** `transport`: 'websocket' or 'http'. Returns `{ port, requests, unexpected, close }`; `unexpected` lists every other address that was asked for. */
export async function startMock({ transport, next }) {
  const [requests, unexpected, sockets] = [[], [], new Set()];
  const answer = (request) => {
    requests.push(request);
    return eventsFor(request.generate === false ? [] : next(request));
  };
  const server = createServer(async (request, response) => {
    try {
      const parts = [];
      for await (const part of request) parts.push(part);
      if (request.method === 'POST' && request.url === '/v1/responses') {
        const body = Buffer.concat(parts);
        const events = answer(JSON.parse(request.headers['content-encoding'] === 'zstd' ? zlib.zstdDecompressSync(body) : body));
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        return void response.end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
      }
      if (!request.url.startsWith('/v1/') && !request.url.startsWith('/backend-api/')) unexpected.push(`${request.method} ${request.url}`);
    } catch {
      unexpected.push('unreadable request');
    }
    response.writeHead(404, { 'Content-Type': 'application/json' }).end('{}');
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket)).on('error', () => {});
  });
  server.on('upgrade', (request, socket) => {
    // 426 makes Codex use HTTP at once instead of trying again.
    if (transport !== 'websocket' || request.url !== '/v1/responses') return void socket.end('HTTP/1.1 426 Upgrade Required\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    const accept = createHash('sha1').update(request.headers['sec-websocket-key'] + WEBSOCKET_GUID).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    readFrames(socket, (text) => {
      try {
        for (const event of answer(JSON.parse(text))) socket.write(frame(JSON.stringify(event)));
      } catch {
        unexpected.push('unreadable request');
        socket.destroy();
      }
    });
  });
  server.on('connect', (request, socket) => {
    unexpected.push(`CONNECT ${request.url}`); // everything for other computers comes here, because the check sets a proxy
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  await new Promise((resolve, reject) => { server.once('error', reject).listen(0, '127.0.0.1', resolve); });
  return {
    port: server.address().port, requests, unexpected,
    close: () => new Promise((resolve) => { server.close(resolve); sockets.forEach((socket) => socket.destroy()); }),
  };
}
