import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INBOX_DEVICES,
  INBOX_SOURCES,
  buildInboxFile,
  buildInboxFilename,
  buildInboxFrontmatter,
  formatLocalDate,
  formatLocalIso,
  formatLocalTimestamp,
  slugify,
  yamlScalar,
} from '../js/inbox.js';
import { parseFrontmatter } from '../js/markdown.js';

const fixedDate = new Date(2026, 11, 30, 9, 5, 7);

test('inbox: slugify transliterates Cyrillic and removes leading dot', () => {
  assert.equal(slugify('Привет мир'), 'privet-mir');
  assert.equal(slugify('Как дела?'), 'kak-dela');
  assert.equal(slugify('.hidden'), 'hidden');
  assert.equal(slugify('../../etc/passwd'), 'etc-passwd');
  assert.equal(slugify('Съешь ещё этих мягких булок'), 'sesh-esche-etih-myagkih-bulok');
  assert.equal(slugify('😀😀'), 'fragment');
  assert.equal(slugify(''), 'fragment');
});

test('inbox: slugify respects max length and has no leading dot', () => {
  const slug = slugify('Очень длинный заголовок для проверки ограничения длины', 12);
  assert.ok(slug.length <= 12);
  assert.match(slug, /^[a-z0-9][a-z0-9-]*$/);
  assert.ok(!slug.startsWith('.'));
});

test('inbox: local timestamp and ISO timezone offset', () => {
  assert.equal(formatLocalDate(fixedDate), '2026-12-30');
  assert.equal(formatLocalTimestamp(fixedDate), '2026-12-30-090507');
  const iso = formatLocalIso(fixedDate);
  assert.match(iso, /^2026-12-30T09:05:07[+-]\d{2}:\d{2}$/);
  const offsetMinutes = -fixedDate.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absolute = Math.abs(offsetMinutes);
  const expectedOffset = `${sign}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`;
  assert.ok(iso.endsWith(expectedOffset));
});

test('inbox: filename follows YYYY-MM-DD-HHMMSS-<slug>.md contract', () => {
  const filename = buildInboxFilename({
    date: fixedDate,
    text: 'Первая строка\nвторая строка',
  });
  assert.equal(filename, '2026-12-30-090507-pervaya-stroka.md');
  assert.match(filename, /^\d{4}-\d{2}-\d{2}-\d{6}-[a-z0-9][a-z0-9-]*\.md$/);
  assert.ok(!filename.startsWith('.'));
  assert.equal(buildInboxFilename({ date: fixedDate, slug: 'Заметка' }), '2026-12-30-090507-zametka.md');
});

test('inbox: yamlScalar quotes unsafe values and keeps safe ones plain', () => {
  assert.equal(yamlScalar('manual'), 'manual');
  assert.equal(yamlScalar('https://example.com/a/b'), 'https://example.com/a/b');
  assert.equal(yamlScalar('hello world'), '"hello world"');
  assert.equal(yamlScalar('Заметка: с двоеточием'), '"Заметка: с двоеточием"');
  assert.equal(yamlScalar('- item'), '"- item"');
  assert.equal(yamlScalar('true'), '"true"');
  assert.equal(yamlScalar('null'), '"null"');
  assert.equal(yamlScalar('line1\nline2'), '"line1\\nline2"');
  assert.equal(yamlScalar('quote " and \\'), '"quote \\" and \\\\"');
});

test('inbox: full file has valid frontmatter and undistorted body', () => {
  const text = 'Первый абзац\n\n---\nвторая часть с # и : символами';
  const file = buildInboxFile({
    date: fixedDate,
    text,
    url: 'https://example.com/page?x=1&y=2',
    note: 'мысль: "важно" #1',
    source: 'web',
    device: 'phone',
  });
  assert.equal(file.filename, '2026-12-30-090507-pervyy-abzats.md');
  assert.equal(file.source, 'web');
  assert.equal(file.device, 'phone');
  assert.equal(file.created, formatLocalIso(fixedDate));
  assert.equal(file.body, text);
  assert.ok(file.content.startsWith(`---\nsource: web\ndevice: phone\ncreated: ${file.created}\n`));
  assert.ok(file.content.endsWith(`\n---\n\n${text}`));

  const parsed = parseFrontmatter(file.content);
  assert.equal(parsed.hasFrontmatter, true);
  assert.equal(parsed.data.source, 'web');
  assert.equal(parsed.data.device, 'phone');
  assert.equal(parsed.data.created, file.created);
  assert.equal(parsed.data.url, 'https://example.com/page?x=1&y=2');
  assert.equal(parsed.data.note, 'мысль: "важно" #1');
  assert.equal(parsed.body, text);
});

test('inbox: optional url and note are omitted, defaults applied', () => {
  const file = buildInboxFile({ date: fixedDate, text: 'Просто мысль' });
  assert.equal(file.source, 'manual');
  assert.equal(file.device, 'ui');
  assert.equal(file.filename, '2026-12-30-090507-prosto-mysl.md');
  const frontmatter = buildInboxFrontmatter({ created: formatLocalIso(fixedDate), source: 'manual', device: 'ui' });
  assert.equal(frontmatter.split('\n').length, 5);
  const parsed = parseFrontmatter(file.content);
  assert.equal('url' in parsed.data, false);
  assert.equal('note' in parsed.data, false);
  assert.equal(parsed.body, 'Просто мысль');
});

test('inbox: validation rejects empty text and unknown source/device', () => {
  assert.throws(() => buildInboxFile({ text: '   ' }), /не может быть пустым/);
  assert.throws(
    () => buildInboxFile({ text: 'x', source: 'email' }),
    /Недопустимый source/,
  );
  assert.throws(
    () => buildInboxFile({ text: 'x', device: 'watch' }),
    /Недопустимый device/,
  );
  assert.throws(
    () => buildInboxFile({ text: 'x', date: 'not-a-date' }),
    /Некорректная дата/,
  );
  assert.deepEqual([...INBOX_SOURCES], ['telegram', 'youtube', 'web', 'manual']);
  assert.deepEqual([...INBOX_DEVICES], ['phone', 'pc', 'ui', 'bot']);
});

test('inbox: frontmatter escaping roundtrips newlines and quotes', () => {
  const text = 'Текст';
  const note = 'строка 1\nстрока 2 "кавычки"';
  const file = buildInboxFile({
    date: fixedDate,
    text,
    note,
    source: 'telegram',
    device: 'pc',
  });
  const parsed = parseFrontmatter(file.content);
  assert.equal(parsed.data.source, 'telegram');
  assert.equal(parsed.data.device, 'pc');
  assert.equal(parsed.data.note, note);
  assert.equal(parsed.body, text);
  assert.ok(!file.content.includes('\nnote: строка 1'), 'note must stay a single YAML scalar line');
});
