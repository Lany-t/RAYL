# Состояние Security QA

## После первой публикации в GitHub

- `origin` указывает на [Lany-t/RAYL](https://github.com/Lany-t/RAYL). Локальные `main` и `origin/main` совпали на `111ab6911940037751829cc6998591586332a0d9`.
- В первом коммите 264 файла, включая шесть workflows. По скриншоту владельца в первом запуске на `main` прошли Security static analysis и Security dependencies. Security secrets, Security containers and configuration и Security regression упали. Те же три workflow упали на PR Dependabot #1. Dependabot выполняется. Фактический запуск Security passive HTTP review на скриншоте не показан.
- По скриншотам логов владельца в Secrets оба запуска вернули 10. Gitleaks 8.30.1 локально воспроизвёл один и тот же результат в источниках и в Git. Это mock UUID в `tests/buyer-tools.spec.ts:8` коммита `111ab69` (RAYL-015). Фикстура теперь создаёт UUID при запуске теста. Исключён только один fingerprint в истории. Обе локальные проверки после изменения вернули 0.
- Trivy Configuration прошёл. Сканер каждого из API, Caddy и PostgreSQL вернул 10 при пороге HIGH/CRITICAL. SBOM созданы для всех трёх образов. Диагностика старого прогона не содержит пакетных версий и CVE. Находки до классификации отслеживаются в RAYL-016.
- Security regression успешно установил PostgreSQL и выполнил миграции. Каталог 4/4, серверные тесты 43/45. В тесте загрузки без сессии отсутствовал допустимый Origin. Fastify inject отдельно подтвердил, что запрос без Origin получает 403, а запрос с допустимым Origin без сессии получает 401. Исправлена фикстура теста PostgreSQL. Какой ещё тест упал, по логам старого запуска неизвестно.
- В следующих GitHub Actions Summary будут доступны правило и координаты Gitleaks, CVE/пакеты/версии Trivy и позиции проваленных серверных тестов. Три теста проверили отсутствие сырых полей в сводке. Локальный Vitest сформировал JSON с позициями для 45 серверных тестов: 15 пройдено, 30 PostgreSQL пропущено. Четыре каталожных теста и типизация сервера прошли. Playwright перечислил 10 сценариев из изменённого файла. Кандидат на повторную проверку подготовлен в ветке `security/ci-diagnostics`.
- Ветка `security/ci-diagnostics` и её `origin/security/ci-diagnostics` совпали на `34c1c29db28a22c8a123cb89371eb40bea1fb468`. Через подключение GitHub подтверждены приватный статус репозитория, основная ветка `main` и открытый [PR #2](https://github.com/Lany-t/RAYL/pull/2).
- На `34c1c29` прошли Security secrets, SAST, Security dependencies и Configuration. [Security regression](https://github.com/Lany-t/RAYL/actions/runs/46036096741) выполнил миграции и упал на `typecheck-and-vitest`. [Container images](https://github.com/Lany-t/RAYL/actions/runs/46036096611) вернул 10 после находок во всех трёх образах. Подключение читает журналы шагов; детальные сводки с CVE и координатами тестов в журналах отсутствуют.
- По Summary PR #2 скан сервера показал 354 записи HIGH/CRITICAL. Скриншот содержит часть списка, включая `CVE-2026-135736` и `CVE-2026-125204` в FFmpeg `7:7.1.5-0+deb13u1` (RAYL-017/018). Debian подтверждает, что исправленного пакета Trixie пока нет. Полный список по трём образам и позиции упавших Vitest-тестов ещё не получены.
- Локально изменён репортёр: те же очищенные поля пишутся в Summary и в журнал шага, доступный через GitHub. Сырые отчёты остаются в каталогах runner. Порог HIGH/CRITICAL и коды завершения сохранены.
- Статус релиза — **NO-GO**. Следующий шаг — получить список CVE и координаты тестов из нового журнала на ветке PR либо из полного Summary прогона `34c1c29`. По FFmpeg требуется проверить обновлённую сборку на реальных форматах и сохранить учёт компонента в SBOM.

## Прогон PR #2 на e9ff73c

- Правка отчётности опубликована на `e9ff73c7e615173c06630b5c556e7f359e50a52c`. На этот момент локальный HEAD оставался на `34c1c29`, а индекс совпадал с деревом удалённого коммита. Git по HTTPS из текущего окружения не смог разрешить адрес GitHub.
- Прошли Gitleaks, SAST, PNPM Audit и Configuration. После миграций упал один тест, сценарий модерации wanted-запросов из `apps/server/test/catalog-postgres.test.ts:385`. Журнал указывает начало теста, точное утверждение пока неизвестно. [Security regression](https://github.com/Lany-t/RAYL/actions/runs/46038431541)
- Trivy сообщил 457 пакетных записей, в них 103 различных идентификатора. API — 354, Caddy — 2, PostgreSQL — 101. 300 записей API относятся к пакетам из исходника FFmpeg. Три различных идентификатора уровня Critical относятся к FFmpeg, libxml2 и Go stdlib. [Container images](https://github.com/Lany-t/RAYL/actions/runs/46038431547)
- Локально подготовлены обновление `libzstd1` и удаление ненужного npm только из финального образа API. Репортёр показывает точную строку утверждения из стека Vitest и безопасный путь бинарного файла, если его передал Trivy. Проверка сборки и повторный Trivy нужны в CI.
- **NO-GO.** Следующий прогон должен подтвердить исправления образа API и дать строку падения wanted-теста. FFmpeg, libxml2, Caddy и PostgreSQL остаются в очереди до подтверждения подходящих версий и покрытия.
- PR #2 уже вошёл в `main` коммитом `2fcdf2f`. Подтверждённые правки образа API выделены в отдельный кандидат для проверки в новом PR.

## Прогон PR #3 на b2b1f81

- Подтверждённые изменения опубликованы в [PR #3](https://github.com/Lany-t/RAYL/pull/3). На дату записи локальный индекс содержит то же дерево, что и удалённый кандидат. Git по HTTPS из текущего окружения по-прежнему недоступен.
- Gitleaks, SAST, аудит зависимостей и Configuration прошли. API собрался и прошёл Trivy с 347 записями вместо 354. В его отчёте больше нет `libzstd1`, `undici` и `brace-expansion`. Caddy — 2 записи, PostgreSQL — 101. В отчёте PostgreSQL путь компонента CVE-2025-68121 установлен как `usr/local/bin/gosu`. [Container images](https://github.com/Lany-t/RAYL/actions/runs/46063721466)
- Серверный CI прошёл миграции. Сценарий модерации wanted остановился при тестовом входе: `catalog-postgres.test.ts:42`, фактический ответ 429, ожидаемый 201. Все тестовые клиенты использовали один адрес. Локальная правка назначает отдельный синтетический адрес каждому тестовому входу. Ограничитель самого API сохранён. Перепроверка ожидается в CI. [Security regression](https://github.com/Lany-t/RAYL/actions/runs/46063721415)
- Статус релиза — **NO-GO**. Изменение тестовой изоляции ещё не отправлено. Для публикации API остаются независимые блокеры FFmpeg и libxml2, а для остальных образов — находки Caddy и PostgreSQL.

## Прогон PR #3 на 22e9bad

- Исправление тестовых входов опубликовано в `security/api-image-triage`, SHA `22e9badad779cf3d9ff547c5e41e00011efed0aa`. Коммит изменил `apps/server/test/catalog-postgres.test.ts`, `docs/security/findings.md` и этот файл. Работа ограничителя API сохранена.
- GitHub Actions выполнил миграции, `pnpm check` с PostgreSQL и `pnpm build`. Следующий шаг, `browser-regression` (`pnpm test:e2e`), завершился ошибкой. Доступный журнал не содержит причины. `live-https-regression` не запускался. [Security regression](https://github.com/Lany-t/RAYL/actions/runs/46064555487)
- Gitleaks, SAST, аудит зависимостей и проверка конфигурации прошли. Trivy оставил 347 записей по API, 2 по Caddy и 101 по PostgreSQL. Проверка контейнеров завершилась кодом 10. [Container images](https://github.com/Lany-t/RAYL/actions/runs/46064555498)
- Статус релиза — **NO-GO**. Для продолжения запустить `bash security/scripts/regression.sh` в изолированном Linux-окружении по [README.md](README.md) и изучить локальный `browser-regression.log` из каталога отчётов. Параллельно продолжить разбор находок по образам.

## Диагностика браузерного прогона PR #3

- Проверенный коммит в GitHub: `22e9badad779cf3d9ff547c5e41e00011efed0aa`. Для завершившегося браузерного шага в CI осталась только метка `browser-regression failed`. Причина сбоя этого запуска пока не установлена.
- Локально добавлена диагностика в `security/scripts/regression.sh` и `security/scripts/report.mjs` для обоих прогонов Playwright. При ошибке GitHub получит только координаты файлов тестов и фиксированные сообщения о запуске стенда; JSON, сообщения исключений и данные запросов остаются в каталоге runner. Добавлена проверка в `security/tests/report.test.mjs`, обновлён `docs/security/README.md`.
- Локально прошли 5 тестов отчётности, 4 теста каталога, 15 серверных тестов и проверка TypeScript общих пакетов, БД, API и Mini App. Сводка прошла проверку на JSON от установленного Playwright с намеренно падающей синтетической проверкой. 30 тестов PostgreSQL пропущены, поскольку тестовая БД не запускалась. Сборка Mini App через установленный Vite прошла. Команды через pnpm остановились на сверке lockfile в текущем окружении, локальные проверки выполнены установленными CLI. Git Bash и WSL недоступны в этой среде.
- Локальная попытка Playwright с Vite на `127.0.0.1:4173` упёрлась в отказ подключения `EACCES`. До тестовых сценариев она не дошла. Ошибка локальной среды не позволяет определить причину сбоя Linux runner.
- Статус **NO-GO**. Изменения в отчётности подготовлены локально. После публикации в ветке `security/api-image-triage` проверить следующий [Security regression](https://github.com/Lany-t/RAYL/pull/3/checks) и разобрать сводку `browser-regression` или `live-https-regression`. Для проверки на изолированном Linux-стенде использовать `bash security/scripts/regression.sh`.

## Первый проход аудита

Дата: 27 ноября 2026. Этапы 0–11 начаты, итог первого прохода **NO-GO**. Проверяемая версия — рабочее дерево `C:/Dev/RAYL`, ветка `main` без коммитов. `git remote` пуст, `git rev-list --all --count` вернул 0. Проверенный SHA отсутствует. Git-индекс сохранён; исходные файлы уже были незатреканы.

| Этап | Результат |
| --- | --- |
| 0 Discovery · 1 Threat modeling | Фактическая архитектура, роли, критические активы, STRIDE и матрица всех 253 требований L1/L2 в `docs/security`. На дату проверки матрица открыта |
| 2 Toolchain · 3 Environment | Scanners, pin и отчёты в `security/configs`, `security/scripts`. Регрессия использует собственную PostgreSQL; пассивный ZAP использует отдельную внутреннюю Docker-сеть |
| 4 Static · 5 Deep review | Три независимых ревью, 16 направлений и 14 записей в реестре. Узкий поиск PEM/GitHub/AWS-паттернов в исходниках не нашёл совпадений. Gitleaks, SAST и Trivy требуют запуска; это не вывод об отсутствии секретов или CVE |
| 6 Dynamic | Браузерные HTTPS-сценарии и пассивный HTTP-анализ настроены. Активное сканирование и автоматическое воспроизведение уязвимостей в pipeline не включены |
| 7 Hardening · 8 CI | Два заголовка Caddy в рабочей копии, шесть workflows и Dependabot. Настройки VPS, действующий GitHub CI и rulesets ещё требуют проверки |
| 9 Findings · 10 Remediation | RAYL-011/012/013 — внесены изменения в приложение, 2 тестовых дополнения. Повторный PostgreSQL-прогон ожидается. RAYL-001, RAYL-002 и RAYL-003 — блокирующие для выпуска |
| 11 Release gate | Критерии, незакрытые условия, действия владельца и отчёт сохранены. Promotion в production не выполнялся |

## Результаты локальной проверки

- Node 26.13.1. Типизация shared, database, server (включая test tsconfig) и miniapp прошла. Сборка TypeScript и Vite 8.3.8 прошла через локальные команды tsc/vite. В pnpm-проверке использовался доступный 12.23.0, но запуск `pnpm check` остановился на попытке проверки lockfile через сеть. Проект и CI фиксируют 12.21.0.
- Vitest 5.1.1: 4 каталожных и 15 серверных пройдены. 30 PostgreSQL-сценариев пропущены. PostgreSQL 18 стартовала на одноразовом loopback-порту, но создание базы по TCP отказано (`10013`). Сервер остановлен. Отдельно в свежем экземпляре выполнены 16 миграций из журнала Drizzle, 142 SQL-оператора, 0 ошибок, 36 таблиц public.
- Playwright 1.65.1: `playwright test --list` нашёл 84 обычных сценария. Playwright E2E и PostgreSQL-регрессия остались незапущенными.
- Девять YAML-файлов разобраны, локальная проверка структуры, полномочий, изоляции пассивного плана и ID ASVS прошла. Docker, Semgrep, Gitleaks, Trivy и Lynis отсутствовали в текущем окружении. Bash из Git for Windows не стартовал из-за ограничения MSYS. Фактическая shell/Docker-совместимость подтверждается первым Linux-прогоном.
- `pnpm audit --audit-level high --json` вернул `ERR_PNPM_AUDIT_BAD_RESPONSE`; отчёта о CVE нет. Локальные запросы к общим registry и GitHub были недоступны. GitHub Actions, Codex Security и VPS не авторизовывались. Платных операций не было.

## Изменённые пути

- `.github/workflows/security-*.yml`, `.github/dependabot.yml`, `security/configs`, `security/scripts`, `docs/SECURITY.md`, `docs/security`.
- `apps/server/src/applications/routes.ts`, `apps/server/src/catalog/store.ts`, `apps/server/src/wanted/store.ts`, `apps/server/test/applications-postgres.test.ts`, `apps/server/test/catalog-postgres.test.ts`, `infrastructure/Caddyfile`.
- Сырые диагностические материалы находятся под имеющимся исключением `.tmp/`. В GitHub Actions отчёты остаются у runner, загрузка артефактов отключена.

## Продолжение

1. После получения URL канонического частного репозитория согласовать работу с исходным SHA. Для нового Git сначала провести локальную проверку исходников и убедиться в отсутствии секретов в выбранном наборе файлов. Для истории использовать подтверждённый полный checkout и `bash security/scripts/scan.sh secrets-history`.
2. На Linux runner использовать команды [README.md](README.md), начиная с `bash security/scripts/scan.sh secrets`. Выполнить GitHub checks и `bash security/scripts/regression.sh` после `pnpm install --frozen-lockfile` и установки Edge/FFmpeg/OpenSSL. Зафиксировать SHA, диагностику, результаты и пройти повторное review RAYL-011/012/013.
3. Собрать подтверждения среды, договориться о политике доступа и данных, закрыть работу с копиями по [OWNER_ACTIONS.md](OWNER_ACTIONS.md) и пересмотреть [release-gate.md](release-gate.md).
