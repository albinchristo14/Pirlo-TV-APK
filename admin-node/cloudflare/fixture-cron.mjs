const workflow = 'https://api.github.com/repos/albinchristo14/Pirlo-TV-APK/actions/workflows/refresh-fixtures.yml';

export async function dispatchRefresh(token, now = Date.now(), request = fetch) {
  if (!token) throw new Error('Missing GITHUB_ACTIONS_TOKEN');
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: 'Bearer ' + token,
    'User-Agent': 'pirlo-fixture-cron',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const options = { headers, redirect: 'manual', signal: AbortSignal.timeout(15000) };
  const response = await request(workflow + '/runs?branch=main&per_page=5', options);
  if (!response.ok) throw new Error('GitHub run lookup failed with HTTP ' + response.status);
  const { workflow_runs: runs } = await response.json();
  const recent = runs.some(run => now - Date.parse(run.created_at) < 4 * 60000
    && !['cancelled', 'failure', 'timed_out'].includes(run.conclusion));
  if (recent) return 'Recent refresh already requested';

  const result = await request(workflow + '/dispatches', {
    ...options,
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: 'main' }),
  });
  if (!result.ok) throw new Error('GitHub dispatch failed with HTTP ' + result.status);
  return 'Refresh requested';
}

export default {
  async scheduled(event, env) {
    console.log(await dispatchRefresh(env.GITHUB_ACTIONS_TOKEN));
  },
};
