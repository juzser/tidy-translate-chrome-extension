// Turns a segment (one passage split at its text nodes) into HTML for Google and back into parts.
// Only text inside inline elements gets a marker: tagging all text made Google translate fragments.
// The HTML only travels as a string: it is never inserted into any document.

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

const isBlank = (text) => text.trim() === '';

const escapeText = (text, pre) => {
  const escaped = text.replace(/[&<>]/g, (char) => ESCAPES[char]);
  return pre ? escaped.replace(/\r\n?|\n/g, '<br>') : escaped.replace(/\s+/g, ' ');
};

/** One pass, so `&amp;lt;` becomes `&lt;` and not `<`. */
export const decodeEntities = (html) => html.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|lt|gt|quot|apos|nbsp));/gi, (whole, dec, hex, name) => {
  if (name) return ENTITIES[name.toLowerCase()];
  const code = dec ? parseInt(dec, 10) : parseInt(hex, 16);
  return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
});

const toText = (html, pre) => decodeEntities(html
  .replace(/\s*<br\s*\/?>\s*/gi, pre ? '\n' : ' ')
  .replace(/<\/?[a-z][^>]*>/gi, ''));

/** The passage as a tree: `children` holds part numbers and elements `{ id, link, children }`. */
function buildTree({ parts, paths = [], links = [], keep = [] }) {
  const root = { children: [] };
  parts.forEach((part, index) => {
    let node = root;
    for (const id of paths[index] ?? []) {
      const last = node.children.at(-1);
      if (last?.id === id) node = last;
      else node.children.push(node = { id, fixed: links.includes(id), children: [] });
      if (keep.includes(index)) node.fixed = true;
    }
    node.children.push(index);
  });
  // Text around a link has to stay around it, so an element with a link inside is fixed too.
  const settle = (node) => {
    for (const child of node.children) if (typeof child === 'object' && settle(child)) node.fixed = true;
    return node.fixed;
  };
  settle(root);
  return root;
}

const leavesOf = (child) => (typeof child === 'number' ? [child] : child.children.flatMap(leavesOf));

/**
 * `{ parts, keep?, pre?, paths?, links? }`: `keep` lists parts to leave as they are (inline
 * code), `pre` says that line breaks matter, `paths` has the numbers of the inline elements
 * around each part, `links` those whose words must stay inside.
 */
export function encodeSegment(segment) {
  const { parts, keep = [], pre = false } = segment;
  const encode = (child) => {
    if (typeof child === 'number') return escapeText(parts[child], pre);
    const inner = child.children.map(encode).join('');
    if (inner.trim() === '') return inner;
    const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner);
    const flag = leavesOf(child).every((index) => keep.includes(index)) ? ' translate="no"' : '';
    return `${lead}<span id="${child.id}"${flag}>${core}</span>${trail}`;
  };
  return buildTree(segment).children.map(encode).join('').trim();
}

