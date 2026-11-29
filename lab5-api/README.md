# Лабораторна робота 5. HTTP API та DynamoDB на osls

**Варіант 2. М'яке видалення користувача**
Виконав: Скорейко Михайло Михайлович, група 543

REST-інтерфейс для організацій і користувачів на HTTP API, Lambda (Node.js 22, arm64) і DynamoDB. Уся інфраструктура описана в `serverless.yml` і розгортається через osls.

## Структура

```
serverless.yml                 інфраструктура: функції, маршрути, авторизатор, таблиця, IAM
src/lib/db.js                  клієнт DynamoDB і побудова ключів
src/lib/http.js                відповіді, розбір тіла, розбір CancellationReasons
src/lib/validate.js            чиста валідація без AWS (модульні тести)
src/organizations.js           POST, PUT, GET організацій
src/users.js                   POST, PUT, DELETE (м'яке) користувачів
src/authorizer.js              request-авторизатор зі спільним секретом
tests/unit/                    модульні тести (node:test, без хмари)
tests/integration/             інтеграційні тести проти розгорнутого стека
```

## Розгортання і тести

```bash
npm install
export API_TOKEN="$(openssl rand -hex 16)"
npx osls@4 deploy
npx osls@4 info

npm test                                                  # модульні: 23 тести
API_URL=https://<id>.execute-api.eu-central-1.amazonaws.com \
API_TOKEN=$API_TOKEN npm run test:integration             # інтеграційні: 8 тестів
```

## API

| Метод і шлях | Опис | Коди |
|---|---|---|
| `POST /organizations` | створити організацію | 201, 400, 409, 422 |
| `GET /organizations/{orgId}` | організація з активними користувачами | 200, 404 |
| `PUT /organizations/{orgId}` | оновити, потрібен `version` | 200, 404, 409, 422 |
| `POST /organizations/{orgId}/users` | додати користувача | 201, 404, 409, 422 |
| `PUT /organizations/{orgId}/users/{userId}` | оновити, потрібен `version` | 200, 404, 409, 422 |
| `DELETE /organizations/{orgId}/users/{userId}` | м'яке видалення (варіант 2) | 200, 404 |

Усі маршрути захищені авторизатором: без заголовка `Authorization` шлюз повертає 401, з неправильним токеном 403.

## Модель даних

### Патерни доступу

| # | Патерн | Операція | Ключ |
|---|---|---|---|
| 1 | Створити організацію | TransactWrite: Put + Put | `ORG#id / ORG#id`, `ORGNAME#name / LOCK` |
| 2 | Додати користувача | TransactWrite: ConditionCheck + Put + Put | `ORG#id`, `ORG#id / USER#uid`, `EMAIL#email / LOCK` |
| 3 | Оновити організацію | GetItem + TransactWrite: Update (+ заміна замка назви) | `ORG#id / ORG#id` |
| 4 | Оновити користувача | GetItem + TransactWrite: Update (+ заміна замка email) | `ORG#id / USER#uid` |
| 5 | Організація з користувачами | **Query** `PK = ORG#id` | `ORG#id` |
| 6 | Чи зайнятий email | **GetItem** | `EMAIL#email / LOCK` |
| 7 | М'яко видалити користувача (варіант 2) | GetItem + TransactWrite: Update + Delete | `ORG#id / USER#uid`, `EMAIL#email / LOCK` |

Жоден патерн не використовує Scan.

### Обраний підхід: одна таблиця з узагальненими ключами

Таблиця `lab5-api-dev`, ключі `PK` (String, HASH) і `SK` (String, RANGE), provisioned 5/5, TTL за атрибутом `ttl`. Вторинних індексів немає: усі патерни виконуються за первинним ключем.

