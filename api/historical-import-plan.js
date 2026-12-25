import { neon } from '@neondatabase/serverless';

const APPROVED = [
  ['24','Premier League','England'],['28','Coupe de France','France'],
  ['30','Coppa Italia','Italy'],['53','Championship','England'],
  ['54','League One','England'],['55','League Two','England'],
  ['56','National League','England'],['58','FA Cup','England'],
  ['62','National League Cup','England'],['64','Indian Super League','India'],
  ['65','Liga MX','Mexico'],['86','Irish Cup','Northern Ireland'],
  ['106','Welsh Cup','Wales'],['68107','Liga de Expansión MX','Mexico'],
  ['68108','USL Championship','USA'],['43642','FIFA Intercontinental Cup','World']
];
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
function collectDates(value, out = []) {
  if (!value || typeof value !== 'object') return out;
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string' && datePattern.test(item) &&
        /(start|end|from|to|date)/i.test(key)) out.push({key, value:item});
    else if (item && typeof item === 'object') collectDates(item, out);
  }
  return out;
}
function utcDay(s) { return new Date(s + 'T00:00:00Z'); }
function dayCount(a,b) { return Math.floor((utcDay(b)-utcDay(a))/86400000)+1; }
export default async function handler(req,res) {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Type','application/json');
  if(req.method!=='POST') return res.status(405).json({ok:false,error:'POST required'});
  let body=req.body||{};
  if(typeof body==='string'){try{body=JSON.parse(body)}catch{body={}}}
  if(!process.env.EDGE_XI_INGEST_TOKEN || body.token!==process.env.EDGE_XI_INGEST_TOKEN)
    return res.status(401).json({ok:false,error:'Unauthorized. Check the Preview ingest token.'});
  const connection=process.env.POSTGRES_URL||process.env.DATABASE_URL||process.env.NEON_DATABASE_URL;
  if(!connection) return res.status(503).json({ok:false,error:'Database connection is not configured.'});
  try {
    const sql=neon(connection);
    const rows=await sql`
      SELECT id,provider_competition_id,name,country,season,raw_data
      FROM public.competitions
      WHERE sport_id=(SELECT id FROM public.sports WHERE code='football' LIMIT 1)
        AND provider='api-football' AND (
          (name='Premier League' AND country='England') OR
          (name='Coupe de France' AND country='France') OR
          (name='Coppa Italia' AND country='Italy') OR
          (name='Championship' AND country='England') OR
          (name='League One' AND country='England') OR
          (name='League Two' AND country='England') OR
          (name='National League' AND country='England') OR
          (name='FA Cup' AND country='England') OR
          (name='National League Cup' AND country='England') OR
          (name='Indian Super League' AND country='India') OR
          (name='Liga MX' AND country='Mexico') OR
          (name='Irish Cup' AND country='Northern Ireland') OR
          (name='Welsh Cup' AND country='Wales') OR
          (name='Liga de Expansión MX' AND country='Mexico') OR
          (name='USL Championship' AND country='USA') OR
          (name='FIFA Intercontinental Cup' AND country='World')
        )
      ORDER BY country,name,season
    `;
    const seasonRows=rows.map(r=>{
      let raw=r.raw_data;
      if(typeof raw==='string'){try{raw=JSON.parse(raw)}catch{raw={}}}
      const dates=collectDates(raw);
      const years=dates.filter(x=>x.key.toLowerCase().includes('start')).map(x=>x.value);
      const ends=dates.filter(x=>/(end|to)/i.test(x.key)).map(x=>x.value);
      return {
        api_football_competition_row_id:String(r.id),
        api_football_competition_id:String(r.provider_competition_id),
        name:r.name,country:r.country,season:String(r.season),
        date_metadata:dates,
        candidate_start:years.sort()[0]||null,
        candidate_end:ends.sort().at(-1)||null
      };
    });
    const usable=seasonRows.filter(r=>r.candidate_start&&r.candidate_end&&r.candidate_start<=r.candidate_end);
    const needsReview=seasonRows.filter(r=>!r.candidate_start||!r.candidate_end);
    const uniqueDays=new Set();
    for(const r of usable){
      const start=utcDay(r.candidate_start),end=utcDay(r.candidate_end);
      for(let t=start.getTime();t<=end.getTime();t+=86400000) uniqueDays.add(new Date(t).toISOString().slice(0,10));
    }
    const dayList=[...uniqueDays].sort();
    const ranges=[];
    for(const day of dayList){
      const last=ranges[ranges.length-1];
      if(last && dayCount(last.start,day)===1) last.end=day;
      else ranges.push({start:day,end:day});
    }
    return res.status(200).json({
      ok:true,read_only:true,database_writes:0,provider_requests:0,
      approved_sportapi_leagues:APPROVED.length,
      api_football_season_rows:seasonRows.length,
      rows_with_date_windows:usable.length,
      rows_needing_date_review:needsReview.length,
      estimated_unique_date_requests:dayList.length,
      date_ranges:ranges,
      rows_needing_review:needsReview.map(({name,country,season,api_football_competition_id,date_metadata})=>({name,country,season,api_football_competition_id,date_metadata})),
      season_windows:usable.map(({name,country,season,api_football_competition_id,candidate_start,candidate_end})=>({name,country,season,api_football_competition_id,start:candidate_start,end:candidate_end,calendar_days:dayCount(candidate_start,candidate_end)})),
      safety_note:'Read-only season-window planning. No SportAPI requests and no database writes. No import has been started.'
    });
  } catch(error) {
    console.error('Edge XI historical import plan failed',error);
    return res.status(500).json({ok:false,error:'Could not build the read-only historical import plan.'});
  }
}
