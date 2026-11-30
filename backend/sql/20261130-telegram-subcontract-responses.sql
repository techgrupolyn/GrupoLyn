-- Central Superagente database. Explicit targets only; no fake project/client and no historical import.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';
do $$begin
 if to_regprocedure('public.telegram_media_claim(uuid)') is null or to_regprocedure('public.telegram_media_complete(jsonb)') is null then raise exception 'existing_media_schema_required';end if;
end $$;
create table if not exists public.telegram_subcontract_function_backup(signature text primary key,definition text not null);
revoke all on public.telegram_subcontract_function_backup from public,telegram_c1a_worker;
insert into public.telegram_subcontract_function_backup select p.oid::regprocedure::text,pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('telegram_media_claim','telegram_media_complete') on conflict do nothing;
alter table public.mensajes add column if not exists telegram_subcontractor_id uuid;
alter table public.chats add column if not exists telegram_subcontractor_id uuid;
create table if not exists public.telegram_subcontract_response_targets(
 bot_id bigint not null check(bot_id>0),chat_id bigint not null check(chat_id<0),group_id uuid not null,
 subcontractor_id uuid not null,is_test boolean not null,enabled boolean not null default false,
 revision bigint not null check(revision>0),request_id uuid not null,policy_hash text not null check(policy_hash ~ '^[a-f0-9]{64}$'),
 not_before timestamptz not null,expires_at timestamptz not null,purposes text[] not null,
 primary key(bot_id,chat_id),unique(bot_id,group_id),
 check(isfinite(not_before) and expires_at>not_before),check(purposes <@ array['ingestion','media','context','ai'])
);
alter table public.telegram_subcontract_response_targets enable row level security;
revoke all on public.telegram_subcontract_response_targets from public,telegram_c1a_worker;
create or replace function public.telegram_subcontract_response_ready(b bigint,c bigint,g uuid,p uuid,purpose text,occurred timestamptz default null)
returns boolean language sql stable security definer set search_path=pg_catalog,public as $$
 select exists(select from public.telegram_subcontract_response_targets t where t.bot_id=b and t.chat_id=c and t.group_id=g
 and t.subcontractor_id=p and t.enabled and purpose=any(t.purposes) and t.not_before<=now() and t.expires_at>now()
 and (occurred is null or occurred>=t.not_before))
