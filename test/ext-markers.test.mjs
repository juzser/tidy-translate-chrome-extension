import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeEntities, decodeSegment, encodeSegment, fitSpacing, splitLong } from '../extension/worker/markers.js';

const bridge = {
  parts: ['The ', 'very old', ' ', 'wooden bridge', ' was closed.'],
  paths: [[], [1], [], [3], []],
  links: [],
};

test('only text inside inline elements is tagged', () => {
  assert.equal(encodeSegment(bridge), 'The <span id="1">very old</span> <span id="3">wooden bridge</span> was closed.');
  assert.equal(encodeSegment({ parts: ['\n  a < b &\n c '] }), 'a &lt; b &amp; c');
});

test('nested elements and kept code', () => {
  const segment = { parts: ['See ', 'the ', 'big', ' guide', ' or ', 'npm i'], paths: [[], [1], [1, 2], [1], [], [3]], links: [1], keep: [5] };
  assert.equal(encodeSegment(segment), 'See <span id="1">the <span id="2">big</span> guide</span> or <span id="3" translate="no">npm i</span>');
  const html = 'Mira <span id="1">la guía <span id="2">grande</span></span> o <span id="3" translate="no">npm I</span>';
  assert.deepEqual(decodeSegment(html, segment, 'es'), ['Mira ', 'la guía ', 'grande', '', ' o ', 'npm i']);
});

test('answer modelled on a real one, with swapped bold words: the sentence reads correctly', () => {
  const html = '<span id="3">El puente de madera</span> <span id="1">muy antiguo</span> fue cerrado.';
  const parts = decodeSegment(html, bridge, 'es');
  assert.equal(parts.join('').trim(), 'El puente de madera muy antiguo fue cerrado.');
  assert.equal(parts.length, 5);
  assert.ok(parts[1] === 'muy antiguo' || parts[3] === 'El puente de madera', 'one of the bold texts keeps its place');
});

test('a link keeps its own text when bold text moves across it', () => {
  const segment = { ...bridge, links: [3] };
  const parts = decodeSegment('<span id="3">El puente de madera</span> <span id="1">muy antiguo</span> fue cerrado.', segment, 'es');
  assert.equal(parts[3], 'El puente de madera');
  assert.equal(parts.join('').trim(), 'El puente de madera muy antiguo fue cerrado.');
});

test('links that swap, vanish, repeat or lose their text cannot be mapped', () => {
  const segment = { ...bridge, links: [1, 3] };
  const decode = (html) => decodeSegment(html, segment, 'es');
  assert.equal(decode('<span id="3">Puente</span> <span id="1">viejo</span> cerró.'), null);
  assert.equal(decode('<span id="1">Viejo</span> cerró.'), null);
  assert.equal(decode('<span id="1">a</span> <span id="1">b</span> <span id="3">c</span>'), null);
  assert.equal(decode('<span id="1"></span> <span id="3">c</span> d'), null);
  assert.equal(decode('<span id="1">a <span id="3">b</span>'), null);
});

test('text between two links that has no text node cannot be mapped', () => {
  const segment = { parts: ['A', 'B'], paths: [[1], [2]], links: [1, 2] };
  assert.equal(decodeSegment('<span id="1">x</span> y <span id="2">y</span>', segment, 'es'), null);
  assert.deepEqual(decodeSegment('<span id="1">x</span> <span id="2">y</span>', segment, 'es'), ['x ', 'y']);
});

test('a space before punctuation after a closing tag goes away unless the page had one', () => {
  const segment = { parts: ['Read ', 'this', '.'], paths: [[], [1], []], links: [1] };
  assert.deepEqual(decodeSegment('Lee <span id="1">esto</span> .', segment, 'es'), ['Lee ', 'esto', '.']);
  const spaced = { parts: ['Lisez ', 'ceci', ' !'], paths: [[], [1], []], links: [1] };
  assert.deepEqual(decodeSegment('Lee <span id="1">esto</span> !', spaced, 'es'), ['Lee ', 'esto', ' !']);
  assert.deepEqual(decodeSegment('Lisez <span id="1">ceci</span> !', segment, 'fr'), ['Lisez ', 'ceci', ' !']);
});

