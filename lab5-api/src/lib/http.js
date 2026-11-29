export const json = (statusCode, body) => ({
  statusCode,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export function parseBody(event) {
  if (!event.body) return {};
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body, 'base64').toString('utf8')
    : event.body;
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error('body is not valid JSON');
    err.statusCode = 400;
    throw err;
  }
}

export function fail(err) {
  if (err.statusCode) return json(err.statusCode, { error: err.message });
  console.error(JSON.stringify({ level: 'ERROR', name: err.name, message: err.message }));
  return json(500, { error: 'internal error' });
}

// Names the condition that failed inside a transaction, by position.
export function failedIndex(err) {
  return (err.CancellationReasons ?? []).findIndex((r) => r.Code === 'ConditionalCheckFailed');
}
