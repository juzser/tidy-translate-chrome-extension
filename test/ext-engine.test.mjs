import assert from 'node:assert/strict';
import test from 'node:test';
import { Engines } from '../extension/worker/engine.js';
import { providerOf } from '../extension/shared/providers.js';
import { PageConsents, Settings } from '../extension/worker/store.js';
import { FakeStorage } from './ext-fakes.mjs';

function setup({ google, ai, key, states = {}, worked = [], secured } = {}) {
  const storage = new FakeStorage();
  const settings = new Settings(storage, secured, 'es');
  storage.data = { ...(google ? { googleKey: 'AIzaMock_123' } : {}), ...(ai ? { settings: { aiProvider: ai } } : {}), ...(key ? { [`key:${key}`]: 'Mock_Key_123' } : {}) };
  const hostState = { get: async (host) => states[host] ?? null, hasWorked: async (host) => worked.includes(host) || states[host] === 'OK' };
  return new Engines({ settings, hostState });
}
const GOOGLE = { engine: 'google' };
const by = (provider) => ({ engine: 'ai', provider });

test('Google when there is a key, whatever the AI is', async () => {
  for (const options of [{}, { ai: 'gpt-api', key: 'gpt-api' }, { states: { claude: 'OK' } }]) assert.deepEqual(await setup({ google: true, ...options }).first(), GOOGLE);
});

test('without a Google key the active AI, if it is set up', async () => {
  assert.deepEqual(await setup({ states: { claude: 'OK' } }).first(), by('claude-cli'));
  assert.deepEqual(await setup({ states: { claude: 'HOST_OUTDATED' } }).first(), by('claude-cli'));
  assert.deepEqual(await setup({ ai: 'gpt-api', key: 'gpt-api' }).first(), by('gpt-api'));
  assert.deepEqual(await setup({ ai: 'gpt-cli', states: { gpt: 'OK' } }).first(), by('gpt-cli'));
});

test('a connection of an earlier version still works, for both CLIs, until the user updates it', async () => {
  const engines = setup({ ai: 'gpt-cli', states: { gpt: 'HOST_OUTDATED', claude: 'HOST_OUTDATED' } });
  for (const id of ['gpt-cli', 'claude-cli']) assert.equal(await engines.isSetUp(providerOf(id)), true, id);
});

test('nothing on a fresh installation, also after a look for a connection that was never there', async () => {
  for (const state of [undefined, 'HOST_MISSING', 'HOST_FORBIDDEN']) assert.equal(await setup({ states: { claude: state } }).first(), null, state);
  assert.equal(await setup({ key: 'gpt-api' }).first(), null, 'a key alone does not switch a provider on');
});

test('an AI that worked or was chosen, and is broken now, stays the one, so that its own error is shown', async () => {
  assert.deepEqual(await setup({ states: { claude: 'HOST_MISSING' }, worked: ['claude'] }).first(), by('claude-cli'));
  assert.deepEqual(await setup({ states: { claude: 'CLAUDE_NOT_LOGGED_IN' } }).first(), by('claude-cli'));
  assert.deepEqual(await setup({ ai: 'gemini-api' }).first(), by('gemini-api'), 'its key was deleted');
  assert.deepEqual(await setup({ ai: 'gpt-cli', states: { gpt: 'HOST_MISSING' } }).first(), by('gpt-cli'));
});

test('storage that cannot be protected is a problem to show, not a reason for the AI', async () => {
  const engines = setup({ google: true, states: { claude: 'OK' }, secured: Promise.reject(new Error('x')) });
  assert.deepEqual(await engines.first(), GOOGLE);
});

test('whole pages: a yes counts for one provider and is remembered', async () => {
  const storage = new FakeStorage();
  await new PageConsents(storage).add('gpt-api');
  const consents = new PageConsents(storage);
  assert.deepEqual([await consents.has('gpt-api'), await consents.has('claude-cli')], [true, false]);
  await consents.add('claude-cli');
  await consents.add('claude-cli');
  assert.deepEqual(storage.data, { pageConsents: ['gpt-api', 'claude-cli'] });
});
