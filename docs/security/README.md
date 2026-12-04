# RAYL Security QA

Начни с [состояния](SECURITY_STATE.md), [инвентаризации](architecture.md), [модели угроз](threat-model.md) и [критериев релиза](release-gate.md). Действия владельца перечислены в [OWNER_ACTIONS.md](OWNER_ACTIONS.md).

## Запуск на Linux или в GitHub Actions

Из чистой рабочей копии с Docker, Node из `.node-version` и pnpm из `package.json`:

```bash
bash security/scripts/scan.sh secrets
bash security/scripts/scan.sh secrets-history
bash security/scripts/scan.sh sast
bash security/scripts/scan.sh dependencies
bash security/scripts/scan.sh config
bash security/scripts/scan.sh images
pnpm install --frozen-lockfile
pnpm exec playwright install --with-deps msedge
bash security/scripts/regression.sh
bash security/scripts/passive.sh
```

Для регрессии нужны Docker и OpenSSL. Скрипт собирает ту же цель `postgres` из `infrastructure/Dockerfile`, что и Compose, пассивная проверка и скан образов. Он также запускает FFmpeg из цели `ffmpeg-runtime`, которую наследует серверный образ. У контейнера FFmpeg отключена сеть, а из файлов стенда ему доступен только временный каталог медиа. Серверные и браузерные сценарии используют этот FFmpeg для синтетических MOV и MP4, обработки загруженного видео и проверки приватности до одобрения и воспроизведения после публикации. Playwright использует локальные порты 4175/4176 и временный TLS-сертификат. Уведомления отключены. Отдельная регистрация в Telegram нужна для проверок iOS/Android/Web с выделенным тестовым ботом.

FFmpeg 9.1 собирается из официального релиза. Сборка проверяет подпись по опубликованному отпечатку ключа, сохраняет SHA-256 исходного архива в `/usr/local/share/doc/rayl-ffmpeg/SHA256SUM` и проверяет наличие H.264-кодировщика и отсутствие `deband` и кодировщиков `libwebp`. Trivy проверяет системные пакеты образа. Покрытие собранного из исходников FFmpeg в SBOM проверяется отдельно. При разборе результатов сверяйте подпись и версию, конфигурацию и прогон видео. [Официальная проверка релизов](https://ffmpeg.org/download.html#releases)

Цель `postgres` собирает `gosu` 1.20 из закреплённого upstream-коммита с Go 1.27.4. После загрузки модулей компиляция идёт без доступа к сети. Сборка сверяет метаданные Go и переход от root к UID и GID `postgres`. При запуске регрессия проверяет эффективный UID процесса базы. [Исходный релиз gosu](https://github.com/tianon/gosu/releases/tag/1.20) · [Релизы Go](https://go.dev/doc/devel/release#go1.27.4)

Пассивный ZAP получает только ответы на два фиксированных GET к новым API и БД внутри сети Docker `--internal` без опубликованных портов. План ограничен чтением ответов для health и каталога. Этот запуск не проверяет целевой TLS/Caddy, приватные маршруты, авторизованный обход или полный контракт API. Авторизацию и публикацию проверяют серверные регрессии и Playwright. Внешние ссылки не открываются из сканера.

| Инструмент | Версия и запуск | Результат и границы |
| --- | --- | --- |
| [Semgrep CE](https://github.com/semgrep/semgrep/releases/tag/v1.187.0) | Контейнер 1.187.0, `scan.sh sast` | 3 локальных правила для TS/JS, без сети и телеметрии. Узкое покрытие, дополняется ревью |
| [Gitleaks](https://github.com/gitleaks/gitleaks/releases/tag/v8.30.1) | Контейнер v8.30.1, `secrets` и `secrets-history` | Редактированные JSON и журнал без публикации. Первая проверка охватывает исходники, предназначенные для Git. Вторая охватывает доступные коммиты и refs полного checkout |
| [Trivy](https://github.com/aquasecurity/trivy/releases/tag/v0.76.2) | Контейнер 0.76.2, `config` и `images` | HIGH/CRITICAL конфигураций и образов API/Caddy/PostgreSQL, CycloneDX. VPS проверяется на согласованном хосте |
| [pnpm audit](https://pnpm.io/cli/audit) | Закреплённый pnpm 12.21.0, `dependencies` | Сверяет список пакетов с публичным registry, порог HIGH. Ошибка реестра блокирует проверку |
| [Playwright](https://playwright.dev/docs/ci) | 1.65.1, существующая HTTPS E2E + Vitest | Серверные тесты со свежей БД и HTTPS через Vite preview. Реальные клиенты Telegram и Caddy/VPS требуют отдельных проверок |
| [Dependabot](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference) | GitHub, еженедельно | npm/pnpm, GitHub Actions, Dockerfile. Работу сервиса и обязательные статусы подтвердить после подключения |
| [ZAP](https://www.zaproxy.org/docs/automate/automation-framework/) | Контейнер 2.17.0, `passive.sh` | Пассивный разбор двух ответов, private JSON. Проверять результаты вручную и учитывать, что отсутствие алертов не покрывает всё API |
| [OSV-Scanner](https://github.com/google/osv-scanner/releases/tag/v2.7.1) | v2.7.1, дополнительная сверка при расхождении источников | На одобренном Linux runner с проверенной поставкой выполнить `osv-scanner scan source --lockfile=pnpm-lock.yaml --format=json`. Результат хранить в приватном каталоге. Отдельный обязательный job дублировал бы pnpm audit |
| [Lynis](https://github.com/CISOfy/lynis/releases/tag/3.1.7) | 3.1.7, проверка хоста | Аудит Linux по [runbook](infrastructure-runbook.md). Тесты контейнера без доступа к хосту не подтверждают настройки VPS |
| [Codex Security](https://help.openai.com/en/articles/20001107-codex-security) | Исследовательский preview; ручное подключение владельцем | Текущий разбор проведён по исходникам. Подписка, доступ, разрешение на передачу кода и стоимость описаны в [OWNER_ACTIONS.md](OWNER_ACTIONS.md) |

## Хранение результатов

На своей машине результаты находятся в `.tmp/rayl-security.*` и `.tmp/rayl-passive.*` (существующее исключение Git `.tmp/`). Linux-скрипты устанавливают umask 077. В CI результаты пишутся в закрытый каталог runner; workflows не загружают и не печатают сырые отчёты. Данные managed runner исчезают после задания. Для расследования повтори соответствующий job своими средствами в доверенной среде. В реестре храни только идентификатор, метаданные и обезличенное свидетельство. Ротация обнаруженного секрета идёт отдельно от очистки Git.

При падении открой Summary запуска. Сводка показывает правило, файл и строку Gitleaks, CVE и версии пакетов Trivy, позиции проваленных тестов Vitest и Playwright. Для Playwright сводка указывает строку ошибки в том же файле, если она доступна, и номер упавшего или последнего записанного шага `test.step`. Номер отсчитывается от первого шага верхнего уровня в тесте. Сводка также показывает тайм-аут теста и ошибку запуска тестового сервера. Полные журналы и JSON обоих браузерных прогонов остаются в каталоге `rayl-regression.*` внутри `RUNNER_TEMP` или `.tmp/`. Очищенные поля также доступны в журнале упавшего шага. Summary ограничивает список 75 строками, журнал — 1000 строками на отчёт. Исторические исключения Gitleaks хранятся точными fingerprint в `security/configs/gitleaks-history.ignore` и проверяются по реестру находок.
