// The daily puzzle: one 9-box puzzle per UTC day, the same for everyone.
//
// The order is shuffled with DAILY_SECRET, so reading data/daily.json in the repo
// doesn't tell you which equation is coming up on which day. Set it on Railway.
import { createHmac } from 'node:crypto';
import { readRepoJson } from './store.js';

const { slots: DAILY_SLOTS, equations } = readRepoJson('daily.json');
export { DAILY_SLOTS };

// Daily #1. Change this to your launch date if you want numbering to start at 1 on launch day.
const FIRST_DAY = Date.UTC(2026, 11, 15);
const DAY = 24 * 60 * 60 * 1000;

if (!process.env.DAILY_SECRET && process.env.RAILWAY_ENVIRONMENT) {
  console.warn('DAILY_SECRET is not set: the daily puzzle order can be worked out from the repo.');
}
const secret = process.env.DAILY_SECRET || 'equative-dev';
const order = equations
  .map((eq) => ({ eq, key: createHmac('sha256', secret).update(eq).digest('hex') }))
  .sort((a, b) => a.key.localeCompare(b.key))
  .map((x) => x.eq);

/** "YYYY-MM-DD" for the UTC day containing `time`. */
export const dateKey = (time = Date.now()) => new Date(time).toISOString().slice(0, 10);

/** Daily puzzle number for a "YYYY-MM-DD" date. */
export const dayNumber = (date) => Math.max(1, Math.floor((Date.parse(date + 'T00:00:00Z') - FIRST_DAY) / DAY) + 1);

export const isDailyId = (id) => /^daily-\d{4}-\d{2}-\d{2}$/.test(id);

/** The puzzle for a given date (default today). Only today or earlier: no peeking ahead. */
export function dailyPuzzle(date = dateKey()) {
  if (date > dateKey()) return null;
  const number = dayNumber(date);
  return {
    id: `daily-${date}`,
    kind: 'daily',
    date,
    number,
    slots: DAILY_SLOTS,
    equation: order[(number - 1) % order.length],
  };
}

export function dailyInfo() {
  const p = dailyPuzzle();
  const nextAt = Date.parse(p.date + 'T00:00:00Z') + DAY;
  return { id: p.id, date: p.date, number: p.number, slots: p.slots, nextInMs: nextAt - Date.now() };
}
