// Pure functions without AWS dependencies: covered by unit tests.
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export function validateUser(input, { requireId = true } = {}) {
  const errors = [];
  if (requireId && !ID.test(input.userId ?? '')) errors.push('userId is required (1-64 chars: letters, digits, _ or -)');
  if (!input.name || typeof input.name !== 'string' || input.name.length > 100)
    errors.push('name is required, max 100 chars');
  if (typeof input.email !== 'string' || !EMAIL.test(input.email)) errors.push('email is not valid');
  return errors;
}

export function validateOrg(input, { requireId = true } = {}) {
  const errors = [];
  if (requireId && !ID.test(input.orgId ?? '')) errors.push('orgId is required (1-64 chars: letters, digits, _ or -)');
  if (!input.name || typeof input.name !== 'string' || input.name.length > 100)
    errors.push('name is required, max 100 chars');
  if (input.description !== undefined && typeof input.description !== 'string')
    errors.push('description must be a string');
  return errors;
}

export function validateVersion(input) {
  return Number.isInteger(input.version) && input.version > 0 ? [] : ['version is required (positive integer)'];
}

// Soft delete: users with deletedAt are hidden from lists.
export const isActive = (item) => !item.deletedAt;

// TTL value: epoch seconds, DynamoDB TTL ignores anything else.
export const ttlAfterDays = (days, nowMs = Date.now()) => Math.floor(nowMs / 1000) + days * 86400;
