import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HOST_NAME = 'com.chrome_translate_ext.host';

/** The extensions that may start the host. The first ID follows from `key` in extension/manifest.json; add the one of the Chrome Web Store here. */
export const EXTENSION_IDS = ['cpkbbbpegkoficdgjpidcoikgnbmbclc'];

/** Chrome's rule: the first 128 bits of the key's SHA-256, in hex, with 0-f written as a-p. */
export function extensionIdFromKey(key) {
  const hex = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
  return [...hex].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join('');
}

function defaultUserDataDir() {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome');
  if (process.platform === 'linux') return join(homedir(), '.config', 'google-chrome');
  throw new Error('only macOS and Linux are supported');
}

/** The modules the host needs to run. The installer copies them, so nothing depends on where it was started from. */
export const RUNTIME_FILES = ['main.mjs', 'server.mjs', 'claude.mjs', 'framing.mjs', 'languages.mjs', 'protocol.mjs',
  'codex.mjs', 'codex-config.mjs', 'codex-rpc.mjs', 'codex-check.mjs', 'codex-mock.mjs'];

/** Everything the installer creates. Chrome reads `<user data dir>/NativeMessagingHosts/*.json`. */
export function installPaths(userDataDir = defaultUserDataDir()) {
  const hosts = join(resolve(userDataDir), 'NativeMessagingHosts');
  const dir = join(hosts, HOST_NAME);
  return { manifest: join(hosts, `${HOST_NAME}.json`), dir, wrapper: join(dir, 'run.sh'), workDir: join(dir, 'work'), app: join(dir, 'app'), codex: join(dir, 'codex') };
}

/** Whether a module is the script Node was started with, also through a link. */
export const isMain = (url) => process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(url);
