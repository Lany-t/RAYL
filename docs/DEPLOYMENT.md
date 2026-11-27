# Гайд агенту по обновлению RAYL на VPS

Используй этот гайд, когда пользователь явно просит подключиться к VPS, выложить обновление или откатить его. Сначала прочитай [AGENTS.md](../AGENTS.md). Правила доступа к VPS, Git и секретам действуют и при повторной выкладке.

| Что | Где |
| --- | --- |
| Проект на ПК | `C:\Dev\RAYL`, PowerShell 7 |
| SSH | `root@135.106.184.118` |
| Стенд | [rayl-test-lany.duckdns.org](https://rayl-test-lany.duckdns.org/) |
| Каталог на VPS | `/opt/rayl-stage`, проект Compose `rayl-stage` |
| Конфигурация и образы | [compose.yaml](../compose.yaml), [Dockerfile](../infrastructure/Dockerfile) |
| Копии перед миграциями | `/opt/rayl-stage/.backups` на VPS |

На VPS также работают `telegram-bot-api` и `telegram-vpn`. Ограничивай команды проектом `rayl-stage` и указанными сервисами. Содержимое серверного `.env` остаётся на VPS. Для проверки конфигурации используй `docker compose config --quiet`, для Docker inspect — формат с конкретным безопасным полем.

## 1. Подключись через общую SSH-сессию

Использовали переносимый Plink 0.85 из `D:\Inbox\rayl-ssh-085\plink.exe`. Пользователь вводит пароль в отдельном Windows Terminal. Агент запускает Plink из своего PowerShell под тем же Windows-пользователем и переиспользует соединение. При наличии установленного и подтверждённого SSH-ключа можно использовать обычный SSH в пакетном режиме. [Справка Plink о совместном подключении](https://the.earth.li/~sgtatham/putty/0.85/htmldoc/Chapter7.html#plink-option-shareexists)

Выполни в PowerShell на ПК. При отсутствии ранее проверенного отпечатка ED25519 получи его через доверенный канал, например консоль хостинга. Если переносимого Plink нет, используй официальный бинарник с проверкой SHA-256 и соблюдай правила скачивания из AGENTS.md. [Официальный релиз Plink](https://www.chiark.greenend.org.uk/~sgtatham/putty/releases/0.85.html)

```powershell
$raylHost = '135.106.184.118'
$raylTarget = "root@$raylHost"
$raylPlink = 'D:\Inbox\rayl-ssh-085\plink.exe'

if (-not (Test-Path -LiteralPath $raylPlink -PathType Leaf)) { throw 'Plink is missing' }
$known = ssh-keygen.exe -F $raylHost | ssh-keygen.exe -lf - |
    Where-Object { $_ -like '*(ED25519)' } | Select-Object -First 1
if ($known -notmatch '(SHA256:[A-Za-z0-9+/]+)') { throw 'No verified ED25519 host key' }
$raylHostKey = $Matches[1]
$raylSsh = @('-ssh', '-share', '-batch', '-noagent', '-hostkey', $raylHostKey, $raylTarget)

$PSNativeCommandUseErrorActionPreference = $false
& $raylPlink -ssh -shareexists -hostkey $raylHostKey $raylTarget
if ($LASTEXITCODE -ne 0) {
    $terminal = (Get-Command 'wt.exe' -ErrorAction Stop).Source
    Start-Process -FilePath $terminal -ArgumentList @(
        '-w', 'new', 'new-tab', '--title', 'RAYL-SSH-Shared',
        $raylPlink, '-ssh', '-share', '-noagent', '-hostkey', $raylHostKey, '-t', $raylTarget
    ) -ErrorAction Stop
}
```

Если открылось окно `RAYL-SSH-Shared`, попроси пользователя ввести пароль прямо там и оставить окно открытым. Если Plink покажет `Press Return to begin session`, пользователь нажимает Enter. Перед каждой серией команд дождись успешного `-shareexists`. После закрытия окна потребуется новый вход. Пароль и токен пользователь вводит только в приглашении терминала.

Codex может запускать каждый вызов команд в новом процессе PowerShell. Повтори определения переменных подключения в таком вызове или загрузи их из локального временного скрипта. Для запуска многострочного Bash передавай одну строку с LF. Первый запуск — проверка доступа, каталогов и ресурсов.

```powershell
$remoteCommands = @'
set -eu
cd /opt/rayl-stage
docker compose config --quiet
docker compose ps --status running --services
docker ps --format '{{.Names}} {{.Status}}'
df -h /
'@
& $raylPlink @raylSsh ($remoteCommands.Replace([string][char]13, ''))
if ($LASTEXITCODE -ne 0) { throw "VPS command exited with $LASTEXITCODE" }
```

Проверь, что доступны `api`, `caddy` и `db`. При сбое автоматического согласования сообщи его причину. Продолжи разрешённую локальную подготовку и повтори доступ после устранения блокировки.

## 2. Подготовь и перенеси релиз

Запусти проверки по [AGENTS.md](../AGENTS.md). Уточни состав релиза по рабочим файлам. Для выкладки изменений только Mini App собери `caddy`. Изменения серверного кода, общих контрактов или базы требуют сборки `api` и `caddy`, а новые SQL-миграции — резервной копии и отдельного запуска `migrate`.

Репозиторий использовался и без коммитов. Собирай архив непосредственно из рабочего дерева по списку разрешённых путей. Windows-команда ниже выполняется в `C:\Dev\RAYL`. Передача байтов через конвейер нативной команды требует PowerShell 7.4 или новее. [Документация PowerShell о конвейерах](https://learn.microsoft.com/powershell/module/microsoft.powershell.core/about/about_pipelines?view=powershell-7.5)

```powershell
$PSNativeCommandUseErrorActionPreference = $true
$raylTemp = Join-Path (Resolve-Path -LiteralPath '.').Path ('.tmp/release-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $raylTemp | Out-Null
$bundle = Join-Path $raylTemp 'rayl-source.tar.gz'
$paths = @(
    '.dockerignore','compose.yaml','package.json','pnpm-lock.yaml','pnpm-workspace.yaml',
    'infrastructure/Caddyfile','infrastructure/Dockerfile','infrastructure/init-db.sql','infrastructure/backup.sh',
    'apps/miniapp/index.html','apps/miniapp/package.json','apps/miniapp/tsconfig.json',
    'apps/miniapp/vite.config.ts','apps/miniapp/src',
    'apps/server/package.json','apps/server/tsconfig.json','apps/server/src',
    'packages/shared/package.json','packages/shared/tsconfig.json','packages/shared/src',
    'database/package.json','database/tsconfig.json','database/src','database/migrations','brand/svg'
)
& tar.exe -czf $bundle --exclude='.env*' --exclude='node_modules' --exclude='dist' --exclude='.git' --exclude='.tmp' --exclude='*.log' @paths
$entries = @(& tar.exe -tzf $bundle)
if ($entries | Where-Object { $_ -match '(^|/)(\.env[^/]*|node_modules|dist|\.git|\.tmp)(/|$)|\.(log|pem|key|ppk)$' }) {
    throw 'Unexpected file in deployment archive'
}
$sha = (Get-FileHash -LiteralPath $bundle -Algorithm SHA256).Hash.ToLowerInvariant()
$release = $sha.Substring(0, 12)
$stage = ".release-$release"
$upload = "set -eu; umask 077; cd /opt/rayl-stage; mkdir -m 700 -- $stage; cd -- $stage; cat > rayl-source.tar.gz; printf '%s  %s\n' '$sha' rayl-source.tar.gz | sha256sum -c -; mkdir context; tar -xzf rayl-source.tar.gz -C context"
Get-Content -LiteralPath $bundle -AsByteStream -Raw | & $raylPlink @raylSsh $upload
"Release: $release"
```

Запиши ID релиза и локальный путь архива. Ожидаемый результат передачи — `rayl-source.tar.gz: OK`. Если удалённый каталог уже существует, проверь его содержимое и состояние предыдущей попытки перед продолжением.

## 3. Собери образы отдельно от работающего стенда

Команды ниже выполняются в Bash на VPS через Plink. Подставляй ID из предыдущего шага в каждый вызов. Сравни `compose.yaml` и Caddyfile в подготовленном контексте с активными файлами. Для изменений конфигурации сначала оцени изменения портов, окружения, сетей и внешних действий. Сценарий обновления ниже проверен для релизов с прежней конфигурацией Compose.

```bash
set -eu
release='ПОДСТАВЬ_12_СИМВОЛОВ_SHA256'
[[ "$release" =~ ^[0-9a-f]{12}$ ]]
cd /opt/rayl-stage
stage=".release-$release"
cmp compose.yaml "$stage/context/compose.yaml"
cmp infrastructure/Caddyfile "$stage/context/infrastructure/Caddyfile"

cd "$stage/context"
builder="rayl-build-$release"
export RAYL_DOMAIN=rayl-test-lany.duckdns.org
export TELEGRAM_BOT_TOKEN=0:build-placeholder
export POSTGRES_PASSWORD=build-placeholder RAYL_DB_PASSWORD=build-placeholder
export COMPOSE_PARALLEL_LIMIT=1
docker compose -p "$builder" build api
docker compose -p "$builder" build caddy
docker image inspect -f '{{.Id}}' "$builder-api" "$builder-caddy"
```

Для веб-релиза оставь только сборку и проверку образа `"$builder-caddy"`. Здесь значения окружения нужны для разбора Compose. Рабочий файл окружения используется при командах из `/opt/rayl-stage`. Проверяй наличие нужного JS и миграций в собранных образах. Для Caddy используй `caddy validate`. На этом VPS сборка через Compose работала даже при предупреждении об отсутствии Buildx. До переключения запиши ID всех образов, которые выкладываешь.

## 4. Сделай копию, примени миграции и переключи сервисы

Если релиз содержит миграции, сначала запиши исходное состояние приложения. Для опубликованного DEMO-лота сохрани ответ `GET /api/listings/:id` и SHA-256 доступных фото и видео. Затем создай приватную копию базы. Блок выполняется на VPS из `/opt/rayl-stage` после подстановки того же `release`.

```bash
set -euo pipefail
umask 077
cd /opt/rayl-stage
release='ПОДСТАВЬ_12_СИМВОЛОВ_SHA256'
[[ "$release" =~ ^[0-9a-f]{12}$ ]]
if [[ ! -d .backups ]]; then install -d -m 700 -- .backups; fi
test ! -L .backups
test "$(stat -c '%u:%a' .backups)" = '0:700'
backup=".backups/before-$release.dump"
test ! -e "$backup"
partial=$(mktemp .backups/.partial.XXXXXXXX)
trap 'rm -f -- "$partial"' EXIT
docker compose exec -T db pg_dump -U rayl -d rayl -Fc > "$partial"
docker compose exec -T db pg_restore --list < "$partial" >/dev/null
mv -T -- "$partial" "$backup"
sha256sum "$backup"
```

`pg_restore --list` проверяет читаемость архива. Полное восстановление выполняется в отдельную базу, как описано в [README](../README.md#копия-и-восстановление). Копия содержит пользовательские данные и медиа. Оставь её в закрытом каталоге на VPS.

Сохрани образы работающих контейнеров под тегами отката перед сменой `latest`. Следующий блок предназначен для полного релиза. Порядок «миграция → API → Caddy» проверен для обратно совместимой миграции `0006`. Для несовместимой миграции отдельно согласуй порядок переключения и восстановление. [Одноразовый сервис Compose](https://docs.docker.com/reference/cli/docker/compose/run/)

```bash
set -eu
cd /opt/rayl-stage
release='ПОДСТАВЬ_12_СИМВОЛОВ_SHA256'
[[ "$release" =~ ^[0-9a-f]{12}$ ]]
builder="rayl-build-$release"

expected=$(docker run --rm --network none "$builder-api" node -p \
  "require('./database/migrations/meta/_journal.json').entries.length")
applied=$(docker compose exec -T db psql -X -Atq -v ON_ERROR_STOP=1 -U rayl -d rayl \
  -c 'select count(*) from drizzle.__drizzle_migrations')
[[ "$expected" =~ ^[0-9]+$ && "$applied" =~ ^[0-9]+$ ]]
(( applied <= expected ))
if (( applied < expected )); then
    test -s ".backups/before-$release.dump"
fi

for service in api migrate caddy; do
    if docker image inspect -f '{{.Id}}' "rayl-stage-$service:rollback-$release" >/dev/null 2>&1; then
        printf 'Rollback tag already exists for %s. Inspect the previous attempt.\n' "$service" >&2
        exit 1
    fi
done
docker tag "$(docker inspect -f '{{.Image}}' rayl-stage-caddy-1)" "rayl-stage-caddy:rollback-$release"
docker tag "$(docker inspect -f '{{.Image}}' rayl-stage-api-1)" "rayl-stage-api:rollback-$release"
docker tag "$(docker image inspect -f '{{.Id}}' rayl-stage-migrate:latest)" "rayl-stage-migrate:rollback-$release"

docker tag "$builder-api" rayl-stage-migrate:latest
docker compose run --rm --no-deps -T migrate
applied=$(docker compose exec -T db psql -X -Atq -v ON_ERROR_STOP=1 -U rayl -d rayl \
  -c 'select count(*) from drizzle.__drizzle_migrations')
test "$applied" = "$expected"
```

Сверь ожидаемые изменения схемы до переключения API. Например, релиз с `0006` довёл количество миграций с шести до семи и создал `users.telegram_username` и индекс. При ошибке проверь, какие действия уже выполнены, и при необходимости примени откат.

```bash
set -eu
cd /opt/rayl-stage
release='ПОДСТАВЬ_12_СИМВОЛОВ_SHA256'
[[ "$release" =~ ^[0-9a-f]{12}$ ]]
builder="rayl-build-$release"

docker tag "$builder-api" rayl-stage-api:latest
docker compose up -d --no-deps --no-build --force-recreate --wait --wait-timeout 75 api
docker tag "$builder-caddy" rayl-stage-caddy:latest
docker compose up -d --no-deps --no-build --force-recreate --wait --wait-timeout 30 caddy
```

Для веб-релиза используй только этот блок. Он сохраняет текущий образ Caddy и переключает сервис `caddy`.

```bash
set -eu
cd /opt/rayl-stage
release='ПОДСТАВЬ_12_СИМВОЛОВ_SHA256'
[[ "$release" =~ ^[0-9a-f]{12}$ ]]
if docker image inspect -f '{{.Id}}' "rayl-stage-caddy:rollback-$release" >/dev/null 2>&1; then
    printf 'Rollback tag already exists. Inspect the previous attempt.\n' >&2
    exit 1
fi
docker tag "$(docker inspect -f '{{.Image}}' rayl-stage-caddy-1)" "rayl-stage-caddy:rollback-$release"
docker tag "rayl-build-$release-caddy" rayl-stage-caddy:latest
docker compose up -d --no-deps --no-build --force-recreate --wait --wait-timeout 30 caddy
```

## 5. Проверь результат и заверши релиз

- Извне VPS проверь доверенный HTTPS, каталог и прямую ссылку на карточку. Подтверди, что HTML ссылается на JS нового образа. `200` с прежней сборкой не подтверждает выкладку.
- Проверь `/api/listings` и изменённый сценарий. Для широкого интерфейса проверь изменение ширины в одном окне. Для защищённых функций используй согласованный тестовый аккаунт или интеграционный тест. Поиск в админке без сессии возвращает `401`.
- Если DEMO-лот был опубликован перед миграцией, проверь те же публичные URL фото и видео, SHA-256 и ответ `206` на допустимый запрос `Range`. Для проверки на телефоне отдельно зафиксируй результат в Telegram.
- Сверь Compose-сервисы и идентификаторы контейнеров вне релиза. После успешных проверок перенеси проверенные исходники командой `tar --no-same-owner --no-same-permissions -xzf ".release-$release/rayl-source.tar.gz" -C /opt/rayl-stage` из `/opt/rayl-stage`. В архиве из шага 2 содержатся только разрешённые пути. Очисти свои временные файлы на ПК и VPS. Оставь резервную копию, теги отката и серверный `.env`.

Прямая ссылка на созданный ранее [DEMO-лот Terrain Shell](https://rayl-test-lany.duckdns.org/items/d4a0ceb6-5961-449a-a447-b7d5b4616fae). Его текущую доступность проверь перед использованием.

## Откат

Для обратно совместимой миграции верни прежние теги `latest` из `rollback-<release>`. Пересоздай сервисы, которые успели переключить, с `--no-build` и дождись проверки. Для веб-релиза достаточно вернуть тег Caddy и пересоздать только его.

```bash
set -eu
cd /opt/rayl-stage
release='ПОДСТАВЬ_12_СИМВОЛОВ_SHA256'
[[ "$release" =~ ^[0-9a-f]{12}$ ]]
for service in api migrate caddy; do
    docker tag "rayl-stage-$service:rollback-$release" "rayl-stage-$service:latest"
done
docker compose up -d --no-deps --no-build --force-recreate --wait --wait-timeout 75 api
docker compose up -d --no-deps --no-build --force-recreate --wait --wait-timeout 30 caddy
```

После отката проверь HTTPS, API и статус сервисов. Для отката данных нужен отдельный согласованный план. Сначала проверь дамп на пустой базе, а переключение и возможную потерю записей после снимка согласуй с пользователем.

## Роли и DEMO-данные

Для ролей используй админку и штатный `bootstrap-admin.js` для первого администратора. `admin` даёт доступ к пользователям и жалобам, `expert` — к очереди экспертизы. При согласованном наполнении стенда используй существующие команды домена. Для DEMO-лота применялись `applicationsStore` и `adminStore` из собранного API с проверкой ролей, переходами статусов и аудитом. [Правила продукта](PRODUCT.md) · [Безопасность](SECURITY.md)
