/** `chrome.storage` area in memory. Values are copied, as in Chrome, and calls are asynchronous. */
export class FakeStorage {
  data = {};

  async get(keys) {
    await new Promise(setImmediate);
    return structuredClone(Object.fromEntries([keys].flat().filter((key) => key in this.data).map((key) => [key, this.data[key]])));
  }

  async set(values) {
    await new Promise(setImmediate);
    Object.assign(this.data, structuredClone(values));
  }

  async remove(key) {
    delete this.data[key];
  }
}
