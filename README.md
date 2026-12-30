# corp-kb-ui

Приватный PWA-интерфейс «Пустая оболочка + PAT» для личной базы знаний
`SvinayaRulka/corp-kb`.

Репозиторий `SvinayaRulka/corp-kb-ui` **публичный**, но не содержит ни одной
личной заметки, токена, секрета или персональных данных. Здесь только
статическая оболочка: HTML, CSS, ES-модули, иконки и Service Worker. Все данные
живут в приватном репозитории `SvinayaRulka/corp-kb` и на конкретном устройстве
пользователя.

## Архитектура

- **Без сборки и зависимостей.** Чистый статический фронтенд без сборщиков,
  `node_modules` и сторонних CDN/шрифтов/аналитики. GitHub Pages отдаёт корень
  ветки `main` напрямую (`.nojekyll`).
- **Пустая оболочка.** До ввода PAT интерфейс не содержит данных: экран входа
  показывает только форму для Fine-grained PAT, owner/repo/branch и подсказку о
  правах.
- **Прямой доступ к GitHub REST API.** Браузер обращается к
  `https://api.github.com` с заголовком `Authorization: Bearer <PAT>`:
  - читает `graph.json` и заметки (`notes/*.md`) через Contents API, а для
    файлов больше 1 МБ — через Git Blobs API по `sha`;
  - создаёт фрагменты в `inbox/YYYY-MM-DD-HHMMSS-<slug>.md`;
  - обновляет заметки через `PUT` со строгим `sha` (оптимистичная блокировка);
  - удаляет заметки через `DELETE` со строгим `sha` (при `409 Conflict` удаление
    не повторяется);
  - запускает workflow `ingest.yml` (`workflow_dispatch`) и опрашивает его
    прогон до статуса `completed`.
- **Локальное хранение.** Конфигурация и PAT — в `localStorage` под ключом
  `corp_kb_config_v1`. Кеш `graph.json`, заметки и офлайн-очередь — в
  IndexedDB `corp-kb-ui-db` (хранилища `meta`, `notes`, `outbox`). При
  изменении `generated_at` или `sha` в `graph.json` кеш заметок инвалидируется.
- **Офлайн-очередь.** Если сети нет или запрос упал с сетевой ошибкой,
  фрагмент сохраняется в `outbox` IndexedDB и отправляется при появлении сети,
  по кнопке «Очередь» или при событии `online`.
- **Сброс.** «Выйти / Сбросить PAT» полностью очищает `localStorage`
  (`corp_kb_*`) и все хранилища IndexedDB: PAT, кеш и офлайн-очередь удаляются
  с устройства.

### Service Worker

`sw.js` кеширует только статическую оболочку (HTML, CSS, manifest, иконки,
JS-модули). Запросы к другим origin, включая `https://api.github.com`, Service
Worker не обрабатывает и не кладёт в Cache Storage: данные приходят только в
IndexedDB и стираются при сбросе PAT.

При обновлении статической оболочки увеличивайте `CACHE_NAME` в `sw.js`
(например, `corp-kb-ui-shell-v3` → `corp-kb-ui-shell-v4`): новый Service Worker
скачает свежие файлы в новый кеш, а на событии `activate` удалит старый.

## CSP и безопасность

Страница `index.html` задаёт строгую Content Security Policy через meta:

```
default-src 'self'; connect-src https://api.github.com; img-src 'self' data:; style-src 'self'; script-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'
```

- Нет `'unsafe-inline'` и `'unsafe-eval'`, нет inline-скриптов, inline-стилей и
  inline-обработчиков событий.
- Разрешены только собственные ресурсы и соединения с `https://api.github.com`.
- Markdown рендерится в DOM-узлы через `createElement`/`textContent`/`setAttribute`
  без `innerHTML`; сырой HTML остаётся текстом. Ссылки допускаются только со
  схемами `http:` и `https:`, открываются с `rel="noopener noreferrer"` и
  `target="_blank"`. `[[id|Заголовок]]` и `[[id]]` превращаются в кнопки
  перехода по заметкам; если целевой `id` отсутствует в `graph.json`, ссылка
  рендерится как неактивный `<span class="wikilink is-broken">` без перехода и
  без лишнего `404`-запроса.
