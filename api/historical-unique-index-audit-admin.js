export default function handler(req,res){
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Type','text/html; charset=utf-8');
  if(req.method!=='GET') return res.status(405).send('GET required');
  res.status(200).send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Edge XI · Unique index check</title><style>
:root{color-scheme:dark}body{font:14px/1.5 system-ui;background:#080e19;color:#edf3ff;max-width:900px;margin:28px auto;padding:0 16px}.panel{background:#101a2b;border:1px solid #263650;border-radius:12px;padding:18px;margin:14px 0}p,.muted{color:#91a2bb}input,button{font:inherit;padding:12px;border-radius:8px}input{background:#080e19;border:1px solid #344965;color:white;width:min(100%,440px);box-sizing:border-box}button{background:#83aaff;color:#08101e;border:0;font-weight:700;cursor:pointer;margin-left:8px}button:disabled{opacity:.5}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:65vh;overflow:auto;background:#080e19;padding:12px;border-radius:8px;font-size:12px}.result{font-size:18px;font-weight:700}@media(max-width:600px){button{margin:10px 0 0;width:100%}}</style></head><body>
<h1>EDGE XI · Unique index check</h1><p>Read-only inspection of uniqueness rules for competitions, teams, fixtures and provider sync state. No SportAPI request is made.</p>
<div class="panel"><form id="form"><label for="token">Preview ingest token</label><br><input id="token" type="password" autocomplete="off" required placeholder="Enter token privately"><button id="run">Inspect uniqueness</button></form><p class="muted">Token is sent in the HTTPS request body, never in the URL. This check performs zero provider requests and zero database writes.</p></div>
<div class="panel"><div id="status" class="result">Not run yet.</div><p id="note" class="muted"></p></div>
<div class="panel"><h2>Unique constraints</h2><pre id="constraints">Not run yet.</pre></div>
<div class="panel"><h2>Unique indexes</h2><pre id="indexes">Not run yet.</pre></div>
<div class="panel"><h2>Primary keys</h2><pre id="pks">Not run yet.</pre></div>
<script>
const form=document.querySelector('#form'),button=document.querySelector('#run');
form.addEventListener('submit',async e=>{e.preventDefault();button.disabled=true;button.textContent='Inspecting…';
try{const r=await fetch('/api/historical-unique-index-audit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:document.querySelector('#token').value})});const d=await r.json();if(!r.ok||!d.ok)throw new Error(d.error||'Inspection failed');
document.querySelector('#status').textContent=d.fixture_provider_event_unique?'FIXTURE DUPLICATE KEY FOUND: provider + provider_event_id':'NO FIXTURE UNIQUE KEY FOUND FOR provider + provider_event_id';
document.querySelector('#note').textContent=d.safety_note;
document.querySelector('#constraints').textContent=JSON.stringify(d.unique_constraints,null,2);
document.querySelector('#indexes').textContent=JSON.stringify(d.unique_indexes,null,2);
document.querySelector('#pks').textContent=JSON.stringify(d.primary_keys,null,2);
}catch(err){document.querySelector('#status').textContent=err.message}
finally{button.disabled=false;button.textContent='Inspect uniqueness'}});
</script></body></html>`);
}
