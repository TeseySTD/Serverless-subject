import { TransactWriteCommand, GetCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE, keys } from './lib/db.js';
import { json, parseBody, fail, failedIndex } from './lib/http.js';
import { validateUser, validateVersion, ttlAfterDays } from './lib/validate.js';

const RETENTION_DAYS = Number(process.env.SOFT_DELETE_RETENTION_DAYS ?? 30);

// POST /organizations/{orgId}/users
export const create = async (event) => {
  try {
    const orgId = event.pathParameters.orgId;
    const body = parseBody(event);
    const errors = validateUser(body);
    if (errors.length) return json(422, { errors });
    const { userId, name } = body;
    const email = body.email.toLowerCase();
    const now = new Date().toISOString();
    await ddb.send(new TransactWriteCommand({ TransactItems: [
      // 0: organization must exist
      { ConditionCheck: { TableName: TABLE, Key: keys.org(orgId),
        ConditionExpression: 'attribute_exists(PK)' } },
      // 1: userId free, or the old user with this id was soft-deleted
      { Put: { TableName: TABLE,
        Item: { ...keys.user(orgId, userId), type: 'USER', orgId, userId, name, email, version: 1, createdAt: now },
        ConditionExpression: 'attribute_not_exists(PK) OR attribute_exists(deletedAt)' } },
      // 2: email lock
      { Put: { TableName: TABLE,
        Item: { ...keys.email(email), orgId, userId },
        ConditionExpression: 'attribute_not_exists(PK)' } },
    ] }));
    return json(201, { orgId, userId, name, email, version: 1, createdAt: now });
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      const i = failedIndex(err);
      if (i === 0) return json(404, { error: 'organization not found' });
      if (i === 1) return json(409, { error: 'userId already exists' });
      return json(409, { error: 'email already taken' });
    }
    return fail(err);
  }
};

// PUT /organizations/{orgId}/users/{userId}  - optimistic locking, email lock swap
export const update = async (event) => {
  try {
    const { orgId, userId } = event.pathParameters;
    const body = parseBody(event);
    const errors = [...validateUser(body, { requireId: false }), ...validateVersion(body)];
    if (errors.length) return json(422, { errors });
    const { name, version } = body;
    const email = body.email.toLowerCase();

    const cur = await ddb.send(new GetCommand({ TableName: TABLE, Key: keys.user(orgId, userId) }));
    if (!cur.Item || cur.Item.deletedAt) return json(404, { error: 'user not found' });

    const now = new Date().toISOString();
    const items = [{ Update: { TableName: TABLE, Key: keys.user(orgId, userId),
      UpdateExpression: 'SET #n = :n, email = :e, version = :next, updatedAt = :t',
      ConditionExpression: 'attribute_exists(PK) AND attribute_not_exists(deletedAt) AND version = :expected',
      ExpressionAttributeNames: { '#n': 'name' },
      ExpressionAttributeValues: { ':n': name, ':e': email, ':expected': version, ':next': version + 1, ':t': now } } }];
    if (cur.Item.email !== email) {
      items.push({ Delete: { TableName: TABLE, Key: keys.email(cur.Item.email),
        ConditionExpression: 'userId = :u AND orgId = :o', ExpressionAttributeValues: { ':u': userId, ':o': orgId } } });
      items.push({ Put: { TableName: TABLE, Item: { ...keys.email(email), orgId, userId },
        ConditionExpression: 'attribute_not_exists(PK)' } });
    }
    await ddb.send(new TransactWriteCommand({ TransactItems: items }));
    return json(200, { orgId, userId, name, email, version: version + 1, updatedAt: now });
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      const i = failedIndex(err);
      if (i === 0) return json(409, { error: 'version is stale, reload the user and retry' });
      if (i === 2) return json(409, { error: 'email already taken' });
      return json(409, { error: 'conflict, retry' });
    }
    return fail(err);
  }
};

// DELETE /organizations/{orgId}/users/{userId}  - variant 2: soft delete
export const remove = async (event) => {
  try {
    const { orgId, userId } = event.pathParameters;
    const cur = await ddb.send(new GetCommand({ TableName: TABLE, Key: keys.user(orgId, userId) }));
    if (!cur.Item || cur.Item.deletedAt) return json(404, { error: 'user not found' });

    const now = new Date();
    const deletedAt = now.toISOString();
    const ttl = ttlAfterDays(RETENTION_DAYS, now.getTime());
    await ddb.send(new TransactWriteCommand({ TransactItems: [
      // 0: mark the user deleted; the item stays until TTL removes it
      { Update: { TableName: TABLE, Key: keys.user(orgId, userId),
        UpdateExpression: 'SET deletedAt = :d, #ttl = :ttl, version = version + :one',
        ConditionExpression: 'attribute_exists(PK) AND attribute_not_exists(deletedAt)',
        ExpressionAttributeNames: { '#ttl': 'ttl' },
        ExpressionAttributeValues: { ':d': deletedAt, ':ttl': ttl, ':one': 1 } } },
      // 1: free the email lock in the same transaction
      { Delete: { TableName: TABLE, Key: keys.email(cur.Item.email),
        ConditionExpression: 'userId = :u AND orgId = :o', ExpressionAttributeValues: { ':u': userId, ':o': orgId } } },
    ] }));
    return json(200, { orgId, userId, deletedAt, ttl });
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      return json(failedIndex(err) === 0 ? 404 : 409, { error: failedIndex(err) === 0 ? 'user not found' : 'conflict, retry' });
    }
    return fail(err);
  }
};
