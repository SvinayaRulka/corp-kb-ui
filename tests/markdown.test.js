import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOWED_LINK_PROTOCOLS,
  parseFrontmatter,
  parseInlineMarkdown,
  parseMarkdownDocument,
  renderMarkdown,
  sanitizeUrl,
} from '../js/markdown.js';

class FakeNode {
  constructor(nodeType, tagName = null, namespaceURI = null) {
    this.nodeType = nodeType;
    this.tagName = tagName;
    this.namespaceURI = namespaceURI;
    this.childNodes = [];
    this.attributes = new Map();
    this.parentNode = null;
    this._text = '';
  }

  appendChild(child) {
    if (child.parentNode) {
      const index = child.parentNode.childNodes.indexOf(child);
      if (index >= 0) child.parentNode.childNodes.splice(index, 1);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  setAttribute(name, value) {
    this.attributes.set(String(name), String(value));
  }

  getAttribute(name) {
    return this.attributes.has(String(name)) ? this.attributes.get(String(name)) : null;
  }

  get textContent() {
    if (this.nodeType === 3) return this._text;
    return this.childNodes.map((child) => child.textContent).join('');
  }

  set textContent(value) {
    if (this.nodeType === 3) {
      this._text = String(value ?? '');
      return;
    }
    this.childNodes = [];
    if (value !== undefined && value !== null && value !== '') {
      const text = new FakeNode(3);
      text._text = String(value);
      this.appendChild(text);
    }
  }
}

function createFakeDocument() {
  return {
    createElement(tag) {
      return new FakeNode(1, String(tag).toLowerCase());
    },
    createElementNS(namespace, tag) {
      return new FakeNode(1, String(tag), namespace);
    },
    createTextNode(text) {
      const node = new FakeNode(3);
      node._text = String(text ?? '');
      return node;
    },
    createDocumentFragment() {
      return new FakeNode(11, '#fragment');
    },
  };
}

function allElements(root, tag = null) {
  const found = [];
  const walk = (node) => {
    for (const child of node.childNodes || []) {
      if (child.nodeType === 1) {
        if (!tag || child.tagName === tag) found.push(child);
        walk(child);
      }
    }
  };
  walk(root);
  return found;
}

test('markdown: frontmatter parser handles comments, lists, objects and unknown keys', () => {
  const source = [
    '---',
    '# комментарий',
    'source: telegram',
    'device: phone',
    'created: 2026-12-30T09:00:00+03:00',
    'title: "Цена #1" # хвостовой комментарий',
    "summary: 'single ''quoted'''",
    'tags: [stocks, "дивиденды"]',
    'entities:',
    '  - SBER',
    '  - "МосБиржа"',
    'related:',
    '  - id: note-a',
    '    why: "дополняет: тарифы"',
    '  - id: note-b',
    'status: pending_ai',
    'custom_key: 42',
    '---',
    'Body line',
  ].join('\n');

  const parsed = parseFrontmatter(source);
  assert.equal(parsed.hasFrontmatter, true);
  assert.equal(parsed.data.source, 'telegram');
  assert.equal(parsed.data.device, 'phone');
  assert.equal(parsed.data.created, '2026-12-30T09:00:00+03:00');
  assert.equal(parsed.data.title, 'Цена #1');
  assert.equal(parsed.data.summary, "single 'quoted'");
  assert.deepEqual(parsed.data.tags, ['stocks', 'дивиденды']);
  assert.deepEqual(parsed.data.entities, ['SBER', 'МосБиржа']);
  assert.deepEqual(parsed.data.related, [
    { id: 'note-a', why: 'дополняет: тарифы' },
    { id: 'note-b', why: '' },
  ]);
  assert.equal(parsed.data.status, 'pending_ai');
  assert.equal(parsed.data.custom_key, '42');
  assert.equal(parsed.body, 'Body line');
});

test('markdown: frontmatter edge cases (no frontmatter, CRLF, ellipsis closing)', () => {
  const plain = parseFrontmatter('Просто текст\n\nВторой абзац');
  assert.equal(plain.hasFrontmatter, false);
  assert.deepEqual(plain.data, {});
  assert.equal(plain.body, 'Просто текст\n\nВторой абзац');

  const noClosing = parseFrontmatter('---\nsource: manual\nбез закрытия');
  assert.equal(noClosing.hasFrontmatter, false);
  assert.equal(noClosing.body, '---\nsource: manual\nбез закрытия');

  const crlf = parseFrontmatter('---\r\nsource: web\r\n---\r\n\r\nСтрока 1\r\nСтрока 2\r\n');
  assert.equal(crlf.hasFrontmatter, true);
  assert.equal(crlf.data.source, 'web');
  assert.equal(crlf.body, 'Строка 1\nСтрока 2\n');

  const ellipsis = parseFrontmatter('---\nsource: manual\n...\n\nТекст\n');
  assert.equal(ellipsis.hasFrontmatter, true);
  assert.equal(ellipsis.data.source, 'manual');
  assert.equal(ellipsis.body, 'Текст\n');
});

test('markdown: sanitizeUrl allows only http/https', () => {
  assert.deepEqual([...ALLOWED_LINK_PROTOCOLS], ['http:', 'https:']);
  assert.equal(sanitizeUrl('https://example.com/a?b=1#c'), 'https://example.com/a?b=1#c');
  assert.equal(sanitizeUrl('http://example.com'), 'http://example.com/');
  assert.equal(sanitizeUrl('  https://example.com/x  '), 'https://example.com/x');
  assert.equal(sanitizeUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeUrl('JaVaScRiPt:alert(1)'), null);
  assert.equal(sanitizeUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(sanitizeUrl('vbscript:msgbox(1)'), null);
  assert.equal(sanitizeUrl('mailto:user@example.com'), null);
  assert.equal(sanitizeUrl('//example.com/path'), null);
  assert.equal(sanitizeUrl(''), null);
  assert.equal(sanitizeUrl(null), null);
  assert.equal(sanitizeUrl(123), null);
});

test('markdown: AST parses blocks and inline wikilinks/links/formatting', () => {
  const source = [
    '# Заголовок [[note-a|Сосед]]',
    '',
    'Абзац с [[note-b]] и [сайт](https://example.com/path?x=1).',
    '',
    '**жирный** и *курсив* и `код`.',
    '',
    '- пункт один',
    '- пункт два',
    '',
    '1. первый',
    '2. второй',
    '',
    '> цитата',
    '',
    '```js',
    'const x = 1;',
    '```',
    '',
    '---',
  ].join('\n');

  const blocks = parseMarkdownDocument(source);
  assert.deepEqual(blocks.map((block) => block.type), [
    'heading',
    'paragraph',
    'paragraph',
    'list',
    'list',
    'blockquote',
    'codeblock',
    'hr',
  ]);
  assert.equal(blocks[0].level, 1);
  assert.ok(blocks[0].children.some((node) => node.type === 'wikilink' && node.id === 'note-a' && node.label === 'Сосед'));
  const inline = parseInlineMarkdown('[[id]] и **жирный**');
  assert.equal(inline[0].type, 'wikilink');
  assert.equal(inline[0].id, 'id');
  assert.equal(inline[0].label, 'id');
  assert.ok(inline.some((node) => node.type === 'strong'));
});

test('markdown: renderMarkdown builds safe DOM elements and wikilink buttons', () => {
  const doc = createFakeDocument();
  const fragment = renderMarkdown([
    '# Заголовок [[note-a|Сосед]]',
    '',
    'Абзац с [[note-b]] и [сайт](https://example.com/path?x=1).',
    '',
    '**жирный** и *курсив* и `код`.',
    '',
    '- пункт один',
    '- пункт два',
    '',
    '> цитата',
    '',
    '```js',
    'const x = 1;',
    '```',
  ].join('\n'), { document: doc });

  assert.equal(fragment.nodeType, 11);
  const heading = allElements(fragment, 'h1')[0];
  assert.ok(heading);
  assert.ok(heading.textContent.includes('Заголовок Сосед'));

  const buttons = allElements(fragment, 'button');
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0].getAttribute('type'), 'button');
  assert.equal(buttons[0].getAttribute('class'), 'wikilink');
  assert.equal(buttons[0].getAttribute('data-note-id'), 'note-a');
  assert.equal(buttons[0].textContent, 'Сосед');
  assert.equal(buttons[1].getAttribute('data-note-id'), 'note-b');
  assert.equal(buttons[1].textContent, 'note-b');

  const anchors = allElements(fragment, 'a');
  assert.equal(anchors.length, 1);
  assert.equal(anchors[0].getAttribute('href'), 'https://example.com/path?x=1');
  assert.equal(anchors[0].getAttribute('target'), '_blank');
  assert.equal(anchors[0].getAttribute('rel'), 'noopener noreferrer');
  assert.equal(anchors[0].textContent, 'сайт');

  assert.equal(allElements(fragment, 'strong')[0].textContent, 'жирный');
  assert.equal(allElements(fragment, 'em')[0].textContent, 'курсив');
  assert.equal(allElements(fragment, 'code')[0].textContent, 'код');
  assert.equal(allElements(fragment, 'ul')[0].childNodes.length, 2);
  assert.equal(allElements(fragment, 'blockquote')[0].textContent, 'цитата');
  assert.equal(allElements(fragment, 'pre')[0].textContent, 'const x = 1;');
});

test('markdown: XSS payloads stay text and dangerous URLs are neutralized', () => {
  const doc = createFakeDocument();
  const payload = [
    "<script>alert('xss')</script>",
    '',
    '<img src=x onerror="alert(1)">',
    '',
    '[плохая ссылка](javascript:alert(1))',
    '[data ссылка](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)',
    '[vb ссылка](vbscript:msgbox(1))',
    '[ok](https://example.com/" onmouseover="alert(1))',
    "[[evil' onmouseover='x|Метка]]",
    '',
    '<a href="javascript:alert(1)">raw anchor</a>',
    '<!-- comment -->',
  ].join('\n');

  const fragment = renderMarkdown(payload, { document: doc });

  assert.equal(allElements(fragment, 'script').length, 0);
  assert.equal(allElements(fragment, 'img').length, 0);
  for (const element of allElements(fragment)) {
    for (const [name, value] of element.attributes.entries()) {
      assert.ok(!name.toLowerCase().startsWith('on'), `unexpected event handler attribute ${name}`);
      assert.ok(!/^\s*(javascript|data|vbscript):/i.test(value), `dangerous attribute value in ${name}`);
    }
  }

  const text = fragment.textContent;
  assert.ok(text.includes("<script>alert('xss')</script>"));
  assert.ok(text.includes('<img src=x onerror="alert(1)">'));
  assert.ok(text.includes('<a href="javascript:alert(1)">raw anchor</a>'));
  assert.ok(text.includes('<!-- comment -->'));

  const anchors = allElements(fragment, 'a');
  assert.ok(anchors.every((anchor) => /^https?:\/\//i.test(anchor.getAttribute('href') || '')));
  assert.ok(!anchors.some((anchor) => anchor.textContent.includes('плохая ссылка')));
  assert.ok(!anchors.some((anchor) => anchor.textContent.includes('data ссылка')));
  assert.ok(!anchors.some((anchor) => anchor.textContent.includes('vb ссылка')));
  for (const anchor of anchors) {
    assert.equal(anchor.getAttribute('target'), '_blank');
    assert.equal(anchor.getAttribute('rel'), 'noopener noreferrer');
    assert.equal(anchor.getAttribute('onmouseover'), null);
  }

  const buttons = allElements(fragment, 'button');
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].getAttribute('data-note-id'), "evil' onmouseover='x");
  assert.equal(buttons[0].getAttribute('onmouseover'), null);
  assert.equal(buttons[0].textContent, 'Метка');
});

test('markdown: renderMarkdown marks missing wikilinks broken with existingIds', () => {
  const source = 'Ссылки: [[note-a|Сосед]] и [[note-b|Удалённая]] и [[note-c]].';
  const noMatching = createFakeDocument();
  const fragment = renderMarkdown(source, {
    document: noMatching,
    existingIds: new Set(['note-a', 'note-c']),
  });

  const buttons = allElements(fragment, 'button');
  assert.equal(buttons.length, 2);
  assert.deepEqual(
    buttons.map((button) => [button.getAttribute('data-note-id'), button.textContent]),
    [['note-a', 'Сосед'], ['note-c', 'note-c']],
  );
  for (const button of buttons) {
    assert.equal(button.getAttribute('class'), 'wikilink');
    assert.equal(button.getAttribute('data-broken-note-id'), null);
  }

  const broken = allElements(fragment, 'span');
  assert.equal(broken.length, 1);
  assert.equal(broken[0].getAttribute('class'), 'wikilink is-broken');
  assert.equal(broken[0].getAttribute('data-broken-note-id'), 'note-b');
  assert.equal(broken[0].getAttribute('data-note-id'), null);
  assert.equal(broken[0].getAttribute('title'), 'Заметка удалена или не найдена');
  assert.equal(broken[0].textContent, 'Удалённая');

  const mapFragment = renderMarkdown('[[note-a]] [[note-b]]', {
    document: createFakeDocument(),
    existingIds: new Map([['note-a', { id: 'note-a' }]]),
  });
  assert.equal(allElements(mapFragment, 'button').length, 1);
  assert.equal(allElements(mapFragment, 'button')[0].getAttribute('data-note-id'), 'note-a');
  assert.equal(allElements(mapFragment, 'span').length, 1);
  assert.equal(allElements(mapFragment, 'span')[0].getAttribute('data-broken-note-id'), 'note-b');

  const arrayFragment = renderMarkdown('[[note-a]] [[note-b]]', {
    document: createFakeDocument(),
    existingIds: ['note-b'],
  });
  assert.equal(allElements(arrayFragment, 'button').length, 1);
  assert.equal(allElements(arrayFragment, 'button')[0].getAttribute('data-note-id'), 'note-b');
  assert.equal(allElements(arrayFragment, 'span').length, 1);
  assert.equal(allElements(arrayFragment, 'span')[0].getAttribute('data-broken-note-id'), 'note-a');

  const emptyFragment = renderMarkdown('[[note-a|Метка]]', {
    document: createFakeDocument(),
    existingIds: new Set(),
  });
  assert.equal(allElements(emptyFragment, 'button').length, 0);
  const emptyBroken = allElements(emptyFragment, 'span');
  assert.equal(emptyBroken.length, 1);
  assert.equal(emptyBroken[0].getAttribute('class'), 'wikilink is-broken');
  assert.equal(emptyBroken[0].getAttribute('data-broken-note-id'), 'note-a');
  assert.equal(emptyBroken[0].getAttribute('title'), 'Заметка удалена или не найдена');
  assert.equal(emptyBroken[0].textContent, 'Метка');
});

test('markdown: broken wikilinks keep XSS payloads as inert text', () => {
  const payload = "[[evil' onmouseover='x|Метка]] [[<img src=x onerror=alert(1)>]]";
  const fragment = renderMarkdown(payload, {
    document: createFakeDocument(),
    existingIds: new Set(),
  });
  assert.equal(allElements(fragment, 'button').length, 0);
  assert.equal(allElements(fragment, 'img').length, 0);
  assert.equal(allElements(fragment, 'script').length, 0);
  const spans = allElements(fragment, 'span');
  assert.equal(spans.length, 2);
  assert.equal(spans[0].getAttribute('data-broken-note-id'), "evil' onmouseover='x");
  assert.equal(spans[0].getAttribute('onmouseover'), null);
  assert.equal(spans[0].textContent, 'Метка');
  assert.equal(spans[1].getAttribute('data-broken-note-id'), '<img src=x onerror=alert(1)>');
  assert.equal(spans[1].getAttribute('title'), 'Заметка удалена или не найдена');
  assert.equal(spans[1].textContent, '<img src=x onerror=alert(1)>');
  for (const element of allElements(fragment)) {
    for (const [name, value] of element.attributes.entries()) {
      assert.ok(!name.toLowerCase().startsWith('on'), `unexpected event handler attribute ${name}`);
      assert.ok(!/^\s*(javascript|data|vbscript):/i.test(value), `dangerous attribute value in ${name}`);
    }
  }
});

test('markdown: wikilinks stay buttons when existingIds is omitted or null', () => {
  for (const options of [{}, { existingIds: null }, { existingIds: undefined }]) {
    const fragment = renderMarkdown('[[note-a|Сосед]]', {
      document: createFakeDocument(),
      ...options,
    });
    assert.equal(allElements(fragment, 'button').length, 1);
    assert.equal(allElements(fragment, 'button')[0].getAttribute('data-note-id'), 'note-a');
    assert.equal(allElements(fragment, 'span').length, 0);
  }
});

test('markdown: string existingIds is ignored and wikilinks stay buttons', () => {
  const fragment = renderMarkdown('[[note-a|Сосед]] [[a]]', {
    document: createFakeDocument(),
    existingIds: 'abc',
  });
  const buttons = allElements(fragment, 'button');
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0].getAttribute('data-note-id'), 'note-a');
  assert.equal(buttons[0].textContent, 'Сосед');
  assert.equal(buttons[1].getAttribute('data-note-id'), 'a');
  assert.equal(buttons[1].textContent, 'a');
  assert.equal(allElements(fragment, 'span').length, 0);
});

test('markdown: renderMarkdown requires a document', () => {
  const previous = globalThis.document;
  try {
    delete globalThis.document;
    assert.throws(() => renderMarkdown('текст'), /DOM document/);
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});
