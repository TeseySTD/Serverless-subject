import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';

// Created once per execution environment, outside the handler.
const client = new DynamoDBClient({});
export const ddb = DynamoDBDocumentClient.from(client, {
  marshallOptions: { removeUndefinedValues: true },
});
export const TABLE = process.env.TABLE_NAME;

// Key builders: the only place that knows the single-table layout.
export const keys = {
  org: (orgId) => ({ PK: `ORG#${orgId}`, SK: `ORG#${orgId}` }),
  orgName: (name) => ({ PK: `ORGNAME#${name.toLowerCase()}`, SK: 'LOCK' }),
  user: (orgId, userId) => ({ PK: `ORG#${orgId}`, SK: `USER#${userId}` }),
  email: (email) => ({ PK: `EMAIL#${email.toLowerCase()}`, SK: 'LOCK' }),
};
