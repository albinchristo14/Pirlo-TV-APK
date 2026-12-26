import { createHash } from 'node:crypto';


const game104Origin = 'https://cartelive.club';
export const game104FixtureUrl = process.env.GAME104_FIXTURE_URL || `${game104Origin}/vip3.php`;
const game104TimeZone = process.env.GAME104_TIME_ZONE || 'Europe/Paris';
function clean(value) {
  return typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
}

function decodeEntities(value) {
  return value.replace(/&amp;/gu, '&').replace(/&lt;/gu, '<').replace(/&gt;/gu, '>')
    .replace(/&quot;/gu, '"').replace(/&#0?39;|&apos;/gu, "'");
}

function stableId(values) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 16);
}

function timeZoneOffset(timeZone, date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const asUtc = Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day),
    Number(values.hour), Number(values.minute), Number(values.second));
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

export function game104Start(day, month, year, hour, minute) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let utc = guess - timeZoneOffset(game104TimeZone, new Date(guess));
  utc = guess - timeZoneOffset(game104TimeZone, new Date(utc));
  const timestamp = new Date(utc);
  return Number.isFinite(timestamp.getTime()) ? timestamp.toISOString() : null;
}

function textareas(html) {
  if (typeof html !== 'string') throw new Error('Unexpected Server 1 feed format');
  return [...html.matchAll(/<textarea\b[^>]*>([\s\S]*?)<\/textarea>/giu)]
    .map(match => decodeEntities(match[1]));
}

export function parseGame104Fixture(html) {
  const [fixtureText] = textareas(html);
  if (fixtureText === undefined) throw new Error('Unexpected Server 1 feed format');
  const rows = [];
  for (const rawLine of fixtureText.split(/\r?\n/u)) {
    const line = clean(rawLine);
    const match = /^(\d{2})-(\d{2})-(\d{4}) \((\d{2}):(\d{2})\)\s+(.+?)\s*((?:\(CH\d{1,3}[a-z]{2}\)\s*)+)$/u.exec(line);
    if (!match) continue;
    const [, day, month, year, hour, minute, fixture, references] = match;
    const split = fixture.indexOf(' : ');
    const league = split > 0 ? clean(fixture.slice(0, split)) : '';
    const contest = split > 0 ? clean(fixture.slice(split + 3)) : clean(fixture);
    if (!contest) continue;
    const title = league ? `${league}: ${contest}` : contest;
    const channels = [...references.matchAll(/\(CH(\d{1,3})[a-z]{2}\)/gu)]
      .map(reference => Number(reference[1]));
    const uniqueChannels = [...new Set(channels)];
    if (!uniqueChannels.length) continue;
    const startsAt = game104Start(Number(day), Number(month), Number(year), Number(hour), Number(minute));
    const endsAt = new Date(Date.parse(startsAt) + 4 * 60 * 60_000).toISOString();
    rows.push({
      id: `s1-${stableId([title, day, month, year, hour, minute, uniqueChannels])}`,
      title,
      category: league,
      starts_at: startsAt,
      ends_at: endsAt,
    });
  }
  if (!rows.length) throw new Error('Server 1 feed contains no recognizable event records');
  return rows;
}
async function run() {
  const response = await fetch(game104FixtureUrl, {signal: AbortSignal.timeout(15000)});
  if (!response.ok) throw new Error('Fixture page returned HTTP ' + response.status);
  const events = parseGame104Fixture(await response.text())
    .filter(row => Date.parse(row.ends_at) > Date.now());
  if (!events.length) throw new Error('No current fixtures. Keeping the last successful import.');
  if (process.argv.includes('--preview')) {
    console.log(JSON.stringify(events));
    return;
  }
  const endpoint = 'https://admin.pirlotvapp.live/automation/fixtures';
  const issuer = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
  issuer.searchParams.set('audience', endpoint);
  const credentials = await fetch(issuer, {
    headers: {Authorization: 'Bearer ' + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN},
    signal: AbortSignal.timeout(10000)
  });
  if (!credentials.ok) throw new Error('GitHub identity unavailable.');
  const {value} = await credentials.json();
  const result = await fetch(endpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: {Authorization: 'Bearer ' + value, 'Content-Type': 'application/json'},
    body: JSON.stringify({events})
  });
  if (!result.ok) throw new Error('Catalog rejected import with HTTP ' + result.status);
  const {total, playable} = await result.json();
  console.log('Imported ' + total + ' fixtures. ' + playable + ' have playback sources.');
}

await run();
