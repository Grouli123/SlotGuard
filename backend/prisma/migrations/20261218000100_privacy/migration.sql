BEGIN;
-- AlterTable
ALTER TABLE "clients" ADD COLUMN     "erasedAt" TIMESTAMP(3),
ADD COLUMN     "inviteCode" TEXT;

-- CreateTable
CREATE TABLE "LegalVersion" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "revision" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "previous" TEXT,
    "status" TEXT NOT NULL DEFAULT 'published',
    "created" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effective" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LegalVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConsentEvent" (
    "id" SERIAL NOT NULL,
    "clientId" INTEGER NOT NULL,
    "bookingId" INTEGER,
    "kind" TEXT NOT NULL,
    "version" TEXT,
    "hash" TEXT,
    "channel" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConsentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrivacyRequest" (
    "id" SERIAL NOT NULL,
    "clientId" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "received" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "due" TIMESTAMP(3),
    "owner" INTEGER,
    "result" TEXT,
    "status" TEXT NOT NULL DEFAULT 'new',
    "completed" TIMESTAMP(3),

    CONSTRAINT "PrivacyRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrivacyLog" (
    "id" SERIAL NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "event" TEXT NOT NULL,
    "subject" INTEGER,
    "actor" INTEGER,
    "counts" JSONB NOT NULL,
    "batch" TEXT,

    CONSTRAINT "PrivacyLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudioReview" (
    "id" SERIAL NOT NULL,
    "text" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL,
    "rank" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "evidence" TEXT,
    "updated" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StudioReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrivacyConfig" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "reminders" BOOLEAN NOT NULL DEFAULT true,
    "hours" INTEGER[] DEFAULT ARRAY[24, 2]::INTEGER[],
    "historyDays" INTEGER NOT NULL DEFAULT 1095,
    "cancelledDays" INTEGER NOT NULL DEFAULT 365,

    CONSTRAINT "PrivacyConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VisitNotice" (
    "id" SERIAL NOT NULL,
    "bookingId" INTEGER NOT NULL,
    "start" TIMESTAMP(3) NOT NULL,
    "hours" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "updated" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VisitNotice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReminderStop" (
    "key" TEXT NOT NULL,

    CONSTRAINT "ReminderStop_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "LegalVersion_kind_revision_key" ON "LegalVersion"("kind", "revision");

-- CreateIndex
CREATE INDEX "ConsentEvent_clientId_kind_id_idx" ON "ConsentEvent"("clientId", "kind", "id");

-- CreateIndex
CREATE UNIQUE INDEX "PrivacyLog_batch_key" ON "PrivacyLog"("batch");

-- CreateIndex
CREATE UNIQUE INDEX "VisitNotice_bookingId_start_hours_key" ON "VisitNotice"("bookingId", "start", "hours");

-- CreateIndex
CREATE UNIQUE INDEX "clients_inviteCode_key" ON "clients"("inviteCode");

INSERT INTO "LegalVersion"(id,kind,revision,content,sha256) VALUES ('consent-1','consent','1',$doc$<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Согласие на обработку персональных данных · Ла Ви</title>
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'none'" />
  <meta name="referrer" content="strict-origin-when-cross-origin" />
  <meta name="theme-color" content="#090909" />
  <link rel="icon" type="image/png" href="images/brand/favicon-64.png" />
  <link rel="stylesheet" href="fonts.css" />
  <link rel="stylesheet" href="styles.css" />
  <link rel="stylesheet" href="legal.css" />
</head>
<body><main class="legal"><a href="./">← Ла Ви</a><h1>Согласие на обработку персональных данных</h1><p>Редакция 1 · 18 декабря 2026 г.</p><p>Самозанятый Шорников Никита Евгеньевич, «Ла Ви». Адрес оказания услуг и обращений — Нижегородская область, Арзамас, Комсомольский бульвар, д. 8Б, 4 этаж. Почта <a href="mailto:Grouli123@yandex.ru">Grouli123@yandex.ru</a>, телефон <a href="tel:+79535504730">+7 (953) 550-47-30</a>.</p>
<p>Я добровольно разрешаю указанному выше оператору организовать мою онлайн-запись, связаться со мной по заявке и вести историю записей в выбранном канале. Если я указал код, прошу проверить условия приглашения и учесть бонус.</p>
<p>Обрабатываются моё имя, телефон, услуга, дата и время, канал, статусы заявки и посещения, сведения о курсе, код и скидки при их использовании, дата и способ согласия. В VK и MAX также используется идентификатор моего диалога. Сведения о здоровье не запрашиваются.</p>
<p>Разрешаю с автоматизацией и без неё собирать, записывать, систематизировать, хранить, уточнять, извлекать, использовать, передавать в необходимом объёме для хостинга Beget и ответа через выбранный VK или MAX, блокировать, обезличивать, удалять и уничтожать данные. Подробности об инфраструктуре и защите формы — в политике.</p>
<p>Согласие действует до достижения этих целей или отзыва. Для истории предел — три года после последнего визита или обращения, для отменённой или неподтверждённой заявки — один год, если цель не исчерпана раньше. Отозвать можно по почте или лично по указанным контактам. После проверки принадлежности запроса обработка на основании согласия прекращается, данные уничтожаются в законный срок, если нет самостоятельного основания продолжить обработку.</p>
<p>Подтверждаю действие отдельной отметкой и отправкой формы или кнопкой «Даю согласие» в личном диалоге и отправкой заявки. Без согласия можно обсудить запись с мастером по телефону. Это согласие не распространяется на рекламу, аналитику или публикацию отзывов.</p>
<a href="privacy.html">Политика</a> · <a href="rules.html">Правила</a></main></body></html>
$doc$,'7cf01b6a3ba34354c3f0bedeccd5b0e978f8c6f91fc019c6da2827a51afa8383');
INSERT INTO "LegalVersion"(id,kind,revision,content,sha256) VALUES ('privacy-1','privacy','1',$doc$<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Политика обработки персональных данных · Ла Ви</title>
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'none'" />
  <meta name="referrer" content="strict-origin-when-cross-origin" />
  <meta name="theme-color" content="#090909" />
  <link rel="icon" type="image/png" href="images/brand/favicon-64.png" />
  <link rel="stylesheet" href="fonts.css" />
  <link rel="stylesheet" href="styles.css" />
  <link rel="stylesheet" href="legal.css" />
</head>
<body><main class="legal"><a href="./">← Ла Ви</a><h1>Политика обработки персональных данных</h1><p>Редакция 1 · 18 декабря 2026 г.</p><p>Самозанятый Шорников Никита Евгеньевич, «Ла Ви». Адрес оказания услуг и обращений — Нижегородская область, Арзамас, Комсомольский бульвар, д. 8Б, 4 этаж. Почта <a href="mailto:Grouli123@yandex.ru">Grouli123@yandex.ru</a>, телефон <a href="tel:+79535504730">+7 (953) 550-47-30</a>.</p>
<p>Оператор самостоятельно обрабатывает данные совершеннолетних посетителей сайта, клиентов и обратившихся лиц. Доступ к управлению записями имеет владелец. Электронные анкеты здоровья, паспортные данные и платёжные карты для записи не нужны. Не присылайте диагнозы в чат.</p>
<p>Запись и договор. По вашей инициативе для согласования и исполнения услуги используются имя, телефон, услуга, расписание, статус, посещение, факт оплаты на месте и остаток курса в необходимом объёме (п. 5 ч. 1 ст. 6 закона № 152-ФЗ). Для онлайн-формы, истории в выбранном канале и добровольного кода запрашивается отдельное согласие (п. 1). Сервисные уведомления касаются только записи, напоминания можно отключить в боте. Рекламных рассылок нет.</p>
<p>Обращения, отзыв и доказательство законности. Идентификатор клиента, способ связи, дата, предмет, решение, редакция согласия и подтверждающее действие обрабатываются для исполнения обязанностей оператора (п. 2 ч. 1 ст. 6, ст. 9, 20, 21). Чеки НПД оформляются отдельно. Мы не принимаем решений с юридическими последствиями исключительно автоматически.</p>
<p>Защита и работа сайта. Сервер получает IP, дату, запрошенный адрес и технические сведения браузера. Они нужны для доставки страниц, противодействия спаму и расследования сбоев (п. 7 ч. 1 ст. 6 при соблюдении прав пользователей). SmartCaptcha Яндекса проверяет взаимодействие браузера с формой, сервер проверяет токен и IP. По телефону можно записаться без формы.</p>
<p>Хранение и получатели. Рабочая БД PostgreSQL размещена на VPS Beget в РФ. При обращении через VK или MAX платформа получает сообщения, идентификатор и ответы по своим правилам. Вебхуки обрабатываются в зашифрованной очереди. Telegram служит только для справок, платформа видит взаимодействие с ботом. Технические уведомления владельцу через MAX и почту Beget не предназначены для клиентских сведений. При обращении по электронной почте участвует почтовый провайдер Яндекса. Не направляйте лишние документы. Оператор не планирует передачу клиентской базы за границу. Переход на сторонние ресурсы открывает их собственные сервисы.</p>
<p>Сбор, запись, систематизация, хранение, уточнение, использование, ограниченное предоставление, блокирование, обезличивание, удаление и уничтожение выполняются автоматически и вручную. Используются HTTPS, ограничение прав, двухфакторная защита администратора, журналирование и зашифрованные резервные копии. При нарушении проверяем событие, ограничиваем доступ и уведомляем уполномоченные органы в предусмотренных законом случаях.</p>
<p>Данные хранятся до исчерпания цели. Пределы для пересмотра — три года с последнего визита или обращения для истории, год для отменённых и неподтверждённых заявок, 30 дней для технических журналов и копий. Обязательные документы, неисполненные договоры, доказательства и претензии рассматриваются отдельно. При прекращении основания данные удаляются либо обезличиваются, доступ к старым копиям ограничивается.</p>
<p>Можно запросить сведения, уточнение, блокирование, прекращение обработки, отзыв согласия или уничтожение через указанные контакты. Укажите способ связи и данные, достаточные для проверки обращения. Мы проверим личность соразмерно запросу. Можно обращаться в Роскомнадзор или суд. Отзыв не прекращает исполнение обязательных требований закона. Политика доступна на этой странице, изменения целей могут потребовать нового согласия.</p>
<p><a href="cookies.html" id="cookies">Cookie, аналитика и карты</a> · <a href="consent.html">Отдельное согласие</a></p>
<a href="privacy.html">Политика</a> · <a href="rules.html">Правила</a></main></body></html>
$doc$,'dbd6fcf61afe3e2e6d48abbe381a0023796305bdcfcf16494edde29cfbe44739');
INSERT INTO "LegalVersion"(id,kind,revision,content,sha256) VALUES ('cookies-1','cookies','1',$doc$<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Cookie и выбор посетителя · Ла Ви</title>
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'none'" />
  <meta name="referrer" content="strict-origin-when-cross-origin" />
  <meta name="theme-color" content="#090909" />
  <link rel="icon" type="image/png" href="images/brand/favicon-64.png" />
  <link rel="stylesheet" href="fonts.css" />
  <link rel="stylesheet" href="styles.css" />
  <link rel="stylesheet" href="legal.css" />
</head>
<body><main class="legal"><a href="./">← Ла Ви</a><h1>Cookie и выбор посетителя</h1><p>Редакция 1 · 18 декабря 2026 г.</p><p>Самозанятый Шорников Никита Евгеньевич, «Ла Ви». Адрес оказания услуг и обращений — Нижегородская область, Арзамас, Комсомольский бульвар, д. 8Б, 4 этаж. Почта <a href="mailto:Grouli123@yandex.ru">Grouli123@yandex.ru</a>, телефон <a href="tel:+79535504730">+7 (953) 550-47-30</a>.</p>
<p>Для работы формы используются технические средства защиты от подделки запросов, локальная память браузера и SmartCaptcha Яндекса. Блокировка необходимых механизмов может помешать записи. Альтернатива — звонок мастеру.</p>
<p>Метрика Яндекса выключена при строгом режиме или без номера счётчика. Когда она доступна, только после «Принять» сервис может получить IP, браузер, идентификатор cookie и ограниченные события навигации. Вебвизор отключён. Отказ не мешает заказу. Выбор сохраняется локально до изменения или очистки хранилища. Откройте настройки cookie внизу главной страницы для изменения. При отказе удаляются доступные cookie Метрики на сайте. Сторонние данные можно очистить в настройках браузера.</p>
<p>Карта загружается по отдельному действию при разрешённой интеграции. Ссылка на маршрут открывает Яндекс Карты, которые получают технические данные соединения.</p>
<a href="privacy.html">Политика</a> · <a href="rules.html">Правила</a></main></body></html>
$doc$,'33bfb2df16c1d1817bacac2234e7b5d3dfa4063aca204fc941e06505df5bd338');
INSERT INTO "LegalVersion"(id,kind,revision,content,sha256) VALUES ('rules-1','rules','1',$doc$<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Правила записи и оказания услуг · Ла Ви</title>
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'none'" />
  <meta name="referrer" content="strict-origin-when-cross-origin" />
  <meta name="theme-color" content="#090909" />
  <link rel="icon" type="image/png" href="images/brand/favicon-64.png" />
  <link rel="stylesheet" href="fonts.css" />
  <link rel="stylesheet" href="styles.css" />
  <link rel="stylesheet" href="legal.css" />
</head>
<body><main class="legal"><a href="./">← Ла Ви</a><h1>Правила записи и оказания услуг</h1><p>Редакция 1 · 18 декабря 2026 г.</p><p>Самозанятый Шорников Никита Евгеньевич, «Ла Ви». Адрес оказания услуг и обращений — Нижегородская область, Арзамас, Комсомольский бульвар, д. 8Б, 4 этаж. Почта <a href="mailto:Grouli123@yandex.ru">Grouli123@yandex.ru</a>, телефон <a href="tel:+79535504730">+7 (953) 550-47-30</a>.</p>
<p>Онлайн-запись рассчитана на взрослых от 18 лет. Выберите услугу, время и при желании курс. Заявка ожидает звонка мастера. Приходите после подтверждения. Неподтверждённая бронь может быть снята автоматически. Для отмены или переноса позвоните заранее. В личном чате можно отменить свою запись. При опоздании согласуйте оставшееся время или новую дату. Штраф за неявку этими правилами не вводится.</p>
<p>Стоимость и длительность указаны в каталоге. Согласуйте окончательную цену при подтверждении. Оплата на месте без онлайн-предоплаты, чек передаёт исполнитель. Изменение прайса само по себе не меняет заключённый договор. Отказ от услуги возможен с оплатой фактически понесённых исполнителем расходов по закону. Претензии направляйте исполнителю по указанным контактам.</p>
<p>Первый визит — скидка 10%. Вместо неё новый посетитель может указать код друга для скидки 15%. Мастер или личный бот выдаёт код после подтверждения записи или визита. Бонус 15% пригласившему начисляется после первого состоявшегося визита друга. Лимит — три начисления за месяц. Отмена до визита не начисляет бонус. Самоприглашение исключено. День красоты — до 20% на комплексы в объявленный день. Скидки не складываются.</p>
<p>Курс одной процедуры оплачивается при первом посещении. Пять сеансов дают скидку 10%, десять — 15%. Первый сеанс входит в количество. Срок конкретного курса проверьте при выборе, даты остальных визитов согласуйте с мастером. Для прекращения курса и расчёта возврата за неоказанные услуги обратитесь к мастеру. Права потребителя сохраняются.</p>
<p>Услуги позиционируются как эстетический уход и отдых. Это не диагностика и не замена лечения. <a href="memo.html">Перед визитом</a>.</p>
<a href="privacy.html">Политика</a> · <a href="rules.html">Правила</a></main></body></html>
$doc$,'52692e763b881dae89503393002b9238b48835a750eef4c4a4a2cb3a4332af1a');
INSERT INTO "LegalVersion"(id,kind,revision,content,sha256) VALUES ('memo-1','memo','1',$doc$<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Перед визитом · Ла Ви</title>
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'none'" />
  <meta name="referrer" content="strict-origin-when-cross-origin" />
  <meta name="theme-color" content="#090909" />
  <link rel="icon" type="image/png" href="images/brand/favicon-64.png" />
  <link rel="stylesheet" href="fonts.css" />
  <link rel="stylesheet" href="styles.css" />
  <link rel="stylesheet" href="legal.css" />
</head>
<body><main class="legal"><a href="./">← Ла Ви</a><h1>Перед визитом</h1><p>Редакция 1 · 18 декабря 2026 г.</p><p>Самозанятый Шорников Никита Евгеньевич, «Ла Ви». Адрес оказания услуг и обращений — Нижегородская область, Арзамас, Комсомольский бульвар, д. 8Б, 4 этаж. Почта <a href="mailto:Grouli123@yandex.ru">Grouli123@yandex.ru</a>, телефон <a href="tel:+79535504730">+7 (953) 550-47-30</a>.</p>
<p>Оставьте время для переодевания. Уточните у мастера технику и интенсивность. При дискомфорте попросите сделать паузу или остановить процедуру. Можно отказаться в любой момент.</p>
<p>Если вы плохо себя чувствуете, перенесите визит. При сомнениях в безопасности процедуры, беременности, аллергии на компоненты ухода, повреждениях кожи, после операции или при хронических заболеваниях предварительно обсудите выбранную процедуру с врачом. Это не исчерпывающий список и не медицинское заключение.</p>
<p>Не вводите медицинскую информацию в форму и не отправляйте её ботам. Памятка не требует анкеты, подписи или отказа от ваших прав.</p>
<a href="privacy.html">Политика</a> · <a href="rules.html">Правила</a></main></body></html>
$doc$,'baf3795d97eb117d90a3cb39fa497bc49b3c8ade1ca45f587006fe91249b60bc');

INSERT INTO "ConsentEvent" ("clientId",kind,channel,action,status,at)
SELECT id,'processing','unknown','policyAcceptedAt','legacy',policy_accepted_at FROM clients WHERE policy_accepted_at IS NOT NULL;

CREATE FUNCTION guard_privacy_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Immutable evidence'; END $$;
CREATE TRIGGER immutable_documents BEFORE UPDATE OR DELETE ON "LegalVersion" FOR EACH ROW EXECUTE FUNCTION guard_privacy_history();
CREATE TRIGGER immutable_consent BEFORE UPDATE OR DELETE ON "ConsentEvent" FOR EACH ROW EXECUTE FUNCTION guard_privacy_history();
CREATE TRIGGER immutable_actions BEFORE UPDATE OR DELETE ON "PrivacyLog" FOR EACH ROW EXECUTE FUNCTION guard_privacy_history();

DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='sg_runtime') THEN
 GRANT SELECT ON "LegalVersion" TO sg_runtime;
 GRANT SELECT,INSERT ON "ConsentEvent","PrivacyLog" TO sg_runtime;
 GRANT SELECT,INSERT,UPDATE ON "StudioReview","PrivacyRequest","VisitNotice","PrivacyConfig" TO sg_runtime;
 GRANT SELECT,INSERT,DELETE ON "ReminderStop" TO sg_runtime;
 GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO sg_runtime;
 END IF;
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='sg_backup') THEN
 GRANT SELECT ON "LegalVersion","ConsentEvent","PrivacyLog","StudioReview","PrivacyRequest","VisitNotice","PrivacyConfig","ReminderStop" TO sg_backup;
 GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO sg_backup;
 END IF;
END $$;
COMMIT;
