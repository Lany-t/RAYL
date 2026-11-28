# RAYL · VERIFIED GOODS

Мобильная витрина брендовой одежды и обуви для Telegram на iOS и Android. Локальный DEMO открывается в браузере с мобильной компоновкой шириной до 430 px.

В PowerShell 7 из `C:\Dev\RAYL`. Проект закрепляет Node 26.13.1 в `.node-version` и pnpm 12.21.0 в `package.json`. Если версия Node настроена в fnm, активируйте её через `fnm use`.

```powershell
pnpm install --frozen-lockfile
pnpm dev
```

Откройте `http://localhost:5173`. Для просмотра production-сборки используйте `pnpm build` и `pnpm preview`.

```powershell
pnpm check
pnpm build
pnpm test:e2e
```

Playwright использует установленный Microsoft Edge в headless-режиме. Архитектура и схема БД описаны в [документации](docs/ARCHITECTURE.md). Этапы и критерии пилота — в [ROADMAP](docs/ROADMAP.md).

## Тестовый HTTPS-стенд

Для обновления уже работающего стенда на VPS используй [гайд по подключению, выкладке и откату](docs/DEPLOYMENT.md).

На согласованном Docker-хосте задайте в окружении `RAYL_DOMAIN` (DNS-имя без схемы и пути), `TELEGRAM_BOT_TOKEN`, `POSTGRES_PASSWORD` и отдельный `RAYL_DB_PASSWORD`. DNS должен указывать на хост, а порты 80 и 443 должны быть доступны Caddy. При пересечении сетей задайте свободный префикс из трёх октетов в `RAYL_PROXY_PREFIX`. Из корня проекта выполните:

```sh
docker compose config --quiet
docker compose up --build -d --wait
```

Caddy обслуживает Mini App и `/api` на одном домене. API начинает принимать запросы после миграций. Укажите `https://<домен>/` как URL кнопки Mini App у тестового бота. После первого входа будущего администратора выполните `docker compose exec api node apps/server/dist/bootstrap-admin.js <Telegram-ID>`. В админке назначьте роли продавца и эксперта разным участникам, покупателю достаточно обычного входа.

Рабочий сервер отправляет сводки через Telegram Bot API после того, как покупатель включит «Уведомления» и даст разрешение в Mini App. Для стенда без рассылки передай `RAYL_BUYER_NOTIFICATIONS=0`. Подписки и отслеживаемые цены останутся доступны в приложении.

Чтобы ссылки в уведомлениях открывали конкретный товар или заявку внутри Telegram, укажи `RAYL_TELEGRAM_APP=https://t.me/<bot_username>/<app_name>` либо `https://t.me/<bot_username>` для основного Mini App. Без этой настройки бот использует HTTPS-адрес витрины.

### Копия и восстановление

Загруженные через приложение фото и видео, включая одобренные производные, хранятся в PostgreSQL. В POSIX-оболочке на стенде задайте `RAYL_BACKUP_DIR` как абсолютный путь к существующему каталогу резервных копий вне проекта. Скрипт сохранит снимок с приватными материалами в закрытый подкаталог. Флаг `--verify` полностью восстановит снимок во временную базу, проверит журнал миграций и доступность таблиц публикаций и медиа, затем удалит временную базу.

```sh
sh infrastructure/backup.sh --verify
```

На отдельном Docker-хосте с теми же исходниками и новым томом запустите только БД. Задайте окружение для этого стенда и путь `RAYL_DUMP` к перенесённому файлу. Миграции при старте API сверятся с журналом из копии.

```sh
docker compose -p rayl-restore up --build -d --wait db &&
  docker compose -p rayl-restore exec -T db pg_restore -U rayl -d rayl --single-transaction --exit-on-error --no-owner --no-acl < "$RAYL_DUMP" &&
  docker compose -p rayl-restore up --build -d --wait
```

Для локального прогона `pnpm test:e2e:live` задайте `RAYL_LIVE_DATABASE_URL` одноразовой базы с миграциями, пути `RAYL_LIVE_TLS_CERT`, `RAYL_LIVE_TLS_KEY` и `RAYL_FFMPEG_PATH`. Переменная `RAYL_LIVE_CADDY=1` запускает Caddy из PATH на loopback с правилами стенда.

С `RAYL_LIVE_BACKUP=1` тест вызывает `pg_dump` из PATH до снятия публикации и сохраняет `publication.dump` и `publication.json` в каталоге результата каждого теста под `.tmp/playwright-live/`. Восстановите один из дампов в пустую локальную БД, переключите `RAYL_LIVE_DATABASE_URL` на неё и задайте `RAYL_LIVE_RESTORE_MANIFEST` как путь к соседнему `publication.json`. Повторный запуск проверит прямые ссылки, декодирование двух фото, воспроизведение и перемотку видео и контрольные суммы всех трёх файлов.
