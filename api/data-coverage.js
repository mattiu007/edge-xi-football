import { neon } from '@neondatabase/serverless';
import { fillResultsGap, LEAGUES, SEASONS } from '../lib/results-gap-import.js';

// Private page: /api/data-coverage?fill=1
const page = () => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Fill results gap</title><body style="font-family:sans-serif;padding:16px">
<h3>Fill results gap</h3><input id="t" type="password" placeholder="Your token" style="width:100%;padding:10px">
<p><button id="c">1. Check (no changes)</button> <button id="w">2. Import</button></p><pre id="o" style="white-space:pre-wrap"></pre>
<script>
const jobs=${JSON.stringify(Object.keys(SEASONS).flatMap(season => Object.keys(LEAGUES).map(code => ({ season, code }))))};
async function run(write){
  o.textContent='';c.disabled=w.disabled=true;
  for(const j of jobs){
    try{
      const r=await fetch('/api/data-coverage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...j,write,token:t.value})});
      const d=await r.json();
      if(!d.ok){o.textContent+=j.code+' '+j.season+': '+d.error+'\\n';if(r.status===401)break;continue;}
      o.textContent+=d.league+' '+d.season+': found '+d.in_source+', matched '+d.ready+', saved '+d.written+', latest '+d.last_date+(d.unmatched_teams.length?', UNMATCHED: '+d.unmatched_teams.join(', '):'')+'\\n';
    }catch(e){o.textContent+=j.code+' '+j.season+': '+e.message+'\\n';}
  }
  o.textContent+='Finished';c.disabled=w.disabled=false;
}
c.onclick=()=>run(false);w.onclick=()=>run(true);
</script>`;

async function fill(req, res) {
  const body = req.body || {};
  if (!process.env.EDGE_XI_INGEST_TOKEN || body.token !== process.env.EDGE_XI_INGEST_TOKEN)
    return res.status(401).json({ ok: false, error: 'Wrong or missing token' });
  const connection = process.env.POSTGRES_URL || process.env.DATABASE_URL;
  if (!connection) return res.status(503).json({ ok: false, error: 'Database connection is not configured' });
  try {
    const report = await fillResultsGap(neon(connection), { code: body.code, season: body.season, write: body.write === true });
    return res.status(200).json({ ok: true, ...report });
  } catch (error) {
    console.error('Results gap fill failed', error);
    return res.status(500).json({ ok: false, error: error.message });
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');
  if (req.method === 'POST') return fill(req, res);
  if (req.method === 'GET' && req.query?.fill === '1') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(page());
  }
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'GET required' });

  const connection = process.env.EDGE_XI_BASKETBALL_POSTGRES_URL || process.env.POSTGRES_URL || process.env.DATABASE_URL || process.env.NEON_DATABASE_URL;
  if (!connection) return res.status(503).json({ ok: false, error: 'Database connection is not configured' });

  try {
    const sql = neon(connection);
    const [coverage, statuses] = await Promise.all([
      sql`
        SELECT s.code AS sport, c.provider, c.season,
          count(DISTINCT c.id)::int AS competitions,
          count(DISTINCT c.id) FILTER (WHERE f.id IS NOT NULL)::int AS competitions_with_fixtures,
          count(f.id)::int AS fixtures,
          count(DISTINCT f.home_team_id)::int + count(DISTINCT f.away_team_id)::int AS team_appearances,
          min(f.scheduled_at) AS earliest_fixture,
          max(f.scheduled_at) AS latest_fixture
        FROM public.competitions c
        LEFT JOIN public.sports s ON s.id = c.sport_id
        LEFT JOIN public.fixtures f ON f.competition_id = c.id
        GROUP BY s.code, c.provider, c.season
        ORDER BY s.code, c.provider, c.season
      `,
      sql`
        SELECT s.code AS sport, f.provider, f.status, count(*)::int AS fixtures
        FROM public.fixtures f
        LEFT JOIN public.sports s ON s.id = f.sport_id
        GROUP BY s.code, f.provider, f.status
        ORDER BY s.code, f.provider, f.status
      `
    ]);

    const totals = coverage.reduce((a, r) => {
      a.competitions += Number(r.competitions || 0);
      a.competitions_with_fixtures += Number(r.competitions_with_fixtures || 0);
      a.fixtures += Number(r.fixtures || 0);
      return a;
    }, { competitions: 0, competitions_with_fixtures: 0, fixtures: 0 });

    return res.status(200).json({ ok: true, read_only: true, totals, coverage, statuses });
  } catch (error) {
    console.error('Edge XI data coverage query failed', error);
    return res.status(500).json({ ok: false, error: 'Could not load data coverage' });
  }
}
