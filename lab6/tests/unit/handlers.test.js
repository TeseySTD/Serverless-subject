import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
process.env.TABLE_NAME = 'test-table';
process.env.API_TOKEN = 'secret';
const { ddb } = await import('../../src/lib/db.js');
const orgs = await import('../../src/organizations.js');
const users = await import('../../src/users.js');
const auth = await import('../../src/authorizer.js');

let calls;
const cancelled = (...codes) => Object.assign(new Error('cancelled'), {
  name: 'TransactionCanceledException',
  CancellationReasons: codes.map((Code) => ({ Code })),
});
function mock(fn) { calls = []; ddb.send = async (cmd) => { calls.push(cmd); return fn(cmd); }; }
const ev = (body, pathParameters = {}) => ({ body: typeof body === 'string' ? body : JSON.stringify(body), pathParameters });
const parse = (r) => ({ ...r, json: JSON.parse(r.body) });
beforeEach(() => mock(() => ({})));

test('400 on invalid JSON', async () => {
  assert.equal((await orgs.create(ev('{bad'))).statusCode, 400);
});
test('422 on missing fields', async () => {
  assert.equal((await orgs.create(ev({ orgId: '1' }))).statusCode, 422);
});
test('201 on org create, two puts in one transaction', async () => {
  const r = await orgs.create(ev({ orgId: '42', name: 'Dept' }));
  assert.equal(r.statusCode, 201);
  assert.equal(calls[0].input.TransactItems.length, 2);
});
test('409 when orgId taken, by CancellationReasons index', async () => {
  mock(() => { throw cancelled('ConditionalCheckFailed', 'None'); });
  assert.match(parse(await orgs.create(ev({ orgId: '42', name: 'Dept' }))).json.error, /orgId/);
});
test('409 when org name taken', async () => {
  mock(() => { throw cancelled('None', 'ConditionalCheckFailed'); });
  assert.match(parse(await orgs.create(ev({ orgId: '42', name: 'Dept' }))).json.error, /name/);
});
test('404 on user create when org is missing', async () => {
  mock(() => { throw cancelled('ConditionalCheckFailed', 'None', 'None'); });
  const r = await users.create(ev({ userId: 'u1', name: 'A', email: 'a@b.com' }, { orgId: '42' }));
  assert.equal(r.statusCode, 404);
});
test('409 on user create when email is taken', async () => {
  mock(() => { throw cancelled('None', 'None', 'ConditionalCheckFailed'); });
  const r = parse(await users.create(ev({ userId: 'u1', name: 'A', email: 'a@b.com' }, { orgId: '42' })));
  assert.equal(r.statusCode, 409);
  assert.match(r.json.error, /email/);
});
test('user create lets a soft-deleted userId be reused', async () => {
  await users.create(ev({ userId: 'u1', name: 'A', email: 'A@B.com' }, { orgId: '42' }));
  const put = calls[0].input.TransactItems[1].Put;
  assert.match(put.ConditionExpression, /attribute_exists\(deletedAt\)/);
  assert.equal(calls[0].input.TransactItems[2].Put.Item.PK, 'EMAIL#a@b.com');
});
test('409 on stale version', async () => {
  mock((cmd) => {
    if (cmd.constructor.name === 'GetCommand') return { Item: { name: 'Dept' } };
    throw cancelled('ConditionalCheckFailed');
  });
  const r = await orgs.update(ev({ name: 'Dept', version: 1 }, { orgId: '42' }));
  assert.equal(r.statusCode, 409);
});
test('404 on update of missing org', async () => {
  mock(() => ({}));
  assert.equal((await orgs.update(ev({ name: 'X', version: 1 }, { orgId: '9' }))).statusCode, 404);
});
test('soft delete sets deletedAt and ttl and frees the email lock in one transaction', async () => {
  mock((cmd) => cmd.constructor.name === 'GetCommand' ? { Item: { email: 'a@b.com' } } : {});
  const r = parse(await users.remove({ pathParameters: { orgId: '42', userId: 'u1' } }));
  assert.equal(r.statusCode, 200);
  const [upd, del] = calls[1].input.TransactItems;
  assert.match(upd.Update.UpdateExpression, /deletedAt/);
  assert.match(upd.Update.UpdateExpression, /#ttl/);
  assert.equal(del.Delete.Key.PK, 'EMAIL#a@b.com');
  assert.ok(r.json.ttl > Date.now() / 1000);
});
test('404 on delete of already deleted user', async () => {
  mock(() => ({ Item: { email: 'a@b.com', deletedAt: 'x' } }));
  assert.equal((await users.remove({ pathParameters: { orgId: '42', userId: 'u1' } })).statusCode, 404);
});
test('GET hides soft-deleted users', async () => {
  mock(() => ({ Items: [
    { SK: 'ORG#42', name: 'Dept', version: 1 },
    { SK: 'USER#u1', userId: 'u1', name: 'A', email: 'a@b.com' },
    { SK: 'USER#u2', userId: 'u2', name: 'B', email: 'b@b.com', deletedAt: 'x' },
  ] }));
  const r = parse(await orgs.get({ pathParameters: { orgId: '42' } }));
  assert.deepEqual(r.json.users.map((u) => u.userId), ['u1']);
});
test('authorizer accepts only the right bearer token', async () => {
  assert.equal((await auth.handler({ headers: { authorization: 'Bearer secret' } })).isAuthorized, true);
  assert.equal((await auth.handler({ headers: { authorization: 'Bearer wrong' } })).isAuthorized, false);
  assert.equal((await auth.handler({ headers: {} })).isAuthorized, false);
});
