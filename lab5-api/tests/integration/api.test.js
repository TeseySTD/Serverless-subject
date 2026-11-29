// Runs against the deployed stack:
//   API_URL=https://xxxx.execute-api.eu-central-1.amazonaws.com API_TOKEN=... npm run test:integration
import { test } from 'node:test';
import assert from 'node:assert/strict';

const API = process.env.API_URL;
const TOKEN = process.env.API_TOKEN;
if (!API || !TOKEN) throw new Error('set API_URL and API_TOKEN');

const run = Date.now().toString(36);          // unique ids per run
const orgId = `it-${run}`;
const email = `it-${run}@example.com`;

async function call(method, path, body, { token = TOKEN, raw } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(API + path, { method, headers, body: raw ?? (body ? JSON.stringify(body) : undefined) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

test('401 without token', async () => {
  assert.equal((await call('POST', '/organizations', {}, { token: null })).status, 401);
});
test('403 with wrong token', async () => {
  assert.equal((await call('POST', '/organizations', {}, { token: 'wrong' })).status, 403);
});
test('400 on invalid JSON', async () => {
  assert.equal((await call('POST', '/organizations', null, { raw: '{bad' })).status, 400);
});
test('422 on missing name', async () => {
  assert.equal((await call('POST', '/organizations', { orgId })).status, 422);
});
test('201 then 409 on organization create', async () => {
  assert.equal((await call('POST', '/organizations', { orgId, name: `Org ${run}` })).status, 201);
  assert.equal((await call('POST', '/organizations', { orgId, name: `Org ${run}` })).status, 409);
});
test('404 on user in missing organization', async () => {
  assert.equal((await call('POST', `/organizations/missing-${run}/users`, { userId: 'u1', name: 'A', email: `x-${email}` })).status, 404);
});
test('user create, email uniqueness, optimistic locking', async () => {
  assert.equal((await call('POST', `/organizations/${orgId}/users`, { userId: 'u1', name: 'Alice', email })).status, 201);
  assert.equal((await call('POST', `/organizations/${orgId}/users`, { userId: 'u2', name: 'Bob', email })).status, 409);
  assert.equal((await call('PUT', `/organizations/${orgId}/users/u1`, { name: 'Alice B', email, version: 1 })).status, 200);
  assert.equal((await call('PUT', `/organizations/${orgId}/users/u1`, { name: 'Alice C', email, version: 1 })).status, 409);
});
test('variant 2: soft delete hides the user and frees the email', async () => {
  assert.equal((await call('DELETE', `/organizations/${orgId}/users/u1`)).status, 200);
  const org = await call('GET', `/organizations/${orgId}`);
  assert.equal(org.status, 200);
  assert.equal(org.body.users.find((u) => u.userId === 'u1'), undefined);
  assert.equal((await call('DELETE', `/organizations/${orgId}/users/u1`)).status, 404);
  assert.equal((await call('POST', `/organizations/${orgId}/users`, { userId: 'u2', name: 'Bob', email })).status, 201);
});
