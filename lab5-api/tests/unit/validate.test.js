import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateUser, validateOrg, validateVersion, isActive, ttlAfterDays } from '../../src/lib/validate.js';

test('valid user passes', () => {
  assert.deepEqual(validateUser({ userId: 'u1', name: 'Alice', email: 'a@b.com' }), []);
});
test('user without fields gives three errors', () => {
  assert.equal(validateUser({}).length, 3);
});
test('bad email is rejected', () => {
  assert.deepEqual(validateUser({ userId: 'u1', name: 'A', email: 'nope' }), ['email is not valid']);
});
test('name longer than 100 chars is rejected', () => {
  assert.equal(validateUser({ userId: 'u1', name: 'x'.repeat(101), email: 'a@b.com' }).length, 1);
});
test('userId is optional on update', () => {
  assert.deepEqual(validateUser({ name: 'A', email: 'a@b.com' }, { requireId: false }), []);
});
test('org requires orgId and name', () => {
  assert.equal(validateOrg({}).length, 2);
  assert.deepEqual(validateOrg({ orgId: '42', name: 'Dept' }), []);
});
test('version must be a positive integer', () => {
  assert.deepEqual(validateVersion({ version: 1 }), []);
  assert.equal(validateVersion({ version: '1' }).length, 1);
  assert.equal(validateVersion({}).length, 1);
});
test('soft-deleted user is not active', () => {
  assert.equal(isActive({ name: 'A' }), true);
  assert.equal(isActive({ name: 'A', deletedAt: '2026-11-29T10:00:00Z' }), false);
});
test('ttl is epoch seconds N days ahead', () => {
  assert.equal(ttlAfterDays(30, 1_000_000_000_000), 1_000_000_000 + 30 * 86400);
});
