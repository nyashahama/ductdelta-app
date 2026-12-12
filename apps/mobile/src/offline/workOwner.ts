import { apiBaseUrl } from '@/config';

/** Read caches are cleared on expiry. Pending work survives, so an identical
 * user UUID issued by another server must have a separate SQLite namespace.
 * The web database already belongs to one origin. Keep GLOB metacharacters
 * and the draft separator out of the namespace, including IPv6 brackets. */
export function workOwner(userId: string, origin = apiBaseUrl): string {
  if (!origin) return userId;
  return `#${encodeURIComponent(origin).replaceAll('*', '%2A')}#${userId}`;
}

export const draftPrefix = (userId: string, origin = apiBaseUrl) => `draft:${workOwner(userId, origin)}:`;
