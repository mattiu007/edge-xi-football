import { neon } from '@neondatabase/serverless';

const EXCLUDED_NAME = /\b(women|woman|female|girls?|u\s*\d{1,2}|under\s*\d{1,2}|youth|reserve|reserves|development|friendly|amateur)\b/i;
const SPECIAL_EXCLUSIONS = [
  { pattern: /shebelieves/i, reason: 'women_competition' },
  { pattern: /maurice\s+revello/i, reason: 'youth_competition' },
  { pattern: /emirates\s+cup/i, reason: 'friendly_competition' }
];
const norm = (value) => String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();

function exclusionReason(name) {
  const value = String(name || '');
  if (EXCLUDED_NAME.test(value)) return 'excluded_by_name';
  const special = SPECIAL_EXCLUSIONS.find(rule => rule.pattern.test(value));
  return special ? special.reason : null;
}

function selectedMetadata(league) {
  const fields = ['type','category','gender','sex','age','age_group','level','competition_type','is_women','is_youth','is_friendly'];
  const metadata = {};
  for (const field of fields) {
    if (league[field] !== undefined && league[field] !== null) metadata[field] = league[field];
  }
  return metadata;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST required' });
  let body = req.body || {};
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  if (!process.env.EDGE_XI_INGEST_TOKEN || body.token !== process.env.EDGE_XI_INGEST_TOKEN) {
    return res.status(401).json({ ok: false, error: 'Unauthorized. Check the Preview ingest token.' });
  }
  const connection = process.env.EDGE_XI_BASKETBALL_POSTGRES_URL || process.env.POSTGRES_URL || process.env.DATABASE_URL || process.env.NEON_DATABASE_URL;
  const key = process.env.SPORTAPI_KEY;
  if (!connection) return res.status(503).json({ ok: false, error: 'Database connection is not configured.' });
  if (!key) return res.status(503).json({ ok: false, error: 'SportAPI key is not configured.' });

  try {
    const [catalogue, providerResponse] = await Promise.all([
      neon(connection)`
        SELECT c.id, c.name, c.country, c.season, c.provider, s.code AS sport
        FROM public.competitions c
        LEFT JOIN public.sports s ON s.id = c.sport_id
        WHERE c.provider = 'api-football'
          AND c.season IN ('2022', '2023', '2024')
          AND s.code = 'football'
        ORDER BY c.country, c.name, c.season
      `,
      fetch('https://sportapi.ai/api/leagues', {
        headers: { 'X-Api-Key': key, Accept: 'application/json' },
        signal: AbortSignal.timeout(20000)
      })
    ]);

    const raw = await providerResponse.text();
    let payload;
    try { payload = JSON.parse(raw); } catch { return res.status(502).json({ ok: false, error: 'SportAPI returned a non-JSON response.', http_status: providerResponse.status }); }
    if (!providerResponse.ok || payload.success === false || !Array.isArray(payload.data)) {
      return res.status(502).json({ ok: false, error: 'SportAPI league catalogue request failed.', http_status: providerResponse.status, provider_error: payload.error || null });
    }

    const providerLeagues = payload.data.flatMap(countryBlock =>
      (Array.isArray(countryBlock.leagues) ? countryBlock.leagues : []).map(league => ({
        id: String(league.id),
        name: league.name || '',
        country: league.country || countryBlock.country || league.zone || '',
        fixtures_count: Number(league.fixtures_count || 0),
        teams_count: Number(league.teams_count || 0),
        has_fixtures: Boolean(league.has_fixtures),
        metadata: selectedMetadata(league),
        metadata_keys: Object.keys(league).sort()
      }))
    );

    const byKey = new Map();
    for (const league of providerLeagues) {
      const key = norm(league.name) + '|' + norm(league.country);
      const group = byKey.get(key) || [];
      group.push(league);
      byKey.set(key, group);
    }

    const rows = catalogue.map(c => {
      const catalogueExclusion = exclusionReason(c.name);
      const key = norm(c.name) + '|' + norm(c.country);
      const matches = catalogueExclusion ? [] : (byKey.get(key) || []);
      const providerExclusion = matches.length === 1 ? exclusionReason(matches[0].name) : null;
      const state = catalogueExclusion ? 'excluded_by_name'
        : providerExclusion ? providerExclusion
        : matches.length === 1 ? 'exact_match'
        : matches.length > 1 ? 'ambiguous' : 'unmatched';
      return {
        competition_id: c.id, competition: c.name, country: c.country, season: c.season,
        state, provider_league_id: state === 'exact_match' ? matches[0].id : null,
        provider_league_name: state === 'exact_match' ? matches[0].name : null,
        provider_fixture_count: state === 'exact_match' ? matches[0].fixtures_count : null,
        exclusion_reason: state.startsWith('excluded') || state.endsWith('_competition') ? state : null,
        provider_matches: matches.length > 1 ? matches.map(x => ({ id: x.id, name: x.name, country: x.country })) : undefined
      };
    });

    const counts = rows.reduce((a, r) => { a[r.state] = (a[r.state] || 0) + 1; return a; }, {});
    const exactLeagueIds = [...new Set(rows.filter(r => r.state === 'exact_match').map(r => r.provider_league_id))];
    const providerLeaguePreview = providerLeagues.map(({ id, name, country, fixtures_count, teams_count, has_fixtures, metadata, metadata_keys }) => ({
      id, name, country, fixtures_count, teams_count, has_fixtures,
      exclusion_reason: exclusionReason(name), metadata, metadata_keys
    }));

    return res.status(200).json({
      ok: true, read_only: true, database_writes: 0, provider: 'SportAPI.ai',
      provider_requests: 1, provider_leagues: providerLeagues.length,
      unique_provider_league_ids: new Set(providerLeagues.map(x => x.id)).size,
      catalogue_competitions: rows.length, counts,
      exact_unique_provider_league_ids: exactLeagueIds.length,
      exact_matches: rows.filter(r => r.state === 'exact_match').slice(0, 250),
      ambiguous: rows.filter(r => r.state === 'ambiguous').slice(0, 100),
      unmatched: rows.filter(r => r.state === 'unmatched').slice(0, 100),
      excluded: rows.filter(r => r.state !== 'exact_match' && r.state !== 'unmatched' && r.state !== 'ambiguous').length,
      excluded_examples: rows.filter(r => r.state !== 'exact_match' && r.state !== 'unmatched' && r.state !== 'ambiguous').slice(0, 100),
      provider_league_catalogue: providerLeaguePreview,
      note: 'Read-only mapping preflight. Exact name and country matches only. Known women, youth and friendly competitions are excluded. Review all mappings before import. No database writes were performed.'
    });
  } catch (error) {
    console.error('Edge XI historical mapping preview failed', error);
    return res.status(500).json({ ok: false, error: 'Could not build the historical mapping preview.' });
  }
}
