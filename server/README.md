# Серверная часть «Последний Кузнец»

Это отдельный Cloudflare Worker API. Пока он **не подключён к игре и не опубликован**: сначала нужно создать Worker и D1-базу в аккаунте владельца, добавить секреты и проверить API. Не переключайте production-ветку `main`.

## Что уже предусмотрено

- Проверка подлинности Telegram Mini App через подпись `initData` и секретный `BOT_TOKEN`.
- Сохранение игры по Telegram user ID.
- Глобальный рейтинг (уровень, XP, максимальная волна арены).
- Проверка членства в канале через Telegram Bot API.
- Защита от повторного получения награды за подписку через таблицу `reward_claims`.

## Развёртывание

1. В Cloudflare Dashboard создайте D1 database, например `last-smith-db`.
2. Выполните SQL из `server/schema.sql` в консоли этой базы.
3. Создайте Worker и вставьте код из `server/worker.js`.
4. В настройках Worker добавьте D1 binding с именем `DB`, привязав созданную базу.
5. Добавьте секрет Worker `BOT_TOKEN` (токен Telegram-бота). Не публикуйте его в чате, HTML или GitHub.
6. Добавьте переменные:
   - `CHANNEL_ID` = `@lastblacksmith` (бот должен быть администратором канала, чтобы Telegram API мог проверять участников);
   - `ALLOWED_ORIGIN` = точный origin GitHub Pages, например `https://lau5rr.github.io`;
   - `SUBSCRIBE_REWARD_EGG` = `legend`.
7. После публикации Worker проверить `GET /api/health`. Затем отдельно подключить URL Worker к фронтенду и протестировать на тестовом Telegram-аккаунте.

## API

Все приватные маршруты требуют заголовок `X-Telegram-Init-Data` с исходным `Telegram.WebApp.initData`, а не `initDataUnsafe`.

- `GET /api/save`
- `POST /api/save` с JSON `{"save":{...}}`
- `GET /api/leaderboard`
- `POST /api/leaderboard` с JSON `{"level":1,"xp":0,"arenaWave":0}`
- `POST /api/subscribe/claim`

## Важные ограничения

Рейтинг принимает игровые показатели от клиента после проверки Telegram-пользователя; это не античит. Для серьёзной защиты от накрутки нужна серверная модель прогресса и проверка игровых действий. Для подписки бот должен быть администратором канала. Не выдавайте награду на клиенте до успешного ответа сервера.
