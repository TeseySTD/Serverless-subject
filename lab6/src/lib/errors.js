// HTTP errors that withErrors turns into responses.
const httpError = (statusCode, message, extra = {}) =>
  Object.assign(new Error(message), { statusCode, ...extra });

export const badRequest = (message) => httpError(400, message);
export const notFound = (message) => httpError(404, message);
export const conflict = (message) => httpError(409, message);
export const unprocessable = (errors) => httpError(422, 'validation failed', { errors });