- В репозитории нет заметок, токенов, секретов и внешних шрифтов/скриптов.
- Директива `frame-ancestors` намеренно не указана в meta-CSP: по спецификации
  CSP браузеры игнорируют её в `<meta>`, она работает только в HTTP-заголовке,
  а GitHub Pages не позволяет настроить произвольные заголовки для статики.

## Как выпустить Fine-grained PAT

Токен нужен только для `SvinayaRulka/corp-kb`:

1. GitHub → Settings → Developer settings → Personal access tokens →
   Fine-grained tokens → **Generate new token**.
2. **Resource owner:** `SvinayaRulka`.
3. **Repository access:** Only select repositories → `SvinayaRulka/corp-kb`.
4. **Repository permissions:**
   - **Contents: Read and write** — чтение `graph.json`/заметок, запись в
     `inbox/`, правка заметок;
   - **Actions: Read and write** — запуск `ingest.yml` и чтение статуса
     workflow runs.
   - **Metadata: Read-only** добавляется автоматически.
5. Сгенерировать токен и вставить его в форму входа в приложении. Токен
   сохраняется только в `localStorage` этого устройства и не попадает в
   репозиторий.

Если токен скомпрометирован — отзовите его в GitHub и сбросьте PAT в
приложении (кнопка «Выйти / Сбросить PAT»).

## Включение GitHub Pages

1. Репозиторий `SvinayaRulka/corp-kb-ui` → Settings → Pages.
2. **Build and deployment:** Deploy from a branch.
3. **Branch:** `main`, folder `/ (root)` → Save.
4. Откройте выданный HTTPS-адрес. Файл `.nojekyll` уже в корне, поэтому
   статика отдаётся как есть. PWA-манифест и иконки подключены; приложение можно
   установить на домашний экран.

## Возможности интерфейса

- **Вход:** экран пустой оболочки с формой PAT, проверкой `graph.json` через
  GitHub API и подсказкой по правам.
- **Список заметок:** многословный регистронезависимый поиск по `id`, `title`,
  `summary`, `topic`, `tags`, `entities`; фильтры по теме, тегу, сущности, типу
  и статусу; сортировка по релевантности и дате; фасеты с количеством.
- **Заметка:** метаданные frontmatter, безопасный Markdown, кликабельные
  `[[wikilinks]]`, секции «Исходящие связи» и «Входящие (backlinks)»,
  интерактивный SVG-мини-граф соседей (клик по узлу открывает заметку).
- **Редактор:** правка Markdown и сохранение по `sha`. При `409 Conflict`
  показывается панель разрешения конфликта: ваша версия и свежая версия из
  GitHub `main`, копирование своей версии, сознательное сохранение поверх с
  новым `sha` или отмена локальных правок.
- **Удаление заметки:** кнопка «Удалить» в карточке заметки (доступна при
  наличии `sha` и онлайн). Диалог подтверждения показывает заголовок, `id` и
  входящие ссылки: `related` очистятся автоматически при пересборке
  `graph.json`, ручные `[[wikilinks]]` останутся в тексте соседних заметок с
  предупреждением. Удаление идёт через GitHub `DELETE` с проверкой `sha`; при
  `409 Conflict` показывается сообщение, удаление не повторяется. После успеха
  заметка удаляется из локального кеша и оптимистично из графа, затем
  запускается `ingest.yml`. Если GitHub Actions недоступен или прогон упал,
  заметка остаётся удалённой из `main`, а `graph.json` и ссылки соседей
  дочистятся при ближайшем `kb ingest` на ПК или cron.
- **Битые `[[wikilinks]]`:** ссылки на отсутствующие в `graph.json` заметки
  отображаются приглушённым неактивным `<span class="wikilink is-broken">` и не
  отправляют `404`-запросы при клике.
- **Быстрый захват:** фрагмент, необязательные `url` и `note`, выбор `source`
  (`manual`/`web`/`telegram`/`youtube`) и `device` (`ui`/`phone`/`pc`).
  Формируется файл `inbox/YYYY-MM-DD-HHMMSS-<slug>.md` с YAML frontmatter;
  офлайн или при сетевой ошибке запись уходит в очередь.
- **Разбор:** кнопка «Разобрать» запускает `ingest.yml` и показывает прогресс
  (`queued` → `in_progress` → `completed`), после успеха обновляет `graph.json`.
- **Тема:** светлая/тёмная через `prefers-color-scheme` и переключатель
  (авто/светлая/тёмная).

## Локальный запуск и тесты

