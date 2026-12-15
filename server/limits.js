// Simple per-visitor rate limits, so one person can't flood the server with rooms or games.

const windows = new Map(); // key -> { count, resetAt }

/** True if `key` may do another action: at most `limit` per `windowMs`. */
export function allow(key, limit, windowMs) {
  const now = Date.now();
  let w = windows.get(key);
  if (!w || w.resetAt <= now) {
    w = { count: 0, resetAt: now + windowMs };
    windows.set(key, w);
  }
  if (w.count >= limit) return false;
  w.count++;
  return true;
}

setInterval(() => {
  const now = Date.now();
  for (const [k, w] of windows) if (w.resetAt <= now) windows.delete(k);
}, 60_000).unref();

/** The visitor's IP. Railway's proxy puts the real one first in X-Forwarded-For. */
export function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd) return fwd.split(',')[0].trim();
  return req.socket.remoteAddress ?? 'unknown';
}

export const LIMITS = {
  soloStarts: { limit: 60, windowMs: 10 * 60_000 }, // solo games started per IP
  roomCreates: { limit: 20, windowMs: 10 * 60_000 }, // rooms created per IP
  puzzleCreates: { limit: 10, windowMs: 10 * 60_000 }, // player-set puzzles per IP
  wsMessages: { limit: 120, windowMs: 60_000 }, // WebSocket messages per connection
  maxSoloSessions: 20_000, // across the whole server
  maxRooms: 2_000,
  maxCustomPuzzles: 50_000,
};
