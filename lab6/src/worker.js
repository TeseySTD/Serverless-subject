import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE } from './lib/db.js';
import { log } from './lib/http.js';

const queueName = (arn = '') => arn.split(':').pop();

/** Process one message.
 * Throws only when the message has to be retried. */
export async function processRecord(record) {
  const task = JSON.parse(record.body);

  // Part G: artificial delay to show what a short visibility timeout does
  if (String(task.title).startsWith('slow')) {
    await new Promise((r) => setTimeout(r, 8000)); // 8 seconds
  }

  // Controlled failure for the part F experiments
  if (String(task.title).toLowerCase().includes('fail')) {
    throw new Error('synthetic failure requested by title');
  }

  const processedAt = new Date();
  const latencyMs = processedAt - new Date(task.enqueuedAt);
  const receiveCount = Number(record.attributes.ApproximateReceiveCount);
  try {
    await ddb.send(new PutCommand({
      TableName: TABLE,
      Item: {
        PK: `ORG#${task.orgId}`,
        SK: `TASK#${task.taskId}`,
        type: 'TASK',
        ...task,
        processedAt: processedAt.toISOString(),
        latencyMs,
        queue: queueName(record.eventSourceARN),
        receiveCount,
      },
      // Idempotency: a retry does not create a duplicate
      ConditionExpression: 'attribute_not_exists(SK)',
    }));
    log('INFO', 'task processed', {
      taskId: task.taskId, messageId: record.messageId, priority: task.priority,
      queue: queueName(record.eventSourceARN), latencyMs, receiveCount,
    });
  } catch (err) {
    if (err.name !== 'ConditionalCheckFailedException') throw err;
    // Already processed earlier: a success too.
    log('INFO', 'duplicate ignored', { taskId: task.taskId, messageId: record.messageId, receiveCount });
  }
}

// Thin loop over the batch: collects ids of messages to retry.
export const handler = async (event) => {
  const batchItemFailures = [];
  for (const record of event.Records) {
    try {
      await processRecord(record);
    } catch (err) {
      log('ERROR', 'task failed', {
        messageId: record.messageId, detail: err.message,
        receiveCount: record.attributes?.ApproximateReceiveCount,
      });
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
};