ES-модули требуют HTTP (не `file://`):

```bash
python3 -m http.server 8080
```

Тесты лежат в `tests/*.test.js` и используют только встроенные модули Node
(`node:test`, `node:assert/strict`), без `npm install`, `package.json`,
`package-lock.json` и `node_modules` (достаточно Node 26+):

```bash
node --test
node --test tests/app.test.js
for f in js/*.js sw.js tests/*.test.js tests/dom-shim.js; do node --check "$f" || exit 1; done
```

Проверка синтаксиса в fish:

```fish
for f in js/*.js sw.js tests/*.test.js tests/dom-shim.js; node --check $f; end
```

`tests/storage.test.js` проверяет настоящий `IdbBackend` через компактный
встроенный шим `IDBFactory` без внешних зависимостей: открытие и апгрейд
хранилищ `meta`/`notes`/`outbox` (включая `autoIncrement`), чтение/запись/удаление,
инвалидацию кеша по `generated_at`/`sha`, FIFO-очередь, `wipeAll`, сброс
`dbPromise` при ошибке/блокировке открытия и закрытие соединения на
`onversionchange`.

`tests/app.test.js` запускает `js/app.js` на реальном `index.html` через
минимальный встроенный DOM-шим `tests/dom-shim.js`: пустой экран входа без PAT и
без сетевых запросов, вход с загрузкой `graph.json`, поиск и все фильтры,
открытие заметки, переход по `[[wikilink]]` и SVG-узлу мини-графа, отклонение
недопустимого `node.path`, редактирование и разрешение `409 Conflict` со свежей
версией и перезаписью по новому `sha`, удаление заметки с диалогом входящих
ссылок, очисткой кеша/графа и запуском `ingest.yml` (включая безопасный стоп на
`409 Conflict` и мягкий фолбэк при недоступности Actions), клик по битому
`[[wikilink]]` без сетевых запросов, быстрый захват онлайн и офлайн-очередь с
автоотправкой по событию `online`, `runIngest` кнопкой «Разобрать» до
`completed` с обновлением `graph.json`, таймаут/отмену ingest и полную очистку
редактора, конфликта, диалога удаления, фильтров, темы и хранилищ при выходе.

Остальные тесты покрывают Base64 UTF-8, контракт `inbox/`, поиск и фасеты,
frontmatter и безопасный Markdown/XSS, мини-граф, GitHub API (включая 409
Conflict, fallback на Git Blobs, allowlist путей и polling ingest с таймаутом),
а также статический аудит CSP/секретов/Service Worker.

## Структура

```
index.html          экран входа и основного приложения, строгий CSP
styles.css          адаптивные стили, светлая/тёмная тема, safe-area
manifest.json       Web App Manifest
sw.js               Service Worker (кеш только статической оболочки)
.nojekyll           отключение Jekyll на GitHub Pages
js/
  app.js            composition root: состояние, вход/выход и связывание контроллеров
  app-ui.js         DOM-хелперы, тема, статусы и общие метки
  app-sync.js       загрузка графа, офлайн-очередь и ingest
  app-notes.js      граф, фильтры и отображение заметок/связей
  app-delete.js     удаление заметки и фоновая пересборка графа
  app-editor.js     редактор, конфликты версий и быстрый захват
  base64.js         UTF-8 Base64 encode/decode
  github.js         GitHub REST API клиент и polling workflow
  inbox.js          имя файла inbox/ и YAML frontmatter
  search.js         поиск, фильтры, сортировка, фасеты
  markdown.js       frontmatter и безопасный рендер Markdown
  graph.js          модель соседей и SVG-мини-граф
  storage.js        IndexedDB + localStorage, кеш и офлайн-очередь
icons/
  icon.svg          векторная иконка
  icon-192.png      PNG 192×192
  icon-512.png      PNG 512×512
tests/              тесты node:test, встроенные IDBFactory- и DOM-шимы
```

## Ограничения

- Нет серверной части: браузер обращается к GitHub API напрямую, поэтому
  требуется доступ к `api.github.com` и корректные права PAT.
- PAT хранится на устройстве в `localStorage` — используйте отдельный
  Fine-grained PAT с минимальными правами и сбрасывайте его при потере
  устройства.
- Правки сохраняются сразу в `main` через Contents API; при параллельном
  изменении срабатывает `409 Conflict` и ручное разрешение конфликта.
