import { randomUUID } from 'node:crypto';

export const protocolUuid = () => randomUUID();
export function commandMeta(issuedAt = Date.now()) {
  return { commandId: `${issuedAt}:${randomUUID()}`, issuedAt };
}
export async function sessionHeaders(page) {
  const response = await page.request.get('/api/auth/me');
  const auth = await response.json();
  return {
    Origin: new URL(response.url()).origin,
    ...(auth.sessionId ? { 'X-Session-Id': auth.sessionId } : {}),
  };
}
export async function guestLoginRequest(page, username) {
  const response = await page.request.get('/api/ui');
  return page.request.post('/api/auth/guest', {
    headers: { Origin: new URL(response.url()).origin },
    data: { username },
  });
}
// Metadata only: domain payloads/assertions and real server authorization remain intact.
export const boardPost = async (page, path, options = {}) =>
  page.request.post(path, {
    ...options,
    headers: { ...(await sessionHeaders(page)), ...options.headers },
    data: { ...commandMeta(), ...options.data },
  });
export const boardDelete = async (page, path, options = {}) =>
  page.request.delete(path, {
    ...options,
    headers: { ...(await sessionHeaders(page)), ...options.headers },
    data: { ...commandMeta(), ...options.data },
  });
