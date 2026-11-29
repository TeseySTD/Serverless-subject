import { TransactWriteCommand, QueryCommand, GetCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE, keys } from './lib/db.js';
import { json, parseBody, fail, failedIndex } from './lib/http.js';
import { validateOrg, validateVersion, isActive } from './lib/validate.js';

// POST /organizations
export const create = async (event) => {
  try {
    const body = parseBody(event);
    const errors = validateOrg(body);
    if (errors.length) return json(422, { errors });
    const { orgId, name, description } = body;
    const now = new Date().toISOString();
    await ddb.send(new TransactWriteCommand({ TransactItems: [
      { Put: { TableName: TABLE,
        Item: { ...keys.org(orgId), type: 'ORG', orgId, name, description, version: 1, createdAt: now },
        ConditionExpression: 'attribute_not_exists(PK)' } },
      { Put: { TableName: TABLE,
        Item: { ...keys.orgName(name), orgId },
        ConditionExpression: 'attribute_not_exists(PK)' } },
    ] }));
    return json(201, { orgId, name, description, version: 1, createdAt: now });
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      const who = failedIndex(err) === 0 ? 'orgId' : 'name';
      return json(409, { error: `${who} already exists` });
    }
    return fail(err);
  }
};

// PUT /organizations/{orgId}  - optimistic locking by version
export const update = async (event) => {
  try {
    const orgId = event.pathParameters.orgId;
    const body = parseBody(event);
    const errors = [...validateOrg(body, { requireId: false }), ...validateVersion(body)];
    if (errors.length) return json(422, { errors });
    const { name, description, version } = body;

    const cur = await ddb.send(new GetCommand({ TableName: TABLE, Key: keys.org(orgId) }));
    if (!cur.Item) return json(404, { error: 'organization not found' });

    const now = new Date().toISOString();
    const items = [{ Update: { TableName: TABLE, Key: keys.org(orgId),
      UpdateExpression: 'SET #n = :n, #desc = :d, version = :next, updatedAt = :t',
      ConditionExpression: 'attribute_exists(PK) AND version = :expected',
      ExpressionAttributeNames: { '#n': 'name', '#desc': 'description' },
      ExpressionAttributeValues: { ':n': name, ':d': description ?? null, ':expected': version,
        ':next': version + 1, ':t': now } } }];
    const renamed = cur.Item.name.toLowerCase() !== name.toLowerCase();
    if (renamed) {
      // Name is unique too: swap the lock in the same transaction.
      items.push({ Delete: { TableName: TABLE, Key: keys.orgName(cur.Item.name),
        ConditionExpression: 'orgId = :o', ExpressionAttributeValues: { ':o': orgId } } });
      items.push({ Put: { TableName: TABLE, Item: { ...keys.orgName(name), orgId },
        ConditionExpression: 'attribute_not_exists(PK)' } });
    }
    await ddb.send(new TransactWriteCommand({ TransactItems: items }));
    return json(200, { orgId, name, description, version: version + 1, updatedAt: now });
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      const i = failedIndex(err);
      if (i === 0) return json(409, { error: 'version is stale, reload the organization and retry' });
      if (i === 2) return json(409, { error: 'name already exists' });
      return json(409, { error: 'conflict, retry' });
    }
    return fail(err);
  }
};

// GET /organizations/{orgId}  - organization with its users, one Query by PK
export const get = async (event) => {
  try {
    const orgId = event.pathParameters.orgId;
    const res = await ddb.send(new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': `ORG#${orgId}` },
    }));
    const items = res.Items ?? [];
    const org = items.find((i) => i.SK === `ORG#${orgId}`);
    if (!org) return json(404, { error: 'organization not found' });
    const users = items
      .filter((i) => i.SK.startsWith('USER#') && isActive(i))
      .map(({ userId, name, email, version, createdAt, updatedAt }) => ({ userId, name, email, version, createdAt, updatedAt }));
    const { name, description, version, createdAt, updatedAt } = org;
    return json(200, { orgId, name, description, version, createdAt, updatedAt, users });
  } catch (err) {
    return fail(err);
  }
};