| Елемент | PK | SK | Атрибути |
|---|---|---|---|
| Організація | `ORG#<orgId>` | `ORG#<orgId>` | name, description, version, createdAt, updatedAt |
| Користувач | `ORG#<orgId>` | `USER#<userId>` | name, email, version, createdAt, updatedAt, deletedAt, ttl |
| Замок назви | `ORGNAME#<name у нижньому регістрі>` | `LOCK` | orgId |
| Замок email | `EMAIL#<email у нижньому регістрі>` | `LOCK` | orgId, userId |

Чому так:
- Організація і її користувачі мають спільний `PK`, тому патерн 5 є одним Query, а не двома запитами чи Scan.
- `SK` з префіксами `ORG#` і `USER#` відрізняє типи елементів в одному розділі.
- Унікальність email і назви гарантує лише первинний ключ, тому для кожного значення є окремий елемент-замок. Він пишеться в одній транзакції з основним елементом з умовою `attribute_not_exists(PK)`, тож перевірка і запис атомарні, і гонки немає.
- Окрема таблиця для замків теж працювала б, але одна таблиця дає одну політику IAM, одну місткість 5/5 і одну транзакцію в межах таблиці.

### Оптимістичне блокування

Кожен елемент має `version`. Оновлення виконується з умовою `version = :expected` і збільшує версію. Якщо хтось змінив елемент раніше, умова не виконується, транзакцію скасовано, і клієнт отримує 409 замість мовчазного перезапису. Яка саме умова не виконалася, визначається за позицією в `CancellationReasons`.

## Варіант 2. М'яке видалення

`DELETE /organizations/{orgId}/users/{userId}` не видаляє елемент. В одній транзакції:
1. `Update` користувача: `SET deletedAt, ttl = now + 30 діб, version = version + 1` з умовою `attribute_exists(PK) AND attribute_not_exists(deletedAt)`;
2. `Delete` замка `EMAIL#<email>` з умовою, що він належить саме цьому користувачу.

Наслідки:
- `GET /organizations/{orgId}` не повертає користувачів з `deletedAt`.
- Email звільняється одразу, тож його можна зареєструвати знову, навіть поки видалений елемент ще існує.
- Той самий `userId` теж можна використати знову: умова створення `attribute_not_exists(PK) OR attribute_exists(deletedAt)`.
- Повторне видалення повертає 404.
- TTL увімкнено в `serverless.yml` через `TimeToLiveSpecification`, і DynamoDB згодом фізично видалить елемент сам, безкоштовно.

### Чому TTL не годиться як гарантія негайного видалення

TTL видаляє прострочені елементи фоновим процесом, без гарантій щодо часу: зазвичай протягом кількох днів після `ttl`. До цього моменту елемент лишається в таблиці, повертається в Query, Scan і GetItem і займає місце. Тому код сам фільтрує видалених користувачів за `deletedAt` і в тій самій транзакції звільняє замок email, а TTL використовується лише як прибирання сміття. Якщо дані треба прибрати негайно (наприклад, на вимогу про видалення персональних даних), потрібен явний `DeleteItem`.

## Вартість

Lambda, DynamoDB (provisioned 5/5 у межах безкоштовних 25 одиниць) і журнали вкладаються в безстроковий безкоштовний рівень.

API Gateway HTTP API безкоштовного рівня не має, тому рахується окремо: $1,00 за 1 млн запитів. Робота використала кілька сотень запитів, разом із повторними прогонами менше 1500, тобто менше $0,0015. Функції за шлюзом для цих запитів коштують $0.

## Створені ресурси (eu-central-1, стек `lab5-api-dev`)

- HTTP API `dev-lab5-api` з 6 маршрутами і авторизатором `tokenAuthorizer`
- 7 функцій Lambda `lab5-api-dev-*` і роль виконання
- таблиця DynamoDB `lab5-api-dev`
- групи журналів `/aws/lambda/lab5-api-dev-*` (ретеншен 7 діб)
- бакет артефактів розгортання `lab5-api-dev-serverlessdeploymentbucket-*`

Прибирання: `npx osls@4 remove`, потім видалити групи журналів.
