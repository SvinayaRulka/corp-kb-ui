export const ALLOWED_LINK_PROTOCOLS = Object.freeze(['http:', 'https:']);

function normalizeNewlines(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n');
}

export function sanitizeUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_LINK_PROTOCOLS.includes(parsed.protocol)) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function stripInlineComment(value) {
  let quote = null;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (quote) {
      if (quote === '"' && char === '\\') {
        index += 1;
        continue;
      }
      if (char === quote) {
        if (quote === "'" && value[index + 1] === "'") {
          index += 1;
          continue;
        }
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '#' && (index === 0 || /\s/.test(value[index - 1]))) {
      return value.slice(0, index).trim();
    }
  }
  return value.trim();
}

function unescapeDoubleQuoted(content) {
  return content.replace(/\\(u[0-9a-fA-F]{4}|["\\/bfnrt])/g, (match, code) => {
    if (code.startsWith('u')) {
      return String.fromCharCode(parseInt(code.slice(1), 16));
    }
    switch (code) {
      case '"': return '"';
      case '\\': return '\\';
      case '/': return '/';
      case 'b': return '\b';
      case 'f': return '\f';
      case 'n': return '\n';
      case 'r': return '\r';
      case 't': return '\t';
      default: return code;
    }
  });
}

function splitFlowList(inner) {
  const items = [];
  let current = '';
  let quote = null;
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index];
    if (quote) {
      current += char;
      if (quote === '"' && char === '\\' && index + 1 < inner.length) {
        current += inner[index + 1];
        index += 1;
        continue;
      }
      if (char === quote) {
        if (quote === "'" && inner[index + 1] === "'") {
          current += inner[index + 1];
          index += 1;
          continue;
        }
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === ',') {
      items.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  items.push(current);
  return items.map((item) => item.trim()).filter(Boolean);
}

function parseScalar(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return unescapeDoubleQuoted(trimmed.slice(1, -1));
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    return splitFlowList(inner).map((item) => parseScalar(item));
  }
  return trimmed;
}

function parseBlockValue(blockLines) {
  const contentLines = blockLines.filter((line) => line.trim() !== '');
  if (contentLines.length === 0) return '';
  const isDashLine = (line) => /^\s*-\s*/.test(line) || /^\s*-\s*$/.test(line);
  const isObjectList = contentLines.some((line) => /^\s*-\s+[A-Za-z0-9_-]+\s*:/.test(line));
  if (contentLines.every(isDashLine) && !isObjectList) {
    return contentLines
      .map((line) => {
        const match = /^\s*-\s*(.*)$/.exec(line);
        return parseScalar(stripInlineComment(match ? match[1] : ''));
      })
      .filter((value) => value !== '');
  }
  const items = [];
  let current = null;
  for (const rawLine of contentLines) {
    const dashMatch = /^\s*-\s*(.*)$/.exec(rawLine);
    if (dashMatch) {
      if (current !== null) {
        items.push(current);
        current = null;
      }
      const rest = stripInlineComment(dashMatch[1]);
      if (!rest) {
        current = {};
        continue;
      }
      const keyValue = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(rest);
      if (keyValue) {
        current = {};
        const valueText = keyValue[2].trim();
        current[keyValue[1]] = valueText ? parseScalar(valueText) : '';
      } else {
        items.push(parseScalar(rest));
      }
      continue;
    }
    const keyValue = /^\s*([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(rawLine);
    if (keyValue && current && typeof current === 'object') {
      const valueText = stripInlineComment(keyValue[2]);
      current[keyValue[1]] = valueText ? parseScalar(valueText) : '';
    }
  }
  if (current !== null) items.push(current);
  return items;
}

function normalizeList(value) {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (value === undefined || value === null || value === '') return [];
  const text = String(value).trim();
  return text ? [text] : [];
}

function normalizeRelated(value) {
  if (!Array.isArray(value)) return [];
  const result = [];
  for (const item of value) {
    if (item && typeof item === 'object') {
      const id = String(item.id ?? '').trim();
      if (!id) continue;
      result.push({ id, why: String(item.why ?? '').trim() });
    } else if (typeof item === 'string' && item.trim()) {
      result.push({ id: item.trim(), why: '' });
    }
  }
  return result;
}

function normalizeFrontmatterData(data) {
  const normalized = { ...data };
  if ('tags' in normalized) normalized.tags = normalizeList(normalized.tags);
  if ('entities' in normalized) normalized.entities = normalizeList(normalized.entities);
  if ('related' in normalized) normalized.related = normalizeRelated(normalized.related);
  return normalized;
}

function parseFrontmatterBlock(lines) {
  const data = {};
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim() || /^\s*#/.test(line)) {
      index += 1;
      continue;
    }
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) {
      index += 1;
      continue;
    }
    const key = match[1];
    const rest = stripInlineComment(match[2]);
    if (rest === '') {
      const blockLines = [];
      let next = index + 1;
      while (next < lines.length) {
        const candidate = lines[next];
        if (!candidate.trim()) {
          next += 1;
          continue;
        }
        if (/^\s+/.test(candidate)) {
          blockLines.push(candidate);
          next += 1;
          continue;
        }
        break;
      }
      data[key] = blockLines.length > 0 ? parseBlockValue(blockLines) : '';
      index = next;
      continue;
    }
    data[key] = parseScalar(rest);
    index += 1;
  }
  return normalizeFrontmatterData(data);
}

