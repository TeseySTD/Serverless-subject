import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
process.env.TABLE_NAME = 'test-table';
process.env.QUEUE_URL = 'https://sqs/normal';
process.env.QUEUE_HIGH_URL = 'https://sqs/high';
const { ddb } = await import('../../src/lib/db.js');
const tasks = await import('../../src/tasks.js');
const worker = await import('../../src/worker.js');
const { SQSClient } = await import('@aws-sdk/client-sqs');

let sent, puts;
beforeEach(() => {
  sent = []; puts = [];
  SQSClient.prototype.send = async (cmd) => { sent.push(cmd.input); return { MessageId: 'm-1' }; };
  ddb.send = async (cmd) => { puts.push(cmd.input); return {}; };
});
const ev = (body) => ({ pathParameters: { orgId: 'demo' }, body: JSON.stringify(body) });
const rec = (id, body, rc = '1') => ({
  messageId: id, body: JSON.stringify({ orgId: 'demo', enqueuedAt: new Date().toISOString(), ...body }),
  attributes: { ApproximateReceiveCount: rc }, eventSourceARN: 'arn:aws:sqs:eu-central-1:1:lab6-api-dev-tasks',
});

test('202 Accepted, normal queue by default', async () => {
  const r = await tasks.enqueue(ev({ taskId: 't1', title: 'x' }));
  assert.equal(r.statusCode, 202);
  assert.equal(sent[0].QueueUrl, 'https://sqs/normal');
});
test('priority high goes to the high queue', async () => {
  await tasks.enqueue(ev({ taskId: 't1', title: 'x', priority: 'high' }));
  assert.equal(sent[0].QueueUrl, 'https://sqs/high');
  assert.equal(JSON.parse(sent[0].MessageBody).priority, 'high');
});
test('422 without taskId and title, nothing sent', async () => {
  const r = await tasks.enqueue(ev({}));
  assert.equal(r.statusCode, 422);
  assert.equal(JSON.parse(r.body).errors.length, 2);
  assert.equal(sent.length, 0);
});
test('422 on unknown priority', async () => {
  assert.equal((await tasks.enqueue(ev({ taskId: 't', title: 'x', priority: 'urgent' }))).statusCode, 422);
});
test('batch: only the failed message is reported', async () => {
  const r = await worker.handler({ Records: [rec('a', { taskId: '1', title: 'ok' }), rec('b', { taskId: '2', title: 'please fail' }), rec('c', { taskId: '3', title: 'ok' })] });
  assert.deepEqual(r, { batchItemFailures: [{ itemIdentifier: 'b' }] });
  assert.equal(puts.length, 2);
});
test('duplicate (ConditionalCheckFailed) is a success', async () => {
  ddb.send = async () => { throw Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' }); };
  assert.deepEqual(await worker.handler({ Records: [rec('a', { taskId: '1', title: 'ok' }, '2')] }), { batchItemFailures: [] });
});
test('other DynamoDB errors are retried', async () => {
  ddb.send = async () => { throw Object.assign(new Error('x'), { name: 'ProvisionedThroughputExceededException' }); };
  assert.deepEqual(await worker.handler({ Records: [rec('a', { taskId: '1', title: 'ok' })] }), { batchItemFailures: [{ itemIdentifier: 'a' }] });
});
test('worker writes idempotently with queue name and latency', async () => {
  await worker.handler({ Records: [rec('a', { taskId: '1', title: 'ok', priority: 'normal' })] });
  assert.equal(puts[0].ConditionExpression, 'attribute_not_exists(SK)');
  assert.equal(puts[0].Item.SK, 'TASK#1');
  assert.equal(puts[0].Item.queue, 'lab6-api-dev-tasks');
  assert.ok(puts[0].Item.latencyMs >= 0);
});
