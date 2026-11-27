# Покрытие направлений аудита

Три независимых статических разбора охватили зоны идентификации, приложения и эксплуатации. В таблице указаны точка входа, найденное свидетельство и следующий проверяемый результат. Выполнение тестов зафиксировано в [состоянии](SECURITY_STATE.md).

| ID | Проверка и свидетельство | Результат и следующий шаг |
| --- | --- | --- |
| SEC-01 Authentication | `auth/telegram.ts`, `auth/routes.ts`, `test/auth.test.ts` | HMAC, срок, replay, ограничение входа. Подтвердить схему при масштабировании и политику привилегированных ролей |
| SEC-02 RBAC | `auth/roles.ts`, `admin/store.ts`, `internal/routes.ts`, `catalog/routes.ts` | Транзакционные проверки на записях; RAYL-005/008. Закрыть матрицу операций и полей |
| SEC-03 API | `app.ts`, `auth/routes.ts`, DTO в shared | Zod, Origin, CSRF, ограничения размера, безопасные ошибки. Пройти полный инвентарь DTO и заголовки на целевом прокси |
| SEC-04 Business | `applications/store.ts`, `wanted/store.ts` | Одобрение ревизий и внешний URL; RAYL-010. Согласовать поведение предложения после изменения лота |
| SEC-05 Moderation | `applications/publication.ts`, `admin/store.ts`, `internal/reviews.ts` | Найдены контроль ревизии и журнал; выполнить сквозную проверку и согласовать самоодобрение запроса |
| SEC-06 Media | `applications/routes.ts`, `photos.ts`, `video.ts`, `catalog/store.ts` | Раздельные оригиналы/производные и проверка формата; RAYL-009/011. Выполнить E2E с синтетическими фото и видео |
| SEC-07 Database | `compose.yaml`, `infrastructure/init-db.sql`, immutable-history миграция | RAYL-001. Проверить минимальные GRANT, тайм-ауты и операционное восстановление |
| SEC-08 Sessions | `auth/routes.ts`, `auth/postgres-store.ts`, `miniapp/src/telegram.ts` | TTL, session digest и отзыв в API; RAYL-006. Согласовать сессии/WebView, проверить logout и отзыв на устройствах |
| SEC-09 Telegram | `miniapp/index.html`, `telegram.ts`, `insights/events.ts`, `catalog/notifications.ts` | Проверка подписанного запуска, фиксированный Bot API. Пройти iOS/Android/Web с отдельным ботом |
| SEC-10 Privacy | `LegalPage.tsx`, `insights/events.ts`, `docs/ANALYTICS.md` | RAYL-002. Утвердить объявление, сроки, минимизацию полей и обработку запроса пользователя |
| SEC-11 Supply chain | `pnpm-lock.yaml`, `infrastructure/Dockerfile`, `.github/workflows` | Frozen lockfile есть, сканирование настроено. Выполнить первый запуск и собрать SBOM/digests кандидата |
| SEC-12 Infrastructure | `compose.yaml`, `Caddyfile`, `docs/DEPLOYMENT.md` | Сети и конфигурация изучены; RAYL-007. Проверить развёрнутые SSH/firewall/TLS/заголовки |
| SEC-13 Abuse | `app.ts`, rate-limit в routes, `insights/events.ts` | Лимиты отдельных операций и dedup. Проверить бюджет на аккаунт и сервис по RAYL-009 |
| SEC-14 Concurrency | `wanted/store.ts`, `catalog/store.ts`, `applications/store.ts` | RAYL-012/013. Выполнить PostgreSQL-регрессии, проверить атомарность событий и счётчиков |
| SEC-15 Logging | `app.ts`, `internal/system.ts`, `Caddyfile` | RAYL-004. Проверить безопасные события, корреляцию и доставку оповещения |
| SEC-16 Recovery | `infrastructure/backup.sh`, `README.md`, `docs/DEPLOYMENT.md` | RAYL-003. Подтвердить независимую копию и восстановление синтетических материалов |
