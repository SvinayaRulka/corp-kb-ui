import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeBase64,
  decodeBase64Utf8,
  encodeBase64,
  encodeBase64Utf8,
} from '../js/base64.js';

test('base64: ASCII roundtrip and known vector', () => {
  assert.equal(encodeBase64('hello'), 'aGVsbG8=');
  assert.equal(decodeBase64('aGVsbG8='), 'hello');
  assert.equal(encodeBase64(''), '');
  assert.equal(decodeBase64(''), '');
});

test('base64: Cyrillic UTF-8 matches Buffer', () => {
  const text = 'Привет, мир! Ёжик в тумане';
  const expected = Buffer.from(text, 'utf8').toString('base64');
  assert.equal(encodeBase64(text), expected);
  assert.equal(decodeBase64(expected), text);
  assert.equal(encodeBase64Utf8(text), expected);
  assert.equal(decodeBase64Utf8(expected), text);
});

test('base64: emoji and multiline text', () => {
  const text = '😀🚀\nстрока два\n\tтаб и символы #$%&';
  const encoded = encodeBase64(text);
  assert.equal(encoded, Buffer.from(text, 'utf8').toString('base64'));
  assert.equal(decodeBase64(encoded), text);
});

test('base64: decodes GitHub API newline-wrapped base64', () => {
  const text = 'Заметка про тарифы и связь';
  const encoded = encodeBase64(text);
  const wrapped = `${encoded.slice(0, 8)}\n${encoded.slice(8, 16)}\r\n${encoded.slice(16)}\n`;
  assert.equal(decodeBase64(wrapped), text);
});

test('base64: large payload chunking', () => {
  const text = 'Ж'.repeat(50000) + 'abc';
  const encoded = encodeBase64(text);
  assert.equal(decodeBase64(encoded), text);
});

test('base64: invalid input throws Russian error', () => {
  assert.throws(() => decodeBase64('%%%not-base64'), /Base64/);
  assert.throws(() => decodeBase64('a'), /Base64/);
  assert.throws(() => decodeBase64('===='), /Base64/);
});
