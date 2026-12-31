// Entry point started by Chrome through the wrapper that install.mjs writes.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FrameDecoder, encodeFrame } from './framing.mjs';
import { HostServer } from './server.mjs';

const temporaryDir = process.env.CTE_WORK_DIR ? null : mkdtempSync(join(tmpdir(), 'chrome-translate-'));

const server = new HostServer({
  claudePath: process.env.CTE_CLAUDE || 'claude',
  model: process.env.CTE_MODEL || undefined,
  codexDir: process.env.CTE_CODEX_DIR,
  workDir: temporaryDir ?? process.env.CTE_WORK_DIR,
  send: (message) => process.stdout.write(encodeFrame(message)),
});

let stopping = false;
async function stop(code) {
  if (stopping) return;
  stopping = true;
  await server.shutdown();
  if (temporaryDir) rmSync(temporaryDir, { recursive: true, force: true });
  process.exit(code);
}

const decoder = new FrameDecoder();
process.stdin.on('data', (chunk) => {
  if (stopping) return;
  try {
    decoder.push(chunk).forEach((message) => server.handle(message));
  } catch {
    // The stream cannot be read any further. Exiting makes Chrome report a disconnect.
    process.stdout.write(encodeFrame({ id: null, type: 'error', code: 'BAD_REQUEST', message: 'the message is too large' }), () => stop(1));
  }
});
process.stdin.on('end', () => stop(0));
process.stdin.on('error', () => stop(1));
process.stdout.on('error', () => stop(1));
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => stop(0));
for (const event of ['uncaughtException', 'unhandledRejection']) {
  process.on(event, (error) => {
    console.error(`chrome-translate host: ${error?.name ?? 'error'} ${error?.code ?? ''}`); // no message: it could quote page text
    stop(1);
  });
}