test('a lost space between words comes back, except for languages without spaces', () => {
  const segment = { parts: ['Hello ', 'world', ' now'], paths: [[], [1], []], links: [] };
  assert.equal(decodeSegment('Hola<span id="1">mundo</span>ahora', segment, 'es').join(''), 'Hola mundo ahora');
  assert.equal(decodeSegment('こんにちは<span id="1">世界</span>今', segment, 'ja').join(''), 'こんにちは世界今');
});

test('edges keep the exact white space of the page', () => {
  const segment = { parts: ['\n   Hello ', 'world', '\n  '], paths: [[], [1], []], links: [] };
  const parts = decodeSegment('Hola <span id="1">mundo</span>', segment, 'es');
  assert.equal(parts.join(''), '\n   Hola mundo\n  ');
});

test('neighbouring text nodes: a number that came back stays in its own node', () => {
  const segment = { parts: ['Count: ', '5', ' items'], paths: [[], [], []] };
  assert.deepEqual(decodeSegment('Número: 5 cosas', segment, 'es'), ['Número: ', '5', ' cosas']);
});

test('line breaks survive where they matter', () => {
  const segment = { parts: ['one\n\ntwo'], pre: true };
  assert.equal(encodeSegment(segment), 'one<br><br>two');
  assert.deepEqual(decodeSegment('día<br> <br>dos', segment, 'es'), ['día\n\ndos']);
});

test('entities are decoded once and markup from the service is dropped', () => {
  assert.equal(decodeEntities('&amp;lt; &#39;x&#x27; &quot; &nope; &#xD800;'), '&lt; \'x\' " &nope; &#xD800;');
  assert.deepEqual(decodeSegment('&lt;img src=x onerror=1&gt; <b>hi</b>', { parts: ['<img src=x onerror=1> hi'] }, 'es'), ['<img src=x onerror=1> hi']);
});

test('fitSpacing gives Claude\'s parts the spaces of the page', () => {
  assert.deepEqual(fitSpacing([' a ', 'b', ' c'], ['x', 'y', 'z'], 'es'), [' x ', 'y', ' z']);
  assert.deepEqual(fitSpacing(['これは', '本', 'です'], ['This is ', 'a book', '.'], 'en'), ['This is ', 'a book', '.']);
  assert.deepEqual(fitSpacing(['Hello ', 'world'], ['こんにちは', '世界'], 'ja'), ['こんにちは', '世界']);
});

test('splitLong cuts at good places and loses nothing', () => {
  const text = 'First sentence here. Second one is here! '.repeat(50) + '😀'.repeat(100);
  const pieces = splitLong(text, 200);
  assert.equal(pieces.join(''), text);
  assert.ok(pieces.every((piece) => piece.length <= 200 && piece.isWellFormed()));
});

test('any marker order gives either null or the complete text, in order', () => {
  const segment = { parts: ['a ', 'b', ' c ', 'd', ' e ', 'f'], paths: [[], [1], [], [2], [], [3]], links: [2] };
  const tags = ['<span id="1">B</span>', '<span id="2">D</span>', '<span id="3">F</span>', 'X', 'Y'];
  const permute = (list) => (list.length < 2 ? [list] : list.flatMap((item, i) => permute(list.toSpliced(i, 1)).map((rest) => [item, ...rest])));
  for (const order of permute(tags)) {
    const parts = decodeSegment(order.join(' '), segment, 'es');
    if (parts) assert.equal(parts.join('').replace(/\s+/g, ' ').trim(), order.join(' ').replace(/<[^>]*>/g, ''));
    if (parts) assert.equal(parts[3], parts[3].trim() === 'D' ? parts[3] : 'D');
  }
});
