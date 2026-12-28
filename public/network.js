import { apiOrigin, websocketOrigin } from './deployment.js';

export function apiURL(path) {
  return apiOrigin ? new URL(path, apiOrigin).href : path;
}

export function apiFetch(path, options) {
  return fetch(apiURL(path), { ...options, credentials: 'include' });
}

export function eventFeed(path) {
  return new EventSource(apiURL(path), { withCredentials: true });
}

export const useWebsocket = Boolean(websocketOrigin || apiOrigin || location.protocol === 'https:');

export function websocketURL(path, origin = websocketOrigin || apiOrigin || location.origin) {
  const url = new URL(path, origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.href;
}
