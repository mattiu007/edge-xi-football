const DATES = ['2024-08-17', '2025-05-25', '2025-08-16', '2026-05-24'];
const LEAGUE_IDS = [24, 53, 88];
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST required' });
  let body = req.body || {};
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  const token = body.token || '';
  if (!process.env.EDGE_XI_INGEST_TOKEN || token !== process.env.EDGE_XI_INGEST_TOKEN) return res.status(401).json({ ok: false, error: 'Unauthorized. Check Preview token.' });
  const key = process.env.SPORTAPI_KEY;
  if (!key) return res.status(503).json({ ok: false, error: 'SportAPI key is not configured for Preview.' });
  const results = [];
  for (const date of DATES) {
    try {
      const response = await fetch(`https://sportapi.ai/api/fixtures/date/${date}`, { headers: { 'X-Api-Key': key, Accept: 'application/json' } });
      const raw = await response.text();
      let json;
      try { json = JSON.parse(raw); } catch { results.push({ date, http_status: response.status, success: false, error: 'Non-JSON response', preview: raw.slice(0, 160) }); continue; }
      const data = Array.isArray(json.data) ? json.data : Array.isArray(json.fixtures) ? json.fixtures : [];
      const counts = {};
      for (const fixture of data) {
        const leagueId = String(fixture.league_id ?? fixture.competition_id ?? fixture.league?.id ?? 'unknown');
        counts[leagueId] = (counts[leagueId] || 0) + 1;
      }
      results.push({ date, http_status: response.status, success: response.ok && json.success !== false, fixtures_returned: data.length, league_id_counts: counts, target_leagues: Object.fromEntries(LEAGUE_IDS.map(id => [id, counts[String(id)] || 0])), sample: data.slice(0, 3).map(f => ({ fixture_id: f.id ?? f.fixture_id, league_id: f.league_id ?? f.competition_id ?? f.league?.id, date: f.date ?? f.fixture_date, home: f.home_team?.name ?? f.home?.name, away: f.away_team?.name ?? f.away?.name })) });
    } catch (error) {
      results.push({ date, success: false, error: 'Provider request failed' });
    }
  }
  return res.status(200).json({ ok: true, read_only: true, provider: 'SportAPI.ai', requests_made: DATES.length, dates_tested: DATES, results });
}
