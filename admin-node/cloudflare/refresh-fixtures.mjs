import { createHash } from 'node:crypto';
import { resolvePlayback } from './tvf90-playback.mjs';
import { refreshProvider } from './extra-sources.mjs';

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

export function game104Start(day, month, year, hour, minute, zone = game104TimeZone) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let utc = guess - timeZoneOffset(zone, new Date(guess));
  utc = guess - timeZoneOffset(zone, new Date(utc));
  const timestamp = new Date(utc);
  return Number.isFinite(timestamp.getTime()) ? timestamp.toISOString() : null;
}

function textareas(html) {
  if (typeof html !== 'string') throw new Error('Unexpected Server 1 feed format');
  return [...html.matchAll(/<textarea\b[^>]*>([\s\S]*?)<\/textarea>/giu)]
    .map(match => decodeEntities(match[1]));
}

export function parseGame104Fixture(html) {
  const [fixtureText, channelText = ''] = textareas(html);
  if (fixtureText === undefined) throw new Error('Unexpected Server 1 feed format');
  const labels = new Map();
  for (const line of channelText.split(/\r?\n/u)) {
    const match = /^\(CH(\d{1,3})\)\s*-\s*(.+)$/u.exec(line.trim());
    if (match) labels.set(Number(match[1]), clean(match[2]));
  }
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
      channels: uniqueChannels.map(channel => ({channel, label: labels.get(channel) || 'Channel ' + channel})),
    });
  }
  if (!rows.length && /\(CH\d+|\d{2}-\d{2}-\d{4}/u.test(fixtureText)) {
    throw new Error('Server 1 feed contains unrecognized event records');
  }
  return rows;
}
async function cartelfeed() {
  const response = await fetch(game104FixtureUrl, {signal: AbortSignal.timeout(15000)});
  if (!response.ok) throw new Error('Fixture page returned HTTP ' + response.status);
  const events = parseGame104Fixture(await response.text())
    .filter(row => Date.parse(row.ends_at) > Date.now());
  if (!events.length) {
    console.log('No current Cartelive fixtures. Existing matches will expire at their scheduled end.');
    return null;
  }
  const playback = await resolvePlayback(events);
  const playable = events.filter(event => event.channels.some(c => playback[c.channel])).length;
  console.log('Fixtures: ' + events.length + ', verified playback: ' + playable);
  return {events,playback};
}
async function publish(data) {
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
    body: JSON.stringify(data)
  });
  if (!result.ok) throw new Error('Catalog rejected import with HTTP ' + result.status);
  const imported = await result.json();
  console.log((data.provider||'Server 1') + ': ' + imported.total + ' fixtures, ' + imported.playable + ' playable.');
}

const provider=process.argv.find(arg=>['s2','s3','s4','s5'].includes(arg));
async function refreshWithRetry() {
  if (!provider) return cartelfeed();
  const started = Date.now();
  let lastFailure;
  const playable = (data) => data?.events?.filter((e) => e.routes?.length) ?? [];
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const data = await refreshProvider(provider, game104Start);
      if (!data?.error && (playable(data).length || provider !== 's4')) return data;
      if (!data.error) data.error = 'DaddyLive returned no playable streams.';
      lastFailure = data;
      // A partial import still refreshes what resolved; the Worker records the
      // feed error for the dashboard. Retry only a total outage, and only while
      // the job still has budget left for another full pass.
      if (playable(data).length || Date.now() - started > 360000) return data;
      console.warn(`Attempt ${attempt} for ${provider} resolved nothing: ${data.error}`);
    } catch (error) {
      console.warn(`Attempt ${attempt} for ${provider} threw: ${error.message}`);
      lastFailure = {provider, events: [], error: 'Provider refresh failed.'};
      if (Date.now() - started > 360000) return lastFailure;
    }
    if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 45000));
  }
  return lastFailure;
}
const data=await refreshWithRetry();
if(data?.error)console.warn(data.error);
if(data&&process.argv.includes('--preview')) {
  console.log(data.events.length+' current fixtures, '+data.events.filter(e=>e.routes?.length).length+' direct streams.');
} else if(data) {
  // Keep provider warnings visible, but surface an unsuccessful catalog write.
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await publish(data);
      break;
    } catch (error) {
      if (attempt === 3 || /HTTP 4(?!09|29)/.test(error.message)) throw error;
      await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
    }
  }
}