export function parseFrontmatter(source) {
  const normalized = normalizeNewlines(source);
  const lines = normalized.split('\n');
  if (lines[0].trim() !== '---') {
    return { data: {}, body: normalized, hasFrontmatter: false };
  }
  let closing = -1;
  for (let index = 1; index < lines.length; index += 1) {
    const trimmed = lines[index].trim();
    if (trimmed === '---' || trimmed === '...') {
      closing = index;
      break;
    }
  }
  if (closing === -1) {
    return { data: {}, body: normalized, hasFrontmatter: false };
  }
  const data = parseFrontmatterBlock(lines.slice(1, closing));
  let body = lines.slice(closing + 1).join('\n');
  if (body.startsWith('\n')) body = body.slice(1);
  return { data, body, hasFrontmatter: true };
}

function parseInline(text, depth = 0) {
  const source = String(text ?? '');
  if (depth > 8) return source ? [{ type: 'text', text: source }] : [];
  const nodes = [];
  let buffer = '';
  let index = 0;

  const flush = () => {
    if (buffer) {
      nodes.push({ type: 'text', text: buffer });
      buffer = '';
    }
  };

  while (index < source.length) {
    const char = source[index];

    if (char === '\n') {
      flush();
      nodes.push({ type: 'break' });
      index += 1;
      continue;
    }

    if (char === '[' && source[index + 1] === '[') {
      const end = source.indexOf(']]', index + 2);
      if (end !== -1) {
        const inner = source.slice(index + 2, end);
        if (!inner.includes('\n') && !inner.includes('[') && inner.trim()) {
          const parts = inner.split('|');
          const id = parts[0].trim();
          const label = parts.slice(1).join('|').trim();
          if (id) {
            flush();
            nodes.push({ type: 'wikilink', id, label: label || id });
            index = end + 2;
            continue;
          }
        }
      }
    }

    if (char === '`') {
      const end = source.indexOf('`', index + 1);
      if (end !== -1) {
        flush();
        nodes.push({ type: 'code', text: source.slice(index + 1, end) });
        index = end + 1;
        continue;
      }
    }

    if (char === '[' && source[index + 1] !== '[') {
      const labelEnd = source.indexOf('](', index + 1);
      if (labelEnd !== -1) {
        const urlEnd = source.indexOf(')', labelEnd + 2);
        if (urlEnd !== -1) {
          const label = source.slice(index + 1, labelEnd);
          const rawUrl = source.slice(labelEnd + 2, urlEnd).trim();
          if (!label.includes('\n') && !rawUrl.includes('\n')) {
            flush();
            const children = parseInline(label, depth + 1);
            const href = sanitizeUrl(rawUrl);
            if (href) {
              nodes.push({ type: 'link', href, children });
            } else {
              nodes.push(...children);
            }
            index = urlEnd + 1;
            continue;
          }
        }
      }
    }

    if (char === '*' || char === '_') {
      const isDouble = source[index + 1] === char;
      if (isDouble) {
        const marker = char + char;
        const end = source.indexOf(marker, index + 2);
        if (end > index + 2) {
          const inner = source.slice(index + 2, end);
          if (inner.trim()) {
            flush();
            nodes.push({ type: 'strong', children: parseInline(inner, depth + 1) });
            index = end + 2;
            continue;
          }
        }
      } else {
        const previous = source[index - 1] || '';
        const next = source[index + 1] || '';
        const intrawordUnderscore = char === '_'
          && /[A-Za-z0-9]/.test(previous)
          && /[A-Za-z0-9]/.test(next);
        if (!intrawordUnderscore && next && !/\s/.test(next)) {
          const end = source.indexOf(char, index + 1);
          if (end > index + 1) {
            const inner = source.slice(index + 1, end);
            const beforeEnd = source[end - 1] || '';
            if (inner.trim() && !/\s/.test(beforeEnd)) {
              flush();
              nodes.push({ type: 'em', children: parseInline(inner, depth + 1) });
              index = end + 1;
              continue;
            }
          }
        }
      }
    }

    buffer += char;
    index += 1;
  }
  flush();
  return nodes;
}

