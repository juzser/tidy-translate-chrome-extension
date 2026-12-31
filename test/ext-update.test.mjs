import assert from 'node:assert/strict';
import test from 'node:test';
import { Settings } from '../extension/worker/store.js';
import { Updates, isNewer, parseTag } from '../extension/worker/update.js';
import { FakeStorage } from './ext-fakes.mjs';

const REPO = 'https://github.com/juzser/tidy-translate-chrome-extension';
const release = (tag_name, extra) => async () => Response.json({ tag_name, draft: false, prerelease: false, html_url: 'https://evil.example', ...extra });

const DAY_MS = 24 * 3600 * 1000;

function setup({ answer = release('v0.3.0'), isManual = true, version = '0.2.0' } = {}) {
  const storage = new FakeStorage();
  const settings = new Settings(storage);
  const requests = [];
  const clock = { now: 1_800_000_000_000 };
  const world = { storage, settings, requests, clock, answer };
  world.create = () => new Updates({
    storage, settings, version, isManual: async () => isManual, now: () => clock.now,
    fetch: (...args) => { requests.push(args); return world.answer(...args); },
  });
  world.updates = world.create();
  return world;
}

test('versions are compared as numbers, and only plain tags count', () => {
  assert.ok(isNewer('0.10.0', '0.9.0') && isNewer('1.0.0', '0.99.99') && isNewer('0.2.1', '0.2.0'));
  assert.ok(!isNewer('0.9.0', '0.10.0') && !isNewer('0.2.0', '0.2.0'));
  assert.equal(parseTag('v1.20.3'), '1.20.3');
  for (const bad of ['1.2.3', 'v1.2', 'v1.2.3-beta', 'v1.2.3/../..', 'v01.2.3', 'V1.2.3', 'v1.2.3\n', 'v123456.0.0', null, 7]) assert.equal(parseTag(bad), null, String(bad));
});

test('a newer release gives a notice whose links are our own; the request identifies nobody', async () => {
  const { updates, requests } = setup();
  await updates.scheduled();
  assert.deepEqual(await updates.notice(), { version: '0.3.0', url: `${REPO}/releases/tag/v0.3.0`, zip: `${REPO}/releases/download/v0.3.0/tidy-translate-0.3.0.zip` });
  const [[url, options]] = requests;
  assert.equal(url, 'https://api.github.com/repos/juzser/tidy-translate-chrome-extension/releases/latest');
  assert.deepEqual([options.credentials, options.referrerPolicy, Object.keys(options.headers), options.method], ['omit', 'no-referrer', ['Accept'], undefined]);
});

test('the same or an older version, a draft, a prerelease and a malformed tag give no notice', async () => {
  for (const answer of [release('v0.2.0'), release('v0.1.9'), release('v0.3.0', { draft: true }), release('v0.3.0', { prerelease: true }), release('latest'), release('v9.9.9<script>'), async () => Response.json(null), async () => new Response('<html>')]) {
    const { updates } = setup({ answer });
    await updates.scheduled();
    assert.equal(await updates.notice(), null);
  }
});

test('every two weeks, also after the worker was restarted and after a failure', async () => {
  const world = setup({ answer: async () => { throw new TypeError('offline'); } });
  await world.updates.scheduled();
  await world.create().scheduled();
  assert.equal(world.requests.length, 1);
  world.clock.now += 14 * DAY_MS - 1;
  await world.create().scheduled();
  assert.equal(world.requests.length, 1, 'not before two weeks have passed');
  world.clock.now += 1;
  world.answer = release('v0.3.0');
  await world.create().scheduled();
  assert.equal(world.requests.length, 2);
  assert.equal((await world.create().notice()).version, '0.3.0');
  world.clock.now += 14 * DAY_MS;
  world.answer = async () => new Response('', { status: 403 });
  await world.create().scheduled();
  assert.equal((await world.create().notice()).version, '0.3.0', 'a failure keeps what is known');
});

test('"Check now" explains failures', async () => {
  const world = setup();
  const failure = async (answer) => {
    world.answer = answer;
    return world.updates.check().then(() => null, (error) => error.code);
  };
  assert.equal(await failure(async () => { throw new TypeError('offline'); }), 'UPDATE_OFFLINE');
  assert.equal(await failure(async () => new Response('', { status: 403 })), 'UPDATE_RATE_LIMITED');
  assert.equal(await failure(async () => new Response('', { status: 429 })), 'UPDATE_RATE_LIMITED');
  assert.equal(await failure(async () => new Response('', { status: 404 })), 'UPDATE_FAILED');
  assert.equal(await failure(release('nightly')), 'UPDATE_FAILED');
  assert.equal(await failure(release('v0.2.0')), null);
});

test('a dismissed version stays away until "Check now" or a newer one', async () => {
  const world = setup();
  await world.updates.scheduled();
  await world.updates.dismiss('0.3.0');
  assert.equal(await world.create().notice(), null);
  world.clock.now += 14 * DAY_MS;
  await world.updates.scheduled();
  assert.equal(await world.updates.notice(), null);
  assert.equal((await world.updates.check({ again: true })).version, '0.3.0');
  await world.updates.dismiss('0.3.0');
  world.clock.now += 14 * DAY_MS;
  world.answer = release('v0.4.0');
  await world.updates.scheduled();
  assert.equal((await world.updates.notice()).version, '0.4.0');
});

test('with the option off only "Check now" asks; a store installation never does', async () => {
  const world = setup();
  await world.settings.update({ checkUpdates: false });
  await world.updates.scheduled();
  assert.equal(world.requests.length, 0);
  assert.equal((await world.updates.check()).version, '0.3.0');
  const store = setup({ isManual: false });
  await store.updates.scheduled();
  assert.equal(await store.updates.check(), null);
  assert.equal(await store.updates.notice(), null);
  assert.equal(store.requests.length, 0);
});

test('damaged stored values never become a link', async () => {
  const { storage, updates } = setup();
  storage.data.update = { latest: '9.9.9/../../evil' };
  assert.equal(await updates.notice(), null);
});
