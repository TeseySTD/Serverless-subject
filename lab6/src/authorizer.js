// HTTP API request authorizer, simple response.
export const handler = async (event) => {
  const header = event.headers?.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  return { isAuthorized: token.length > 0 && token === process.env.API_TOKEN };
};
