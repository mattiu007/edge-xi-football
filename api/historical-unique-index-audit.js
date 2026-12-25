import { neon } from '@neondatabase/serverless';

const TABLES = ['competitions','teams','fixtures','provider_sync_state'];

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
    const [uniqueConstraints,uniqueIndexes,primaryKeys]=await Promise.all([
      sql`SELECT c.relname AS table_name, con.conname AS constraint_name,
                 pg_get_constraintdef(con.oid) AS definition
          FROM pg_constraint con
          JOIN pg_class c ON c.oid=con.conrelid
          JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='public' AND c.relname = ANY(${TABLES})
            AND con.contype='u'
          ORDER BY c.relname,con.conname`,
      sql`SELECT tablename,indexname,indexdef
          FROM pg_indexes
          WHERE schemaname='public' AND tablename = ANY(${TABLES})
            AND indexdef ILIKE 'CREATE UNIQUE INDEX%'
          ORDER BY tablename,indexname`,
      sql`SELECT c.relname AS table_name, con.conname AS constraint_name,
                 pg_get_constraintdef(con.oid) AS definition
          FROM pg_constraint con
          JOIN pg_class c ON c.oid=con.conrelid
          JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='public' AND c.relname = ANY(${TABLES})
            AND con.contype='p'
          ORDER BY c.relname,con.conname`
    ]);
    return res.status(200).json({
      ok:true,read_only:true,database_writes:0,provider_requests:0,
      tables:TABLES,unique_constraints:uniqueConstraints,
      unique_indexes:uniqueIndexes,primary_keys:primaryKeys,
      fixture_provider_event_unique:uniqueIndexes.some(x=>x.tablename==='fixtures' && /\(provider,\s*provider_event_id\)/i.test(x.indexdef)) ||
        uniqueConstraints.some(x=>x.table_name==='fixtures' && /\(provider,\s*provider_event_id\)/i.test(x.definition)),
      safety_note:'Database metadata inspection only. No provider requests and no database writes.'
    });
  } catch(error) {
    console.error('Edge XI uniqueness audit failed',error);
    return res.status(500).json({ok:false,error:'Could not inspect database uniqueness metadata.'});
  }
}
