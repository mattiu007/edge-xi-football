import { neon } from '@neondatabase/serverless';
import { pickHistory } from '../lib/settlement.js';
import { nbaPredictions } from '../lib/nba-daily.js';
import { euroPredictions } from '../lib/euro-daily.js';

// Private page: /api/data-coverage?nba=1
const nbaPage = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Edge XI NBA</title><body style="font-family:sans-serif;padding:16px">
<h3>Edge XI</h3><p style="display:flex;gap:20px"><a href="/api/data-coverage?today=1">Football</a><a href="/api/data-coverage?nba=1"><b>NBA</b></a><a href="/api/data-coverage?euro=1">Europe &amp; NBL</a></p><input id="t" type="password" placeholder="Your password" style="width:100%;padding:10px">
<p><button id="b" style="width:100%;padding:12px">Get NBA predictions</button></p><div id="o"></div>
<script>
try{t.value=localStorage.getItem('xi')||''}catch(e){}
const add=(text,bold)=>{const p=document.createElement('p');p.textContent=text;p.style.whiteSpace='pre-line';if(bold)p.style.fontWeight='bold';o.appendChild(p)};
b.onclick=async()=>{
  o.textContent='Working...';b.disabled=true;
  try{
    const r=await fetch('/api/data-coverage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'nba',token:t.value})});
    const d=await r.json();o.textContent='';
    if(!d.ok){add(d.error);}else{
      try{localStorage.setItem('xi',t.value)}catch(e){}
      const x=d.record;
      add('Record so far\\nAll winners: '+x.won+' won, '+x.lost+' lost\\nPicks rated 70%+: '+x.strong_won+' won, '+x.strong_lost+' lost',true);
      if(!d.picks.length)add('No NBA games in the next 36 hours.');
      for(const m of d.picks)add(m.away+' at '+m.home+'\\n'+m.time+' (Nigeria)\\nWinner: '+m.pick+' '+m.chance+'%'+'\\n'+m.pick+' to win by about '+m.margin+' points'+'\\nExpected total: '+m.total+'\\nTeam totals: '+m.home+' '+m.homePoints+', '+m.away+' '+m.awayPoints+(m.tired.length?'\\nPlayed yesterday: '+m.tired.join(', '):''));
      add('Research only: not a recommendation. Injuries and rested players are not counted.');
    }
  }catch(e){o.textContent=e.message;}
  b.disabled=false;
};
</script>`;
import { dailyPredictions } from '../lib/daily-predictions.js';

// Private page: /api/data-coverage?today=1
const todayPage = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Edge XI picks</title><body style="font-family:sans-serif;padding:16px">
<h3>Edge XI</h3><p style="display:flex;gap:20px"><a href="/api/data-coverage?today=1"><b>Football</b></a><a href="/api/data-coverage?nba=1">NBA</a><a href="/api/data-coverage?euro=1">Europe &amp; NBL</a></p><input id="t" type="password" placeholder="Your password" style="width:100%;padding:10px">
<p><button id="b" style="width:100%;padding:12px">Get today's predictions</button></p><div id="o"></div>
<script>
try{t.value=localStorage.getItem('xi')||''}catch(e){}
const add=(text,bold)=>{const p=document.createElement('p');p.textContent=text;p.style.whiteSpace='pre-line';if(bold)p.style.fontWeight='bold';o.appendChild(p)};
b.onclick=async()=>{
  o.textContent='Working...';b.disabled=true;
  try{
    const r=await fetch('/api/data-coverage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'predict',token:t.value})});
    const d=await r.json();o.textContent='';
    if(!d.ok){add(d.error);}else{
      try{localStorage.setItem('xi',t.value)}catch(e){}
      if(!d.picks.length)add('No listed matches from '+d.dates[0]+' to '+d.dates.at(-1)+'.');
      const r_=d.record;
      add('Record so far\\nResult picks: '+r_.result_won+' won, '+r_.result_lost+' lost',true);
      let day='';
      for(const m of d.picks){
        if(m.date!==day){day=m.date;add(day,true);}
        add(m.home+' v '+m.away+'\\n'+m.country+' '+m.league+' '+m.time+' UK\\n'+m.pick+' '+m.confidence+'%\\nOver 1.5: '+m.over15+'% | Over 2.5: '+m.over25+'% | Both score: '+m.btts+'%');
      }
      if(d.skipped.length)add('Not enough data: '+d.skipped.join(', '));
      if(d.problems.length)add('Problem: '+d.problems.join(', '));
      add('Research only: not a recommendation.');
    }
  }catch(e){o.textContent=e.message;}
  b.disabled=false;
};
</script>`;
import { fillResultsGap, JOBS } from '../lib/results-gap-import.js';

// Private page: /api/data-coverage?fill=1
const page = () => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Fill results gap</title><body style="font-family:sans-serif;padding:16px">
<h3>Fill results gap</h3><input id="t" type="password" placeholder="Your token" style="width:100%;padding:10px">
<p><button id="c">1. Check (no changes)</button> <button id="w">2. Import</button></p><pre id="o" style="white-space:pre-wrap"></pre>
<script>
const jobs=${JSON.stringify(JOBS)};
async function run(write){
  o.textContent='Keep this page open. '+jobs.length+' files to go.\\n';c.disabled=w.disabled=true;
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

const euroPage = nbaPage
  .replace('Edge XI NBA', 'Edge XI Europe')
  .replace('<b>NBA</b></a>', 'NBA</a>').replace('>Europe &amp; NBL</a></p>', '><b>Europe &amp; NBL</b></a></p>')
  .replace('Get NBA predictions', 'Get EuroLeague and EuroCup predictions')
  .replace("action:'nba'", "action:'euro'")
  .replace('No NBA games in the next 36 hours.', 'No EuroLeague or EuroCup games in the next 4 days.')
  .replace("add(m.away+' at '", "add(m.league+'\\n'+m.away+' at '")
  .replace("add('Estimates only.", "for(const q of d.tests)add(q.league+' past test: '+q.accuracy+'% of '+q.games+' winners correct (home team always: '+q.home+'%). Rated 70%+: '+q.strongAccuracy+'% of '+q.strong);\n      if(d.problems.length)add('Problem: '+d.problems.join(', '));\n      add('Estimates only.");

// Daily run by Vercel's scheduler, so picks and results do not depend on anyone pressing a button
async function scheduled(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers?.authorization !== `Bearer ${secret}`)
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  const connection = process.env.POSTGRES_URL || process.env.DATABASE_URL;
  if (!connection) return res.status(503).json({ ok: false, error: 'Database connection is not configured' });
  const sql = neon(connection), report = {};
  for (const [name, run] of [['football', dailyPredictions], ['nba', nbaPredictions], ['europe', euroPredictions]]) {
    try { const d = await run(sql); report[name] = { ok: true, picks: d.picks.length, problems: d.problems || [] }; }
    catch (error) { console.error(`Scheduled ${name} run failed`, error); report[name] = { ok: false, error: error.message }; }
  }
  return res.status(Object.values(report).every(r => r.ok) ? 200 : 500).json({ ok: true, report });
}

async function fill(req, res) {
  const body = req.body || {};
  if (!process.env.EDGE_XI_INGEST_TOKEN || body.token !== process.env.EDGE_XI_INGEST_TOKEN)
    return res.status(401).json({ ok: false, error: 'Wrong or missing token' });
  const connection = process.env.POSTGRES_URL || process.env.DATABASE_URL;
  if (!connection) return res.status(503).json({ ok: false, error: 'Database connection is not configured' });
  try {
    if (body.action === 'history') return res.status(200).json({ ok: true, history: await pickHistory(neon(connection)) });
    if (body.action === 'euro') return res.status(200).json({ ok: true, ...await euroPredictions(neon(connection)) });
    if (body.action === 'nba') return res.status(200).json({ ok: true, ...await nbaPredictions(neon(connection)) });
    if (body.action === 'predict') return res.status(200).json({ ok: true, ...await dailyPredictions(neon(connection)) });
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
  if (req.method === 'GET' && req.query?.cron === '1') return scheduled(req, res);
  if (req.method === 'POST') return fill(req, res);
  if (req.method === 'GET' && req.query?.euro === '1') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(euroPage);
  }
  if (req.method === 'GET' && req.query?.nba === '1') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(nbaPage);
  }
  if (req.method === 'GET' && req.query?.today === '1') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(todayPage);
  }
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