$$;
create or replace function public.telegram_subcontract_response_control(d jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare b bigint=(d->>'bot_id')::bigint;c bigint=(d->>'chat_id')::bigint;gid uuid=(d->>'group_id')::uuid;p uuid=(d->>'project_id')::uuid;
 rev bigint=(d->>'revision')::bigint;rid uuid=(d->>'request_id')::uuid;h text=d->>'policy_hash';
 prior public.telegram_subcontract_response_targets;starts timestamptz=(d->>'not_before')::timestamptz;ends timestamptz=(d->>'expires_at')::timestamptz;
 selected text[]=array(select jsonb_array_elements_text(coalesce(d->'purposes','[]')));testing boolean=coalesce((d->>'is_test')::boolean,false);
begin
 if b is null or b<=0 or c is null or c>=0 or gid is null or p is null or rev is null or rev<1 or rid is null
  or h is null or h !~ '^[a-f0-9]{64}$' or coalesce(d->>'action','') not in ('enable','disable') then raise exception 'invalid_subcontract_control';end if;
 perform pg_advisory_xact_lock(hashtextextended('telegram-subcontract-control:'||b,0));
 select * into prior from public.telegram_subcontract_response_targets where bot_id=b and group_id=gid for update;
 if exists(select from public.telegram_subcontract_response_targets x where x.bot_id=b and x.chat_id=c and x.group_id<>gid) then raise exception 'subcontract_binding_changed';end if;
 if prior.group_id is not null and (prior.subcontractor_id<>p or prior.chat_id<>c or prior.is_test<>testing) then raise exception 'subcontract_binding_changed';end if;
 if prior.revision>rev then return jsonb_build_object('state','stale','revision',prior.revision);end if;
 if prior.revision=rev then
  if prior.request_id<>rid or prior.policy_hash<>h or prior.enabled<>(d->>'action'='enable') then raise exception 'subcontract_control_conflict';end if;
  return jsonb_build_object('state',case when prior.enabled then 'enabled' else 'revoked' end,'revision',rev);
 end if;
 if d->>'action'='enable' then
  if starts is null or not isfinite(starts) or starts>now()+interval '5 seconds' or ends is null or ends<=now()
   or (ends='infinity'::timestamptz and coalesce(d->>'validity_mode','')<>'continuous')
   or (ends<>'infinity'::timestamptz and ends>starts+interval '7 days')
   or cardinality(selected)=0 or not selected <@ array['ingestion','media','context','ai']
   or cardinality(selected)<>cardinality(array(select distinct unnest(selected))) then raise exception 'invalid_subcontract_scope';end if;
  if not testing and (nullif(trim(d->>'authorization_reference'),'') is null
   or coalesce(d->>'notice_requirement','') not in ('required','deferred')
   or (d->>'notice_requirement'='required' and nullif(trim(d->>'legal_reference'),'') is null)
   or (d->>'notice_requirement'='deferred' and nullif(trim(d->>'privacy_exception_reference'),'') is null)) then raise exception 'subcontract_decision_required';end if;
  if (select count(*) from public.telegram_subcontract_response_targets where bot_id=b and enabled and expires_at>now() and group_id<>gid)>=100 then raise exception 'subcontract_target_limit';end if;
 else
  starts=coalesce(prior.not_before,now());ends=coalesce(prior.expires_at,now()+interval '1 second');selected=coalesce(prior.purposes,'{}');
 end if;
 insert into public.telegram_subcontract_response_targets values(b,c,gid,p,testing,d->>'action'='enable',rev,rid,h,starts,ends,selected)
 on conflict(bot_id,chat_id) do update set enabled=excluded.enabled,revision=rev,request_id=rid,policy_hash=h,not_before=starts,expires_at=ends,purposes=selected;
 return jsonb_build_object('state',case when d->>'action'='enable' then 'enabled' else 'revoked' end,'revision',rev);
end $$;
create or replace function public.telegram_subcontract_response_ingest(d jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare t public.telegram_subcontract_response_targets;old public.mensajes;
 b bigint=(d->>'bot_id')::bigint;c bigint=(d->>'chat_id')::bigint;mid bigint=(d->>'message_id')::bigint;uid bigint=(d->>'update_id')::bigint;
 sid bigint=(d->>'author_id')::bigint;person uuid=(d->>'person_id')::uuid;occurred timestamptz=(d->>'sent_at')::timestamptz;
 edited_at timestamptz=(d->>'edited_at')::timestamptz;v timestamptz;kind text=d->>'kind';body text;incoming_media jsonb;
 actor text='no_identificado';employee text;key text;chat_key text;account_key text;outcome text;
begin
 if b is null or b<=0 or c is null or c>=0 or mid is null or mid<1 or uid is null or uid<0 or occurred is null
  or coalesce(kind,'') not in ('text','voice','audio','photo','document') or (sid is not null and sid<=0) or edited_at<occurred then raise exception 'invalid_subcontract_message';end if;
 select * into t from public.telegram_subcontract_response_targets where bot_id=b and chat_id=c;
 if t.group_id is distinct from (d->>'group_id')::uuid or t.subcontractor_id is distinct from (d->>'subcontractor_id')::uuid
  or not public.telegram_subcontract_response_ready(b,c,t.group_id,t.subcontractor_id,'ingestion',occurred)
  or (not t.is_test and t.policy_hash is distinct from d->>'notice_hash') then raise exception 'subcontract_ingestion_denied';end if;
 body=case when kind='text' then coalesce(d->>'text','') else '' end;
 if length(body)>4096 then raise exception 'invalid_subcontract_text';end if;
 if kind<>'text' then incoming_media=jsonb_build_object('state',case when (d->'attachment'->>'size')::bigint>20971520 then 'non_downloadable' else 'metadata_only' end,
  'telegram_file_id',left(d->'attachment'->>'id',512),'telegram_file_unique_id',left(d->'attachment'->>'uniqueId',512),'file_size',d->'attachment'->'size');end if;
 if person is not null and sid is not null then
  if d->>'actor_type'='equipo' then select id into employee from public.empleados where id=person::text and activo;if employee is not null then actor='equipo';end if;
  elsif d->>'actor_type' in ('cliente','subcontrata') then actor='subcontrata';end if;
 end if;
 account_key='telegram:'||b;chat_key=account_key||'::'||c;key=chat_key||':'||mid;v=coalesce(edited_at,occurred);
 perform pg_advisory_xact_lock(hashtextextended(key,0));
 insert into public.chats(id,nombre,account_id,canal,proyecto_id,telegram_subcontractor_id)
 values(chat_key,'Grupo de subcontrata Telegram',account_key,'telegram',null,t.subcontractor_id) on conflict(id) do nothing;
 if not exists(select from public.chats where id=chat_key and canal='telegram' and proyecto_id is null and telegram_subcontractor_id=t.subcontractor_id) then raise exception 'subcontract_chat_collision';end if;
 select * into old from public.mensajes where id=key for update;
 if old.id is null then
  insert into public.mensajes(id,chat_id,remitente,texto,timestamp,enviado_por_mi,remitente_jid,tipo,media,raw,source,estado,edited,account_id,
   canal,proyecto_id,cliente_id,empleado_id,autor_tipo,club_persona_id,telegram_bot_id,telegram_chat_id,telegram_message_id,telegram_update_id,telegram_user_id,texto_original,original_disponible,ediciones,telegram_version_at,telegram_ingested_at,telegram_subcontractor_id)
  values(key,chat_key,case when actor='equipo' then 'Equipo LYN' when actor='subcontrata' then 'Representante verificado' else 'Autor no identificado' end,
   body,occurred,false,case when sid is not null then 'telegram:'||sid end,kind,incoming_media,null,'telegram','capturado_sin_ia',edited_at is not null,account_key,
   'telegram',null,null,employee,actor,person,b,c,mid,uid,sid,case when edited_at is null then body end,edited_at is null,'[]',v,clock_timestamp(),t.subcontractor_id);
  outcome='inserted';
 else
  if old.proyecto_id is not null or old.telegram_subcontractor_id is distinct from t.subcontractor_id or old.canal<>'telegram' or old.telegram_user_id is distinct from sid or old.timestamp<>occurred then raise exception 'subcontract_source_collision';end if;
  if v>old.telegram_version_at or (v=old.telegram_version_at and uid>old.telegram_update_id) then
   if kind<>'text' and old.tipo=kind and old.media->>'telegram_file_unique_id'=incoming_media->>'telegram_file_unique_id' then
    body=old.texto;incoming_media=old.media||jsonb_build_object('telegram_file_id',incoming_media->>'telegram_file_id','file_size',incoming_media->'file_size');
   end if;
   update public.mensajes set texto=body,tipo=kind,media=incoming_media,
    ediciones=case when old.texto is distinct from body then old.ediciones||jsonb_build_array(jsonb_build_object('texto',old.texto,'update_id',old.telegram_update_id)) else old.ediciones end,
    edited=edited or edited_at is not null,telegram_update_id=uid,telegram_version_at=v,telegram_ingested_at=clock_timestamp() where id=key;outcome='updated';
  else outcome='unchanged';end if;
 end if;
 return jsonb_build_object('id',key,'result',outcome);
end $$;
revoke all on function public.telegram_subcontract_response_control(jsonb),public.telegram_subcontract_response_ingest(jsonb),public.telegram_subcontract_response_ready(bigint,bigint,uuid,uuid,text,timestamptz) from public;
grant execute on function public.telegram_subcontract_response_control(jsonb),public.telegram_subcontract_response_ingest(jsonb),public.telegram_subcontract_response_ready(bigint,bigint,uuid,uuid,text,timestamptz) to telegram_c1a_worker;
do $$declare r record;begin
 for r in select rolname from pg_roles where rolcanlogin and has_table_privilege(rolname,'public.mensajes','SELECT') and has_table_privilege(rolname,'public.telegram_ingestion_targets','SELECT') loop
  execute format('grant select on public.telegram_subcontract_response_targets to %I',r.rolname);
  if not exists(select from pg_policies where schemaname='public' and tablename='telegram_subcontract_response_targets' and policyname='reader_'||md5(r.rolname)) then
   execute format('create policy %I on public.telegram_subcontract_response_targets for select to %I using (true)','reader_'||md5(r.rolname),r.rolname);
  end if;
 end loop;
end $$;
CREATE OR REPLACE FUNCTION public.telegram_media_claim(owner uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE m public.mensajes;
BEGIN
 IF owner IS NULL THEN RAISE EXCEPTION 'owner_required'; END IF;
 SELECT x.* INTO m FROM public.mensajes x WHERE x.canal='telegram' AND x.tipo IN('audio','voice','photo','document') AND (EXISTS(SELECT FROM public.telegram_ingestion_targets t WHERE t.bot_id=x.telegram_bot_id AND t.chat_id=x.telegram_chat_id AND t.proyecto_id=x.proyecto_id AND t.enabled AND (t.is_test OR public.telegram_central_scope_ready(t.bot_id,t.chat_id,t.club_group_id,t.proyecto_id,'media',x.timestamp))) OR EXISTS(SELECT FROM public.telegram_subcontract_response_targets t WHERE t.bot_id=x.telegram_bot_id AND t.chat_id=x.telegram_chat_id AND t.subcontractor_id=x.telegram_subcontractor_id AND public.telegram_subcontract_response_ready(t.bot_id,t.chat_id,t.group_id,t.subcontractor_id,'media',x.timestamp)))
 AND (x.media->>'state'='metadata_only' OR (x.media->>'state'='retry' AND (x.media->>'retry_at')::timestamptz<=now())
 OR (x.media->>'state'='processing' AND (x.media->>'lease_until')::timestamptz<=now()))
 ORDER BY x.timestamp LIMIT 1 FOR UPDATE OF x SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE public.mensajes SET media=media||jsonb_build_object('state','processing','owner',owner,'lease_until',now()+interval '40 minutes') WHERE id=m.id;
 RETURN jsonb_build_object('id',m.id,'kind',m.tipo,'file_id',m.media->>'telegram_file_id','file_unique_id',m.media->>'telegram_file_unique_id','size',m.media->'file_size','attempts',coalesce((m.media->>'attempts')::integer,0));
END $$;
CREATE OR REPLACE FUNCTION public.telegram_media_complete(d jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE m public.mensajes;state text=d->>'state';hash text=d->>'sha256';size integer=(d->>'byte_size')::integer;attempts integer;
BEGIN
 SELECT * INTO m FROM public.mensajes WHERE id=d->>'id' AND canal='telegram' FOR UPDATE;
 IF NOT FOUND OR m.tipo NOT IN('audio','voice','photo','document') OR m.media->>'state' IS DISTINCT FROM 'processing'
 OR d->>'owner' IS NULL OR d->>'file_unique_id' IS NULL
 OR m.media->>'lease_until' IS NULL OR (m.media->>'lease_until')::timestamptz<=now()
 OR m.media->>'owner' IS DISTINCT FROM d->>'owner'
 OR m.media->>'telegram_file_unique_id' IS DISTINCT FROM d->>'file_unique_id' THEN RETURN false; END IF;
 IF NOT (EXISTS(SELECT FROM public.telegram_ingestion_targets t WHERE t.bot_id=m.telegram_bot_id AND t.chat_id=m.telegram_chat_id AND t.proyecto_id=m.proyecto_id AND t.enabled AND (t.is_test OR public.telegram_central_scope_ready(t.bot_id,t.chat_id,t.club_group_id,t.proyecto_id,'media',m.timestamp))) OR EXISTS(SELECT FROM public.telegram_subcontract_response_targets t WHERE t.bot_id=m.telegram_bot_id AND t.chat_id=m.telegram_chat_id AND t.subcontractor_id=m.telegram_subcontractor_id AND public.telegram_subcontract_response_ready(t.bot_id,t.chat_id,t.group_id,t.subcontractor_id,'media',m.timestamp))) THEN RETURN false; END IF;
 IF state IS NULL OR state NOT IN('stored','transcribed','non_downloadable','retry','failed') THEN RAISE EXCEPTION 'invalid_media_state'; END IF;
 IF state IN('stored','transcribed') THEN
  IF hash IS NULL OR hash !~ '^[a-f0-9]{64}$' OR size IS NULL OR size<1 OR size>20971520 THEN RAISE EXCEPTION 'invalid_attachment';END IF;
  INSERT INTO public.interaction_attachments(sha256,byte_size) VALUES(hash,size) ON CONFLICT DO NOTHING;
  IF NOT EXISTS(SELECT FROM public.interaction_attachments WHERE sha256=hash AND byte_size=size) THEN RAISE EXCEPTION 'attachment_hash_conflict';END IF;
 END IF;
 IF state='transcribed' AND (m.tipo NOT IN('voice','audio') OR d->>'transcript' IS NULL OR length(d->>'transcript')>1000000 OR d->>'engine' IS DISTINCT FROM 'local_whisper') THEN RAISE EXCEPTION 'invalid_transcript';END IF;
 attempts=coalesce((m.media->>'attempts')::integer,0)+CASE WHEN state IN('retry','failed') THEN 1 ELSE 0 END;
 UPDATE public.mensajes SET
 texto=CASE WHEN state='transcribed' THEN coalesce(d->>'transcript','') ELSE texto END,
 media=(media-'owner'-'lease_until')||jsonb_build_object('state',state,'attempts',attempts,'storage_sha256',hash,'stored_bytes',size,
 'transcription_engine',CASE WHEN state='transcribed' THEN d->>'engine' END,'retry_at',CASE WHEN state='retry' THEN now()+least(300,10*power(2,attempts))::integer*interval '1 second' END,
 'error_code',CASE WHEN state IN('retry','failed') THEN 'media_processing_failed' WHEN state='non_downloadable' THEN 'attachment_not_downloadable' END)
 WHERE id=m.id;
 RETURN true;
END $$;

commit;