/** Nested lists of strings and `{ id, items }`, or null if the markers do not pair up. */
function parseItems(html, pre) {
  const root = { items: [] };
  const stack = [root];
  let end = 0;
  const addText = (piece) => {
    const text = toText(piece, pre);
    if (text) stack.at(-1).items.push(text);
  };
  for (const match of html.matchAll(/<(\/?)span\b([^>]*)>/gi)) {
    addText(html.slice(end, match.index));
    end = match.index + match[0].length;
    if (match[1]) {
      if (stack.length === 1) return null;
      stack.pop();
    } else {
      const item = { id: Number(/\bid\s*=\s*["']?(\d+)/i.exec(match[2])?.[1]), items: [] };
      stack.at(-1).items.push(item);
      stack.push(item);
    }
  }
  addText(html.slice(end));
  return stack.length === 1 ? root.items : null;
}

const textOf = (item) => (typeof item === 'string' ? item : item.items.map(textOf).join(''));

/** The heaviest choice of candidates whose positions increase; every candidate has `at` and `weight`. */
function inOrder(candidates) {
  const best = candidates.map((candidate) => ({ total: candidate.weight, before: -1 }));
  candidates.forEach((candidate, i) => {
    for (let j = 0; j < i; j++) {
      if (candidates[j].at < candidate.at && best[j].total + candidate.weight > best[i].total) best[i] = { total: best[j].total + candidate.weight, before: j };
    }
  });
  let last = best.reduce((top, entry, index) => (top < 0 || entry.total > best[top].total ? index : top), -1);
  const chosen = [];
  for (; last >= 0; last = best[last].before) chosen.unshift(candidates[last]);
  return chosen;
}

const FIXED_WEIGHT = 1_000_000;

/**
 * Maps translated items back to the parts below `node`; `null` if that is impossible. The nodes
 * of the page cannot move, so when the translation has another word order, elements that came
 * in order keep their text and the text of the others joins the text node next to them.
 */
function assign(node, items, parts) {
  const { children } = node;
  const candidates = [];
  const seen = new Set();
  for (const item of items) {
    if (typeof item === 'string') continue;
    const at = children.findIndex((child) => typeof child === 'object' && child.id === item.id);
    if (at < 0) continue;
    if (seen.has(at)) {
      if (children[at].fixed) return null;
      continue;
    }
    seen.add(at);
    const inner = isBlank(textOf(item)) ? null : assign(children[at], item.items, parts);
    if (inner) candidates.push({ item, at, inner, weight: children[at].fixed ? FIXED_WEIGHT : 1 });
  }
  const chosen = inOrder(candidates);
  const kept = new Set(chosen.map(({ at }) => at));
  if (children.some((child, at) => child.fixed && !kept.has(at) && leavesOf(child).some((index) => !isBlank(parts[index])))) return null;

  const result = new Map(leavesOf(node).map((index) => [index, '']));
  const lastLeaf = (at) => leavesOf(children[at]).findLast((index) => !isBlank(result.get(index)));
  let start = 0; // of the items not used yet
  let after = -1; // position of the element before them
  for (const next of [...chosen, null]) {
    const stop = next ? items.indexOf(next.item) : items.length;
    const text = items.slice(start, stop).map(textOf).join('');
    const between = children.slice(after + 1, next?.at ?? children.length);
    if (next) for (const [index, value] of next.inner) result.set(index, value);
    if (text) {
      const plain = between.filter((child) => typeof child === 'number');
      const slots = plain.length > 0 ? plain : between.flatMap(leavesOf);
      if (slots.length > 0) fill(slots, text, parts, result);
      else if (after >= 0 && (isBlank(text) || !children[after].fixed)) result.set(lastLeaf(after), result.get(lastLeaf(after)) + text);
      else if (next && !children[next.at].fixed) {
        const first = leavesOf(children[next.at]).find((index) => !isBlank(result.get(index)));
        result.set(first, text + result.get(first));
      } else if (!isBlank(text)) return null;
    }
    start = stop + 1;
    after = next?.at;
  }
  return result;
}

/** Puts text into the first of several neighbouring text nodes; numbers and names that came back unchanged stay in theirs. */
function fill(slots, text, parts, result) {
  const solid = slots.filter((index) => !isBlank(parts[index]));
  let current = (isBlank(text) ? slots.find((index) => isBlank(parts[index])) : solid[0]) ?? slots[0];
  let rest = text;
  if (!isBlank(text)) {
    solid.forEach((index, i) => {
      const own = parts[index].trim();
      const at = rest.indexOf(own);
      if (index === current || at < 0 || rest.indexOf(own, at + 1) >= 0) return;
      result.set(current, rest.slice(0, at));
      rest = rest.slice(at);
      current = index;
      if (i + 1 < solid.length) {
        result.set(current, own);
        rest = rest.slice(own.length);
        current = solid[i + 1];
      }
    });
  }
  result.set(current, rest);
}

/** Returns the translated parts with their final white space, or null when they cannot be mapped. */
export function decodeSegment(html, segment, target) {
  const { parts, pre = false, keep = [] } = segment;
  if (parts.length === 1) return fitSpacing(parts, [toText(html.replace(/<\/?span\b[^>]*>/gi, ''), pre)], target);
  const items = parseItems(html, pre);
  const assigned = items && assign(buildTree(segment), items, parts);
  if (!assigned) return null;
  const result = parts.map((_, index) => assigned.get(index));
  tidyPunctuation(result, parts, target);
  restoreSpaces(result, parts, target);
  restoreEdges(result, parts);
  for (const index of keep) result[index] = parts[index];
  return result;
}

/** Google adds a space between a closing tag and punctuation. */
function tidyPunctuation(result, parts, target) {
  if (/\s[.,;:!?)]/.test(parts.join(''))) return;
  const marks = target === 'fr' ? '[.,)]' : '[.,;:!?)]'; // French has a space before the others
  const space = new RegExp(`[ \u00a0]+(?=${marks})`, 'g');
  const start = new RegExp(`^${marks}`);
  let glued = false; // whether the text to the right starts with punctuation
  for (let i = result.length - 1; i >= 0; i--) {
    result[i] = result[i].replace(space, '');
    if (glued) result[i] = result[i].trimEnd();
    if (result[i]) glued = start.test(result[i]);
  }
}

/** Google may drop the space between two tags. */
function restoreSpaces(result, parts, target) {
  if (NO_SPACE_TARGETS.has(target)) return;
  let left = -1;
  result.forEach((text, right) => {
    if (!text) return;
    if (left >= 0 && /[\p{L}\p{N}]$/u.test(result[left]) && /^[\p{L}\p{N}]/u.test(text)) {
      const hadSpace = right - left > 1 || /\s$/.test(parts[left]) || /^\s/.test(parts[right]);
      if (hadSpace) result[left] += ' ';
    }
    left = right;
  });
}

function restoreEdges(result, parts) {
  const first = result.findIndex((text) => text !== '');
  const last = result.findLastIndex((text) => text !== '');
  if (first < 0) return;
  result[first] = result[first].trimStart();
  result[last] = result[last].trimEnd();
  result[0] = /^\s*/.exec(parts[0])[0] + result[0];
  result[result.length - 1] += /\s*$/.exec(parts.at(-1))[0];
}

const NO_SPACE_TARGETS = new Set(['ja', 'zh-CN', 'zh-TW', 'th', 'lo', 'km', 'my']);
const STARTS_CLOSED = /^[\s.,;:!?…)\]}»”’%、。，！？；：）」』]/;
const ENDS_OPEN = /[\s(\[{«“‘「『（]$/;

/**
 * Gives translated parts the white space of the page: the outer edges are the original ones;
 * between parts the original space stays, except that languages written without spaces may
 * drop it, and a space the new language needs is added (Japanese to English).
 */
export function fitSpacing(original, translated, target, keep = []) {
  const result = original.map((part, index) => {
    if (isBlank(part)) return part;
    if (keep.includes(index)) return part;
    return /^\s*/.exec(part)[0] + translated[index].trim() + (/\s*$/.exec(part)[0]);
  });
  const solid = original.flatMap((part, index) => (isBlank(part) ? [] : [index]));
  for (let i = 1; i < solid.length; i++) {
    const [left, right] = [solid[i - 1], solid[i]];
    const hadSpace = right - left > 1 || /\s$/.test(original[left]) || /^\s/.test(original[right]);
    const hasSpace = /\s$/.test(translated[left]) || /^\s/.test(translated[right]);
    if (hadSpace && !hasSpace && NO_SPACE_TARGETS.has(target) && right - left === 1 && !keep.includes(left) && !keep.includes(right)) {
      result[left] = result[left].trimEnd();
      result[right] = result[right].trimStart();
    } else if (!hadSpace && hasSpace && result[left] && result[right] && !STARTS_CLOSED.test(result[right]) && !ENDS_OPEN.test(result[left])) {
      if (!keep.includes(left)) result[left] += ' ';
      else if (!keep.includes(right)) result[right] = ` ${result[right]}`;
    }
  }
  return result;
}

/** Cuts long text into pieces of at most `max` characters, at a line, sentence or word end if possible. */
export function splitLong(text, max) {
  const pieces = [];
  let rest = text;
  while (rest.length > max) {
    const head = rest.slice(0, max);
    const cut = [/[\s\S]*\n/, /[\s\S]*[.!?…]\s|[\s\S]*[。！？]/, /[\s\S]*\s/].map((pattern) => pattern.exec(head)?.[0].length ?? 0).find((length) => length > max / 3);
    const end = cut ?? (/[\ud800-\udbff]$/.test(head) ? max - 1 : max);
    pieces.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  if (rest) pieces.push(rest);
  return pieces;
}