export function parseInlineMarkdown(text) {
  return parseInline(text);
}

const BLOCK_START = /^(\s*```|#{1,6}\s+|\s*>|\s*[-*+]\s+|\s*\d+[.)]\s+|\s*(?:[-*_]\s*){3,}$)/;

function parseMarkdown(source) {
  const normalized = normalizeNewlines(source);
  const lines = normalized.split('\n');
  const blocks = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }

    if (/^\s*```/.test(line)) {
      const codeLines = [];
      index += 1;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
        codeLines.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push({ type: 'codeblock', text: codeLines.join('\n') });
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading[1].length,
        children: parseInline(heading[2].trim()),
      });
      index += 1;
      continue;
    }

    if (/^\s*(?:[-*_]\s*){3,}$/.test(line)) {
      blocks.push({ type: 'hr' });
      index += 1;
      continue;
    }

    if (/^\s*>/.test(line)) {
      const quoteLines = [];
      while (index < lines.length && /^\s*>/.test(lines[index])) {
        quoteLines.push(lines[index].replace(/^\s*>\s?/, ''));
        index += 1;
      }
      blocks.push({ type: 'blockquote', children: parseInline(quoteLines.join('\n')) });
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) {
        let itemText = lines[index].replace(/^\s*[-*+]\s+/, '');
        index += 1;
        while (
          index < lines.length
          && lines[index].trim()
          && !/^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[index])
          && !/^\s*>/.test(lines[index])
          && !/^#{1,6}\s+/.test(lines[index])
          && !/^\s*```/.test(lines[index])
        ) {
          itemText += `\n${lines[index].trim()}`;
          index += 1;
        }
        items.push(parseInline(itemText));
      }
      blocks.push({ type: 'list', ordered: false, items });
      continue;
    }

    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items = [];
      while (index < lines.length && /^\s*\d+[.)]\s+/.test(lines[index])) {
        let itemText = lines[index].replace(/^\s*\d+[.)]\s+/, '');
        index += 1;
        while (
          index < lines.length
          && lines[index].trim()
          && !/^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[index])
          && !/^\s*>/.test(lines[index])
          && !/^#{1,6}\s+/.test(lines[index])
          && !/^\s*```/.test(lines[index])
        ) {
          itemText += `\n${lines[index].trim()}`;
          index += 1;
        }
        items.push(parseInline(itemText));
      }
      blocks.push({ type: 'list', ordered: true, items });
      continue;
    }

    const paragraphLines = [];
    while (index < lines.length && lines[index].trim() && !BLOCK_START.test(lines[index])) {
      paragraphLines.push(lines[index]);
      index += 1;
    }
    if (paragraphLines.length === 0) {
      paragraphLines.push(line);
      index += 1;
    }
    blocks.push({ type: 'paragraph', children: parseInline(paragraphLines.join('\n')) });
  }

  return blocks;
}

