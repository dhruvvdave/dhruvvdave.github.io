// Shared store for https://dhruvdave.ca/waiting
// GET  -> { rev, now, rows }
// POST -> { op: 'start'|'stop'|'add'|'edit'|'delete'|'restore', ... } -> same shape
import { randomUUID } from 'node:crypto';
import { get, put } from '@vercel/blob';

const FILE = 'waits.json';
const ORIGINS = ['https://dhruvdave.ca', 'https://www.dhruvdave.ca'];
const DAY = 86400000;
const MAX = 5000;

class Bad extends Error {}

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

export function apply(rows, b, now) {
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
    default: throw new Bad('Unknown action.');
  }
}

const view = d => ({ rev: d.rev, now: Date.now(), rows: d.rows.filter(r => !r.deleted).map(({ id, name, start, end }) => ({ id, name, start, end })) });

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
    // Two phones can save at once: write only if the file is unchanged, otherwise re-read and redo.
    for (let i = 0; ; i++) {
      const { data, etag } = await load();
      apply(data.rows, body, Date.now());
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
