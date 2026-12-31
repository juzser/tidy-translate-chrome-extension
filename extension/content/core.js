// Pure helpers of the content scripts. A classic script: everything hangs off `CTE`.
(() => {
  /** False once the extension was updated, reloaded or removed: this script then cannot reach it any more. */
  const isAlive = () => Boolean(globalThis.chrome?.runtime?.id);
  if (globalThis.CTE?.isComplete && isAlive()) return; // injected twice: the first one goes on
  const CTE = (globalThis.CTE = { isAlive });

  /** Ends all listeners of this script. */
  CTE.life = new AbortController();
  globalThis.document?.addEventListener('tidy-translate:replaced', () => {
    if (isAlive()) return; // the page may send this event too
    CTE.page?.restore(); // the new version does not know the originals
    CTE.bubble?.close();
    CTE.bubble?.hideIcon();
    CTE.uiHost?.remove();
    CTE.life.abort();
  }, { signal: CTE.life.signal });

  const HAS_LETTER = /\p{L}/u;
  const ADDRESS = /^(?:https?:\/\/|www\.)\S+$|^[^\s@]+@[^\s@]+\.[^\s@]+$|^[@#][\w.-]+$/i;

  /** Whether text has words to translate: numbers, symbols, URLs, mail addresses and handles do not. */
  CTE.hasWords = (text) => HAS_LETTER.test(text) && !ADDRESS.test(text.trim());

  /**
   * Describes the inline elements around the parts of a passage, given for each part as a list
   * of `{ id, link }` from the outside in. Elements around the whole passage do not matter.
   * Returns numbers that only depend on the structure, so that equal passages look equal.
   */
  CTE.markup = (paths) => {
    let shared = 0;
    while (paths.every((path) => path.length > shared && path[shared].id === paths[0][shared].id)) shared++;
    const numbers = new Map();
    const links = [];
    const numbered = paths.map((path) => path.slice(shared).map(({ id, link }) => {
      if (!numbers.has(id)) {
        numbers.set(id, numbers.size + 1);
        if (link) links.push(numbers.get(id));
      }
      return numbers.get(id);
    }));
    return { paths: numbered, links };
  };

  const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

  /**
   * Where to put a box next to an anchor. Below if it fits, else above, else on the side with
   * more room: either limited to that room (the caller applies `maxHeight`) or, with `overlap`,
   * over the anchor. All values are viewport coordinates.
   */
  CTE.place = (anchor, box, viewport, { gap = 8, margin = 8, side, overlap = false } = {}) => {
    const below = viewport.height - margin - anchor.bottom - gap;
    const above = anchor.top - gap - margin;
    const chosen = side ?? (box.height <= below ? 'below' : box.height <= above ? 'above' : below >= above ? 'below' : 'above');
    const maxHeight = overlap ? viewport.height - 2 * margin : Math.max(120, chosen === 'below' ? below : above);
    const height = Math.min(box.height, maxHeight);
    const top = chosen === 'below' ? anchor.bottom + gap : anchor.top - gap - height;
    return {
      side: chosen,
      maxHeight: Math.min(maxHeight, viewport.height - 2 * margin),
      left: clamp(anchor.left, margin, Math.max(margin, viewport.width - margin - box.width)),
      top: clamp(top, margin, Math.max(margin, viewport.height - margin - height)),
    };
  };

  /** The text around a selection, at most `max` characters, cut at white space. */
  CTE.contextAround = (before, selected, after, max = 1000) => {
    const room = Math.max(0, max - selected.length);
    const left = before.length <= room / 2 ? before : before.slice(-Math.floor(room / 2)).replace(/^\S*\s/, '');
    const right = after.length <= room / 2 ? after : after.slice(0, Math.floor(room / 2)).replace(/\s\S*$/, '');
    return (left + selected + right).replace(/\s+/g, ' ').trim().slice(0, max);
  };

  /**
   * Limits how often one text may be redone because the page keeps changing it. Returns
   * 'ok', 'later' (a ticker: wait) or 'stop' (the page keeps undoing our translation).
   */
  CTE.churn = (history, now, undone, { max = 5, windowMs = 10_000 } = {}) => {
    if (history.since === undefined || now - history.since > windowMs) Object.assign(history, { since: now, changes: 0, undone: 0 });
    history.changes++;
    if (undone) history.undone++;
    if (history.undone > max) return 'stop';
    return history.changes > max ? 'later' : 'ok';
  };

  /**
   * The page's own text after the page edited our translation, for example by appending to it;
   * null when `value` is new text of the page. Where text was inserted inside the translation
   * the place in the original is unknown, so it goes to the end.
   */
  CTE.recoverSource = (value, original, translated) => {
    const size = translated.trim().length;
    if (size === 0 || value === original) return null;
    const isLetter = (char) => char !== undefined && /[\p{L}\p{N}]/u.test(char);
    const at = value.indexOf(translated);
    if (at >= 0) {
      const [before, after] = [value.slice(0, at), value.slice(at + translated.length)];
      // One or two letters may be part of any word.
      if (size >= 3 || !(isLetter(before.at(-1)) || (isLetter(after[0]) && isLetter(translated.at(-1))))) return before + original + after;
      return null;
    }
    if (size < 3 || value.trim().length < 3) return null;
    if (translated.startsWith(value) || translated.endsWith(value)) return original; // cut short
    if (value.length <= translated.length) return null;
    let start = 0;
    while (start < translated.length && value[start] === translated[start]) start++;
    let end = 0;
    while (end < translated.length - start && value.at(-1 - end) === translated.at(-1 - end)) end++;
    if (start === 0 || start + end < translated.length) return null;
    const inserted = value.slice(start, value.length - end);
    return original + (/\s$/.test(original) || /^\s/.test(inserted) ? '' : ' ') + inserted;
  };

  /** How long to wait before asking again, or null when the user has to act first. */
  CTE.retryDelay = ({ code, retryAfterMs }, attempt) => {
    const temporary = ['RATE_LIMITED', 'NETWORK', 'TIMEOUT', 'SERVICE', 'DISCONNECTED', 'HOST_STOPPED', 'AI_RATE_LIMITED', 'AI_NETWORK', 'AI_SERVICE'].includes(code);
    // Google's limit on bursts clears by itself, so that is worth waiting for much longer.
    if (!temporary || attempt >= (code === 'RATE_LIMITED' ? 10 : 4)) return null;
    return (retryAfterMs ?? 2000 * 2 ** attempt) + 250;
  };

  CTE.format = (messages, name, ...values) => (messages[name] ?? name).replace(/\$(\d)/g, (_, index) => String(values[index - 1] ?? ''));

  /** When Google and the AI both failed: a missing key only says that the user does without Google. */
  CTE.usefulError = (google, ai) => (google && (google.code !== 'NO_KEY' || !ai) ? google : ai);

  /** Sends a request to the service worker; rejects with `{ code, retryAfterMs? }`. */
  CTE.ask = async (message) => {
    let reply;
    for (let attempt = 0; reply === undefined; attempt++) {
      try {
        reply = await chrome.runtime.sendMessage(message);
        if (reply === undefined) throw new Error('no answer');
      } catch {
        if (!chrome.runtime?.id) throw { code: 'RELOAD_PAGE' };
        // Chrome stopped the service worker while it was working; the next message starts it again.
        if (attempt >= 1) throw { code: 'DISCONNECTED' };
      }
    }
    if (reply.error) throw reply.error;
    return reply.value;
  };

  let config;
  CTE.config = () => (config ??= CTE.ask({ type: 'config' }).catch((error) => {
    config = undefined;
    throw error;
  }));
  CTE.forgetConfig = () => { config = undefined; };
})();
