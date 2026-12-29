const TRANSLITERATION = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
  х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  і: 'i', ї: 'yi', є: 'ye', ґ: 'g', ў: 'u',
};

export const INBOX_SOURCES = Object.freeze(['telegram', 'youtube', 'web', 'manual']);
export const INBOX_DEVICES = Object.freeze(['phone', 'pc', 'ui', 'bot']);

function pad2(value) {
  return String(value).padStart(2, '0');
}

function toValidDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error('Некорректная дата для inbox-файла');
  }
  return date;
}

function asciiFromChar(char) {
  if (Object.prototype.hasOwnProperty.call(TRANSLITERATION, char)) {
    return TRANSLITERATION[char];
  }
  const decomposed = char.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  return /^[a-z0-9]+$/.test(decomposed) ? decomposed : '-';
}

export function slugify(input, maxLength = 48) {
  const limit = Number.isFinite(maxLength) && maxLength > 0 ? Math.floor(maxLength) : 48;
  const text = String(input ?? '').toLowerCase();
  let mapped = '';
  for (const char of text) {
    mapped += asciiFromChar(char);
  }
  let slug = mapped.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (slug.length > limit) {
    slug = slug.slice(0, limit).replace(/-+$/g, '');
  }
  if (!slug) return 'fragment';
  if (!/^[a-z0-9]/.test(slug)) {
    slug = slug.replace(/^[^a-z0-9]+/, '');
  }
  return slug || 'fragment';
}

export function formatLocalDate(dateInput = new Date()) {
  const date = toValidDate(dateInput);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function formatLocalTimestamp(dateInput = new Date()) {
  const date = toValidDate(dateInput);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
}

export function formatLocalIso(dateInput = new Date()) {
  const date = toValidDate(dateInput);
  const datePart = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  const timePart = `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absolute = Math.abs(offsetMinutes);
  const offset = `${sign}${pad2(Math.floor(absolute / 60))}:${pad2(absolute % 60)}`;
  return `${datePart}T${timePart}${offset}`;
}

function deriveSlug({ text, url, note }) {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const candidate = lines[0] || String(url ?? '').trim() || String(note ?? '').trim() || 'fragment';
  return slugify(candidate);
}

export function buildInboxFilename(options = {}) {
  const date = toValidDate(options.date ?? new Date());
  const slug = options.slug ? slugify(options.slug) : deriveSlug(options);
  return `${formatLocalTimestamp(date)}-${slug}.md`;
}

export function yamlScalar(value) {
  const text = String(value ?? '');
  const plainSafe = /^[A-Za-z0-9_./+:-]+$/.test(text)
    && !text.startsWith('-')
    && !text.includes(': ')
    && !text.endsWith(':')
    && !['true', 'false', 'null', 'yes', 'no', 'on', 'off', '~'].includes(text.toLowerCase());
  if (plainSafe) return text;
  return JSON.stringify(text);
}

export function buildInboxFrontmatter(options = {}) {
  const source = options.source === undefined || options.source === null || options.source === ''
    ? 'manual'
    : String(options.source);
  const device = options.device === undefined || options.device === null || options.device === ''
    ? 'ui'
    : String(options.device);
  if (!INBOX_SOURCES.includes(source)) {
    throw new Error(`Недопустимый source: ${source}. Разрешено: ${INBOX_SOURCES.join(', ')}`);
  }
  if (!INBOX_DEVICES.includes(device)) {
    throw new Error(`Недопустимый device: ${device}. Разрешено: ${INBOX_DEVICES.join(', ')}`);
  }
  const created = options.created instanceof Date || typeof options.created === 'number'
    ? formatLocalIso(options.created)
    : String(options.created ?? '').trim();
  if (!created) {
    throw new Error('Не указано поле created');
  }
  const lines = [
    `source: ${yamlScalar(source)}`,
    `device: ${yamlScalar(device)}`,
    `created: ${yamlScalar(created)}`,
  ];
  const url = String(options.url ?? '').trim();
  if (url) lines.push(`url: ${yamlScalar(url)}`);
  const note = String(options.note ?? '').trim();
  if (note) lines.push(`note: ${yamlScalar(note)}`);
  return `---\n${lines.join('\n')}\n---`;
}

export function buildInboxFile(options = {}) {
  const text = String(options.text ?? '');
  if (!text.trim()) {
    throw new Error('Текст фрагмента не может быть пустым');
  }
  const date = toValidDate(options.date ?? new Date());
  const source = options.source === undefined || options.source === null || options.source === ''
    ? 'manual'
    : String(options.source);
  const device = options.device === undefined || options.device === null || options.device === ''
    ? 'ui'
    : String(options.device);
  const url = String(options.url ?? '').trim();
  const note = String(options.note ?? '').trim();
  const created = formatLocalIso(date);
  const slug = options.slug ? slugify(options.slug) : deriveSlug({ text, url, note });
  const filename = `${formatLocalTimestamp(date)}-${slug}.md`;
  const frontmatter = buildInboxFrontmatter({ source, device, created, url, note });
  const content = `${frontmatter}\n\n${text}`;
  return { filename, content, frontmatter, body: text, created, source, device, slug, url, note };
}