export function parseMarkdownDocument(source) {
  return parseMarkdown(source);
}

function normalizeExistingIds(existingIds) {
  if (existingIds === undefined || existingIds === null) return null;
  if (typeof existingIds === 'string') return null;
  if (typeof existingIds.has === 'function') return existingIds;
  if (Array.isArray(existingIds)) return new Set(existingIds);
  if (typeof existingIds[Symbol.iterator] === 'function') return new Set(existingIds);
  return null;
}

function appendInline(parent, nodes, doc, existingIds = null) {
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        parent.appendChild(doc.createTextNode(node.text));
        break;
      case 'break':
        parent.appendChild(doc.createElement('br'));
        break;
      case 'strong': {
        const strong = doc.createElement('strong');
        appendInline(strong, node.children, doc, existingIds);
        parent.appendChild(strong);
        break;
      }
      case 'em': {
        const em = doc.createElement('em');
        appendInline(em, node.children, doc, existingIds);
        parent.appendChild(em);
        break;
      }
      case 'code': {
        const code = doc.createElement('code');
        code.textContent = node.text;
        parent.appendChild(code);
        break;
      }
      case 'link': {
        const href = sanitizeUrl(node.href);
        if (href) {
          const anchor = doc.createElement('a');
          anchor.setAttribute('href', href);
          anchor.setAttribute('target', '_blank');
          anchor.setAttribute('rel', 'noopener noreferrer');
          appendInline(anchor, node.children, doc, existingIds);
          parent.appendChild(anchor);
        } else {
          appendInline(parent, node.children, doc, existingIds);
        }
        break;
      }
      case 'wikilink': {
        const text = node.label || node.id;
        const isBroken = Boolean(existingIds) && !existingIds.has(node.id);
        if (isBroken) {
          const span = doc.createElement('span');
          span.setAttribute('class', 'wikilink is-broken');
          span.setAttribute('data-broken-note-id', node.id);
          span.setAttribute('title', 'Заметка удалена или не найдена');
          span.textContent = text;
          parent.appendChild(span);
          break;
        }
        const button = doc.createElement('button');
        button.setAttribute('type', 'button');
        button.setAttribute('class', 'wikilink');
        button.setAttribute('data-note-id', node.id);
        button.textContent = text;
        parent.appendChild(button);
        break;
      }
      default:
        if (node.text) parent.appendChild(doc.createTextNode(node.text));
        break;
    }
  }
}

function renderBlock(block, doc, existingIds = null) {
  switch (block.type) {
    case 'heading': {
      const heading = doc.createElement(`h${block.level}`);
      appendInline(heading, block.children, doc, existingIds);
      return heading;
    }
    case 'paragraph': {
      const paragraph = doc.createElement('p');
      appendInline(paragraph, block.children, doc, existingIds);
      return paragraph;
    }
    case 'blockquote': {
      const quote = doc.createElement('blockquote');
      appendInline(quote, block.children, doc, existingIds);
      return quote;
    }
    case 'list': {
      const list = doc.createElement(block.ordered ? 'ol' : 'ul');
      for (const item of block.items) {
        const listItem = doc.createElement('li');
        appendInline(listItem, item, doc, existingIds);
        list.appendChild(listItem);
      }
      return list;
    }
    case 'codeblock': {
      const pre = doc.createElement('pre');
      const code = doc.createElement('code');
      code.textContent = block.text;
      pre.appendChild(code);
      return pre;
    }
    case 'hr':
      return doc.createElement('hr');
    default: {
      const paragraph = doc.createElement('p');
      if (block.text) paragraph.textContent = block.text;
      return paragraph;
    }
  }
}

export function renderMarkdown(markdown, options = {}) {
  const doc = options.document || (typeof document !== 'undefined' ? document : null);
  if (!doc) throw new Error('DOM document недоступен');
  const existingIds = normalizeExistingIds(options.existingIds);
  const fragment = doc.createDocumentFragment();
  for (const block of parseMarkdown(markdown)) {
    fragment.appendChild(renderBlock(block, doc, existingIds));
  }
  return fragment;
}
