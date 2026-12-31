// Fails when something that looks like a real credential is in the project.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SKIPPED = new Set(['.git', 'node_modules']);
const SECRETS = {
  'Google API key': /AIza[\w-]{35}(?![\w-])/,
  'Anthropic key': /sk-ant-[\w-]{20,}/,
  // OpenAI and DeepSeek; neither publishes the exact format.
  'other sk- key': /(?<![\w-])sk-(?!ant-)(?:[a-z]+-)?[A-Za-z0-9_-]{24,}/,
  'Google auth key': /(?<![\w-])AQ\.[\w-]{30,}/,
  'private key': /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
};

const findSecrets = (text) => Object.keys(SECRETS).filter((name) => SECRETS[name].test(text));

function* filesIn(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIPPED.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* filesIn(path);
    else if (entry.isFile()) yield path;
  }
}

test('the check recognises a key of the real length', () => {
  assert.deepEqual(findSecrets(`key = "AIza${'a'.repeat(35)}"`), ['Google API key']);
  assert.deepEqual(findSecrets(`sk-ant-api03-${'a'.repeat(40)}`), ['Anthropic key']);
  for (const start of ['sk-proj-', 'sk-', 'sk-svcacct-']) assert.deepEqual(findSecrets(`key: ${start}${'a1'.repeat(20)}`), ['other sk- key'], start);
  assert.deepEqual(findSecrets(`AQ.${'a'.repeat(40)}`), ['Google auth key']);
  assert.deepEqual(findSecrets('AIzaGoodKey_123 sk-ant-Mock_123 sk-Mock_1234'), []);
});

test('no credentials in the project files', () => {
  // Only names are reported, so that the test output does not repeat a secret.
  const found = [...filesIn(ROOT)].flatMap((path) => findSecrets(readFileSync(path, 'latin1')).map((name) => `${path}: ${name}`));
  assert.deepEqual(found, []);
});
