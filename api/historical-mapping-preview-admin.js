export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (req.method !== 'GET') return res.status(405).send('GET required');
  res.status(200).send(\`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Edge XI · Historical mapping preview</title><style>
:root{color-scheme:dark}body{font:14px/1.5 system-ui;background:#080e19;color:#edf3ff;max-width:1040px;margin:28px auto;padding:0 16px}.panel{background:#101a2b;border:1px solid #263650;border-radius:12px;padding:18px;margin:14px 0}h1{font-size:24px}p,.muted{color:#91a2bb}input,button{font:inherit;padding:12px;border-radius:8px}input{background:#080e19;border:1px solid #344965;color:white;width:min(100%,440px);box-sizing:border-box}button{background:#83aaff;color:#08101e;border:0;font-weight:700;cursor:pointer;margin-left:8px}button:disabled{opacity:.5}.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}.stat{background:#142139;padding:12px;border-radius:8px}.stat b{display:block;font-size:22px}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:520px;overflow:auto;background:#080e19;padding:12px;border-radius:8px;font-size:11px}@media(max-width:600px){.stats{grid-template-columns:repeat(2,1fr)}button{margin:10px 0 0;width:100%}}</style></head><body>
<h1>EDGE XI · Historical competition mapping</h1>
<p>This is a read-only preflight. It compares the existing API-Football competition catalogue with SportAPI.ai league IDs. Exact name and country matches only; known women, youth and friendly competitions are excluded.</p>
<div class="panel"><form id="form"><label for="token">Preview ingest token</label><br><input id="token" type="password" autocomplete="off" required placeholder="Enter token privately"><button id="run">Build mapping preview</button></form><p class="muted">The token is sent in the HTTPS request body, never in the URL. This action makes one SportAPI catalogue request and performs zero database writes.</p></div>
<div id="summary" class="panel" hidden><div class="stats" id="stats"></div><p id="note" class="muted"></p></div>
<div class="panel"><h2>Safe exact matches (first 250)</h2><pre id="matches">Not run yet.</pre></div>
<div class="panel"><h2>Excluded competitions (first 100)</h2><pre id="excluded">Not run yet.</pre></div>
<div class="panel"><h2>Ambiguous matches (first 100)</h2><pre id="ambiguous">Not run yet.</pre></div>
<div class="panel"><h2>Unmatched competitions (first 100)</h2><pre id="unmatched">Not run yet.</pre></div>
<div class="panel"><h2>SportAPI league catalogue</h2><p class="muted">Includes provider metadata fields for manual category and coverage review.</p><pre id="provider">Not run yet.</pre></div>
<script>
const form=document.querySelector('#form'),button=document.querySelector('#run');
form.addEventListener('submit',async e=>{e.preventDefault();button.disabled=true;button.textContent='Checking provider catalogue…';
try{const r=await fetch('/api/historical-mapping-preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:document.querySelector('#token').value})});const d=await r.json();if(!r.ok||!d.ok)throw new Error(d.error||'Request failed');
const labels=[['Catalogue',d.catalogue_competitions],['Provider leagues',d.provider_leagues],['Unique provider IDs',d.unique_provider_league_ids],['Safe exact matches',d.counts.exact_match||0],['Unique exact league IDs',d.exact_unique_provider_league_ids],['Unmatched',d.counts.unmatched||0],['Ambiguous',d.counts.ambiguous||0],['Excluded',d.excluded],['Provider requests',d.provider_requests],['Database writes',d.database_writes]];
document.querySelector('#stats').innerHTML=labels.map(([l,v])=>'<div class="stat"><span class="muted">'+l+'</span><b>'+Number(v).toLocaleString()+'</b></div>').join('');
document.querySelector('#summary').hidden=false;document.querySelector('#note').textContent=d.note;
for(const [id,rows] of [['matches',d.exact_matches],['excluded',d.excluded_examples],['ambiguous',d.ambiguous],['unmatched',d.unmatched],['provider',d.provider_league_catalogue]])document.querySelector('#'+id).textContent=JSON.stringify(rows,null,2);
}catch(err){document.querySelector('#note').textContent=err.message;document.querySelector('#summary').hidden=false}
finally{button.disabled=false;button.textContent='Build mapping preview'}});
</script></body></html>\`);
}
