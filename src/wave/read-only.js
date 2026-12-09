import { WaveError } from './errors.js';

/** Reject write operations even when a document starts with a query. */
export function assertQueryOnly(query) {
  const stripped = query.replace(/"""[\s\S]*?"""/g, '""').replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/#[^\n]*/g, '');
  if (/(^|[\s}])(mutation|subscription)\b/.test(stripped)) {
    throw new WaveError('Read-only mode only runs queries; mutations and subscriptions are disabled.', { code: 'READ_ONLY' });
  }
}
