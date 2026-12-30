# Инструкции для агентов (corp-kb-ui)

## Назначение

Публичная статическая PWA-оболочка («пустая оболочка + Fine-grained PAT») для
работы с личной базой знаний поверх GitHub REST API. Публикуется через GitHub
Pages напрямую из ветки `main` (`.nojekyll`), без сборки, `node_modules`,
`package.json` и сторонних CDN, шрифтов или аналитики.

## Структура

- `README.md` — архитектура, CSP, Service Worker, IndexedDB, возможности UI и
  локальный запуск.
- `index.html` — разметка экранов и строгий meta-CSP.
- `styles.css` — адаптивные стили, светлая/тёмная тема, `safe-area`.
- `sw.js` — Service Worker (кеширует только статическую оболочку, никогда API).
- `js/` — ES-модули (`app.js`, `base64.js`, `github.js`, `graph.js`, `inbox.js`,
  `markdown.js`, `search.js`, `storage.js`).
- `icons/` — SVG и PNG иконки PWA.
- `tests/` — тесты на встроенном `node:test` (включая `static-audit.test.js` и
  минимальные DOM/IDB-шимы).

## Границы

- **Публичный репозиторий:** не коммитить личные заметки, PAT, секреты,
  локальные пути и ссылки на приватные репозитории. Личные задачи здесь в
  GitHub Issues не заводить (трекер ведётся владельцем отдельно).
- **Безопасность и стек:** сохранять строгий CSP в `index.html` (без
  `'unsafe-inline'`, `'unsafe-eval'`, `frame-ancestors` и сторонних origin кроме
  `https://api.github.com`), не использовать `innerHTML` и похожие небезопасные
  API, не добавлять сборщики и внешние зависимости.
- **Service Worker:** при изменении статических ассетов оболочки (`index.html`,
  `styles.css`, `manifest.json`, `js/*`, `icons/*`) обновлять `SHELL_ASSETS` и
  повышать `CACHE_NAME` в `sw.js`.
- **Рабочий процесс:** кодовые правки вести через отдельную ветку/PR и
  независимое ревью перед слиянием в `main` (кроме инициализации
  `AGENTS.md`/`CLAUDE.md`).

## Проверки

- Все тесты: `node --test`
- Синтаксис JS: `for f in js/*.js sw.js tests/*.test.js tests/dom-shim.js; do node --check "$f" || exit 1; done`
- Локальный запуск: `python3 -m http.server 8080`
