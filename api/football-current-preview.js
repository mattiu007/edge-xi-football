const dateOnly = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

function normalizeFixture(fixture) {
  const league = fixture?.league || {};
  const home = fixture?.home_team || fixture?.home || {};
  const away = fixture?.away_team || fixture?.away || {};
  return {
    fixture_id: fixture?.id ?? fixture?.fixture_id ?? fixture?.event_id ?? null,
    league_id: fixture?.league_id ?? league.id ?? null,
    league: league.name ?? fixture?.league_name ?? fixture?.competition_name ?? null,
    country: league.country ?? fixture?.country ?? null,
    season: fixture?.season ?? fixture?.league_season ?? league.season ?? null,
    kickoff: fixture?.kickoff_utc ?? fixture?.datetime ?? fixture?.date ?? null,
    status: fixture?.status ?? fixture?.fixture_status ?? null,
    home_team_id: fixture?.home_id ?? home.id ?? null,
    home_team: home.name ?? fixture?.home_name ?? null,
    away_team_id: fixture?.away_id ?? away.id ?? null,
    away_team: away.name ?? fixture?.away_name ?? null,
    home_score: fixture?.home_score ?? fixture?.scores?.home ?? null,
    away_score: fixture?.away_score ?? fixture?.scores?.away ?? null
  };
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Vary', 'Accept-Encoding');
  if (req.method !== 'GET') {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(405).json({ ok: false, error: 'GET required' });
  }
  if (process.env.VERCEL_ENV !== 'preview') {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(403).json({ ok: false, error: 'Preview environment only' });
  }

  const today = new Date().toISOString().slice(0, 10);
  const date = req.query?.date || today;
  const maxDate = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  if (!dateOnly(date) || date < today || date > maxDate) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(400).json({ ok: false, error: 'Date must be today or within the next seven UTC days.' });
  }
  const key = process.env.SPORTAPI_KEY;
  if (!key) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(503).json({ ok: false, error: 'SportAPI key is not configured.' });
  }

  try {
    const response = await fetch('https://sportapi.ai/api/fixtures/date/' + date, {
      headers: { 'X-Api-Key': key, Accept: 'application/json' },
      signal: AbortSignal.timeout(12000)
    });
    const dailyRemaining = response.headers.get('x-ratelimit-remaining');
    const monthlyRemaining = response.headers.get('x-ratelimit-month-remaining');
    if (!response.ok) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(502).json({
        ok: false, read_only: true, provider_requests: 1, database_writes: 0,
        date, provider_http_status: response.status,
        daily_remaining: dailyRemaining, monthly_remaining: monthlyRemaining
      });
    }
    const payload = await response.json();
    const fixtures = Array.isArray(payload?.data) ? payload.data
      : Array.isArray(payload?.data?.fixtures) ? payload.data.fixtures
      : Array.isArray(payload?.fixtures) ? payload.fixtures : null;
    if (payload?.success === false || !fixtures) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(502).json({
        ok: false, read_only: true, provider_requests: 1, database_writes: 0,
        date, error: 'SportAPI returned an unexpected fixtures payload.',
        payload_keys: payload && typeof payload === 'object' ? Object.keys(payload) : []
      });
    }
    const normalized = fixtures.map(normalizeFixture);
    const leagues = [...new Set(normalized.map(f => f.league_id).filter(Boolean).map(String))];
    const statuses = normalized.reduce((out, fixture) => {
      const status = String(fixture.status || 'unknown');
      out[status] = (out[status] || 0) + 1;
      return out;
    }, {});
    res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=600');
    return res.status(200).json({
      ok: true, read_only: true, provider: 'sportapi',
      provider_requests: 1, database_writes: 0, date,
      summary: { fixtures: normalized.length, leagues: leagues.length, statuses },
      rate_limit: { daily_remaining: dailyRemaining, monthly_remaining: monthlyRemaining },
      sample: normalized.slice(0, 12)
    });
  } catch (error) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(502).json({
      ok: false, read_only: true, provider_requests: 1, database_writes: 0,
      date, error: String(error?.message || 'SportAPI request failed').slice(0, 300)
    });
  }
}
