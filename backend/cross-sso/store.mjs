export function crossSsoStore(pool){
 return{
 async enabled(system,environment){return(await pool.query('select enabled from cross_sso.control where system=$1 and environment=$2',[system,environment])).rows[0]?.enabled===true;},
 async issue(g){await pool.query('insert into cross_sso.codes(code_sha256,user_id,issuer,audience,environment,destination_path) values($1,$2,$3,$4,$5,$6)',[g.hash,g.user,g.system,g.peer,g.environment,g.path]);},
 async claim(g){const r=await pool.query('update cross_sso.codes set used_at=clock_timestamp() where code_sha256=$1 and issuer=$2 and audience=$3 and environment=$4 and used_at is null and expires_at>clock_timestamp() returning user_id AS "user",destination_path AS path',[g.hash,g.system,g.peer,g.environment]);return r.rows[0]||null;},
 async audit(e){await pool.query('insert into cross_sso.audit(action,success,user_id,reason,issuer,audience,environment,ip) values($1,$2,$3,$4,$5,$6,$7,$8)',[e.action,e.result,e.user,e.reason,e.system,e.peer,e.environment,e.ip]);},
 async allowRate(key,limit){
  const client=await pool.connect();try{await client.query('begin');await client.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[key]);await client.query("delete from cross_sso.rate_events where created_at<clock_timestamp()-interval '5 minutes'");const used=(await client.query("select count(*)::int count from cross_sso.rate_events where key=$1 and created_at>clock_timestamp()-interval '1 minute'",[key])).rows[0].count;
   if(used>=limit){await client.query('commit');return false;}await client.query('insert into cross_sso.rate_events(key) values($1)',[key]);await client.query('commit');return true;
  }catch(e){await client.query('rollback');throw e;}finally{client.release();}
 }
 };
}

