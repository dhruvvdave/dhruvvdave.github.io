// Shared store for https://dhruvdave.ca/waiting
// GET  -> { rev, now, rows }
// POST -> { op: 'start'|'stop'|'add'|'edit'|'delete'|'restore', at: { lat, lng, acc }, ... } -> same shape
// 'draw' (raffle), 'pick' { punishment } and 'served' (new round) run the punishments.
// Every op except 'stop' and 'served' must come from within RADIUS of DRIVEWAY ("lat,lng", a secret env var).
// The caller's position is only compared, never stored or logged, and no distance is returned.
import { randomInt, randomUUID } from 'node:crypto';
import { get, put } from '@vercel/blob';
import { POOL, health } from '../game.js';

const FILE = 'waits.json';
const ORIGINS = ['https://dhruvdave.ca', 'https://www.dhruvdave.ca'];
const DAY = 86400000;
const MAX = 5000;
const RADIUS = 400; // metres
const SLACK = 75; // most GPS error we forgive

class Bad extends Error {}

export function checkNear(at, place = process.env.DRIVEWAY) {
  const [lat, lng] = (place || '').split(',').map(Number);
  if (!place || !Number.isFinite(lat) || !Number.isFinite(lng)) throw new Error('DRIVEWAY is not set');
  const ok = (v, m) => typeof v === 'number' && Math.abs(v) <= m;
  if (!at || !ok(at.lat, 90) || !ok(at.lng, 180) || !(at.acc >= 0)) throw new Bad('Turn on location to use the timer.');
  if (at.acc > RADIUS) throw new Bad('Your location is too rough. Turn on precise location and try again.');
  const rad = Math.PI / 180, a = Math.sin((at.lat - lat) * rad / 2) ** 2 +
    Math.cos(lat * rad) * Math.cos(at.lat * rad) * Math.sin((at.lng - lng) * rad / 2) ** 2;
  if (12742000 * Math.asin(Math.min(1, Math.sqrt(a))) > RADIUS + Math.min(at.acc, SLACK))
    throw new Bad("You're not close enough to his driveway.");
}

async function load() {
  const r = await get(FILE, { access: 'private', useCache: false });
  if (!r) return { data: { rev: 0, rows: [] }, etag: null };
  return { data: await new Response(r.stream).json(), etag: r.blob.etag };
}

const cleanName = v => {
  const n = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 30) : '';
  if (!n) throw new Bad('Add a name first.');
  return n;
};
const cleanMs = v => {
  if (typeof v !== 'number' || !(v > 0 && v <= DAY)) throw new Bad('Minutes must be between 0 and 1440.');
  return Math.round(v);
};

const round = d => (d.round ??= { since: 0, draw: null });

export function apply(d, b, now) {
  const { rows } = d;
  const settle = (id, how) => {
    const r = round(d), h = health(rows, r.since);
    if (r.draw) throw new Bad('His punishment is already decided.');
    if (h.hearts) throw new Bad('He still has hearts left.');
    r.draw = { id, how, by: h.by, at: now };
  };
  const find = (deleted = false) => {
    const r = rows.find(r => r.id === b.id && !!r.deleted === deleted);
    if (!r) throw new Bad('That wait is no longer there.');
    return r;
  };
  switch (b.op) {
    case 'start':
    case 'add': {
      if (rows.length >= MAX) throw new Bad('The log is full.');
      const name = cleanName(b.name);
      if (b.op === 'add') { rows.push({ id: randomUUID(), name, start: now - cleanMs(b.ms), end: now }); break; }
      if (rows.some(r => !r.deleted && r.end == null && r.name.toLowerCase() === name.toLowerCase()))
        throw new Bad(`${name} is already on the clock.`);
      rows.push({ id: randomUUID(), name, start: now, end: null });
      break;
    }
    case 'stop': { const r = find(); if (r.end == null) r.end = Math.max(r.start, now); break; }
    case 'edit': { const r = find(), name = cleanName(b.name), ms = cleanMs(b.ms); r.name = name; r.end = r.start + ms; break; }
    case 'delete': find().deleted = true; break; // kept in the file, so it can be recovered
    case 'restore': delete find(true).deleted; break;
    case 'draw': { // skip ones he has already done until he has done them all
      const past = (d.past ?? []).map(p => p.id), fresh = POOL.filter(p => !past.includes(p.id)), from = fresh.length ? fresh : POOL;
      settle(from[randomInt(from.length)].id, 'draw');
      break;
    }
    case 'pick':
      if (!POOL.some(p => p.id === b.punishment)) throw new Bad('Pick one from the list.');
      settle(b.punishment, 'pick');
      break;
    case 'served': {
      const r = round(d);
      if (!r.draw) throw new Bad('There is no punishment waiting.');
      (d.past ??= []).push({ ...r.draw, served: now });
      d.round = { since: now, draw: null };
      break;
    }
    default: throw new Bad('Unknown action.');
  }
}

const view = d => ({ rev: d.rev, now: Date.now(), pool: POOL, health: health(d.rows, round(d).since), draw: round(d).draw, past: d.past ?? [], rows: d.rows.filter(r => !r.deleted).map(({ id, name, start, end }) => ({ id, name, start, end })) });

export default async function handler(req, res) {
  const origin = req.headers.origin;
  res.setHeader('Vary', 'Origin');
  if (ORIGINS.includes(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.setHeader('Access-Control-Max-Age', '86400'); return res.status(204).end(); }
  try {
    if (req.method === 'GET') {
      const { data } = await load();
      res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=4');
      return res.status(200).json(view(data));
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Not allowed.' });
    if (origin && !ORIGINS.includes(origin)) return res.status(403).json({ error: 'Not allowed.' });
    const body = req.body;
    if (!body || typeof body !== 'object') throw new Bad('Nothing sent.');
    if (body.op !== 'stop' && body.op !== 'served') checkNear(body.at);
    // Two phones can save at once: write only if the file is unchanged, otherwise re-read and redo.
    for (let i = 0; ; i++) {
      const { data, etag } = await load();
      apply(data, body, Date.now());
      data.rev++;
      try {
        await put(FILE, JSON.stringify(data), {
          access: 'private', contentType: 'application/json', cacheControlMaxAge: 60,
          ...(etag ? { allowOverwrite: true, ifMatch: etag } : { allowOverwrite: false }),
        });
        return res.status(200).json(view(data));
      } catch (e) {
        if (i >= 5) throw e;
        await new Promise(r => setTimeout(r, 60 + Math.random() * 200 * (i + 1)));
      }
    }
  } catch (e) {
    if (e instanceof Bad) return res.status(400).json({ error: e.message });
    console.error(e);
    return res.status(500).json({ error: "That didn't save. Try again." });
  }
}
