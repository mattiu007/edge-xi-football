export default function handler(req,res){
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Type','text/html; charset=utf-8');
  if(req.method!=='GET') return res.status(405).send('GET required');
  res.status(200).send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Edge XI · Import design audit</title><style>
:root{color-scheme:dark}body{font:14px/1.5 system-ui;background:#080e19;color:#edf3ff;max-width:1050px;margin:28px auto;padding:0 16px}.panel{background:#101a2b;border:1px solid #263650;border-radius:12px;padding:18px;margin:14px 0}h1{font-size:24px}p,.muted{color:#91a2bb}input,button{font:inherit;padding:12px;border-radius:8px}input{background:#080e19;border:1px solid #344965;color:white;width:min(100%,440px);box-sizing:border-box}button{background:#83aaff;color:#08101e;border:0;font-weight:700;cursor:pointer;margin-left:8px}button:disabled{opacity:.5}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:600px;overflow:auto;background:#080e19;padding:12px;border-radius:8px;font-size:11px}.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}.stat{background:#142139;padding:12px;border-radius:8px}.stat b{display:block;font-size:22px}@media(max-width:600px){.stats{grid-template-columns:repeat(2,1fr)}button{margin:10px 0 0;width:100%}}</style></head><body>
<h1>EDGE XI · Historical import design audit</h1><p>Read-only review of the existing Neon schema, provider relationships, sync state and the 16 proposed SportAPI league IDs. This does not import or modify data.</p>
<div class="panel"><form id="form"><label for="token">Preview ingest token</label><br><input id="token" type="password" autocomplete="off" required placeholder="Enter token privately"><button id="run">Run read-only audit</button><button id="unique" type="button">Check unique indexes only</button><button id="mapping" type="button">Check import mapping</button></form><p class="muted">The token is sent in the HTTPS request body. The full audit makes one SportAPI request. The unique-index and import-mapping checks make zero provider requests and zero database writes.</p></div>
<div id="summary" class="panel" hidden><div class="stats" id="stats"></div><p id="note" class="muted"></p></div>
<div class="panel"><h2>Approved league metadata</h2><pre id="leagues">Not run yet.</pre></div>
<div class="panel"><h2>Database schema: columns</h2><pre id="columns">Not run yet.</pre></div>
<div class="panel"><h2>Constraints and indexes</h2><pre id="constraints">Not run yet.</pre></div>
<div class="panel"><h2>Existing provider records</h2><pre id="providers">Not run yet.</pre></div>
<div class="panel"><h2>Provider sync state</h2><pre id="sync">Not run yet.</pre></div>
<div class="panel"><h2>Focused uniqueness check</h2><p id="uniqueStatus" class="muted">Not run yet.</p><pre id="uniqueResults">Not run yet.</pre></div>\n<div class="panel"><h2>Import mapping preflight</h2><pre id="mappingResults">Not run yet.</pre></div>
<script>
const form=document.querySelector('#form'),button=document.querySelector('#run'),uniqueButton=document.querySelector('#unique'),mappingButton=document.querySelector('#mapping');
uniqueButton.addEventListener('click',async()=>{uniqueButton.disabled=true;uniqueButton.textContent='Checking…';
try{const r=await fetch('/api/historical-import-design-audit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:document.querySelector('#token').value,mode:'unique'})});const d=await r.json();if(!r.ok||!d.ok)throw new Error(d.error||'Unique-index check failed');
document.querySelector('#uniqueStatus').textContent=d.fixture_provider_event_unique?'FOUND: fixtures has a sport-scoped unique provider + provider_event_id key.':'NOT FOUND: no matching fixture uniqueness key is present.';
document.querySelector('#uniqueResults').textContent=JSON.stringify({unique_constraints:d.unique_constraints,unique_indexes:d.unique_indexes,primary_keys:d.primary_keys},null,2);
}catch(err){document.querySelector('#uniqueStatus').textContent=err.message}
finally{uniqueButton.disabled=false;uniqueButton.textContent='Check unique indexes only'}});
mappingButton.addEventListener('click',async()=>{mappingButton.disabled=true;mappingButton.textContent='Checking…';try{const r=await fetch('/api/historical-import-design-audit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:document.querySelector('#token').value,mode:'mapping'})});const d=await r.json();if(!r.ok||!d.ok)throw new Error(d.error||'Mapping preflight failed');document.querySelector('#mappingResults').textContent=JSON.stringify(d,null,2)}catch(err){document.querySelector('#mappingResults').textContent=err.message}finally{mappingButton.disabled=false;mappingButton.textContent='Check import mapping'}});\nform.addEventListener('submit',async e=>{e.preventDefault();button.disabled=true;button.textContent='Inspecting schema and provider…';
try{const r=await fetch('/api/historical-import-design-audit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:document.querySelector('#token').value})});const d=await r.json();if(!r.ok||!d.ok)throw new Error(d.error||'Audit failed');
const found=d.provider_validation.filter(x=>x.state==='found').length,missing=d.provider_validation.filter(x=>x.state!=='found').length;
const labels=[['Proposed league IDs',d.approved_provider_league_ids],['IDs found',found],['IDs needing review',missing],['Provider catalogue',d.provider_catalogue_count],['DB columns inspected',d.schema.columns.length],['Constraints',d.schema.constraints.length],['Indexes',d.schema.indexes.length],['Provider requests',d.provider_requests],['DB writes',d.database_writes]];
document.querySelector('#stats').innerHTML=labels.map(([l,v])=>'<div class="stat"><span class="muted">'+l+'</span><b>'+Number(v).toLocaleString()+'</b></div>').join('');
document.querySelector('#summary').hidden=false;document.querySelector('#note').textContent=d.safety_note+' Rate limits: '+JSON.stringify(d.provider_rate_limits);
document.querySelector('#leagues').textContent=JSON.stringify(d.provider_validation,null,2);
document.querySelector('#columns').textContent=JSON.stringify(d.schema.columns,null,2);
document.querySelector('#constraints').textContent=JSON.stringify({constraints:d.schema.constraints,indexes:d.schema.indexes},null,2);
document.querySelector('#providers').textContent=JSON.stringify(d.existing_provider_rows,null,2);
document.querySelector('#sync').textContent=JSON.stringify(d.provider_sync_state,null,2);
}catch(err){document.querySelector('#summary').hidden=false;document.querySelector('#note').textContent=err.message}
finally{button.disabled=false;button.textContent='Run read-only audit'}});
</script></body></html>`);
}
