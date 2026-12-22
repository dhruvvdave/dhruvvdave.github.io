// Hearts and the punishment raffle.
export const HEARTS = 8;
const MIN = 60000; // waits under a minute don't count, so nobody can chip away with 1s, 2s, 3s...

export const POOL = [
  { id: 'openmic', name: 'Open mic night', how: 'Five minutes of stand-up at a real open mic. Everyone gets to come.' },
  { id: 'exam', name: 'Sit the SAT', how: 'A full practice SAT, timed, in a coffee shop. His score goes in the group chat.' },
  { id: 'lemonade', name: 'Lemonade stand', how: 'Two hours selling lemonade on his own driveway in a full suit.' },
  { id: 'calendar', name: 'Calendar shoot', how: 'Twelve themed photos, one per month, printed as a calendar for every driver.' },
  { id: 'tims', name: 'Tim Hortons shift', how: 'Six hours at one table in a Tim Hortons, with no phone.' },
  { id: 'sign', name: 'Sidewalk sign', how: 'One hour on a busy sidewalk holding a sign: "I take forever to leave my house."' },
  { id: 'chauffeur', name: 'Personal chauffeur', how: 'He does all the driving for two weeks, and waits in your driveway.' },
  { id: 'carwash', name: 'Hand car wash', how: "Washes and vacuums every driver's car by hand." },
  { id: 'jersey', name: "Rival's jersey", how: "A week in the jersey of the team he hates most. Drivers pick the player." },
  { id: 'karaoke', name: 'Karaoke solo', how: 'One full song in front of strangers. The drivers choose the song.' },
  { id: 'profile', name: 'Profile takeover', how: 'The drivers choose his profile picture and bio for a month.' },
  { id: 'costume', name: 'Costume 5K', how: 'Runs or walks 5 km in a costume the drivers pick out.' },
];

// Waits that overlap are one visit (two cars, one slow Aman), so a visit costs one heart at most.
export function health(rows, since) {
  const done = rows.filter(r => !r.deleted && r.end != null && r.end > since && r.end - r.start >= MIN).sort((a, b) => a.start - b.start);
  const visits = [];
  for (const r of done) {
    const v = visits.at(-1), ms = r.end - r.start;
    if (v && r.start < v.end) { v.end = Math.max(v.end, r.end); if (ms > v.ms) { v.ms = ms; v.by = r.name; } }
    else visits.push({ end: r.end, ms, by: r.name });
  }
  let hearts = HEARTS, record = 0, by = null;
  for (const v of visits) {
    if (v.ms <= record) continue;
    if (record) hearts--;
    record = v.ms; by = v.by;
    if (!hearts) break;
  }
  return { hearts, max: HEARTS, record, by };
}
