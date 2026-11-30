-- Operational rollback preserves all received messages, transcripts and control evidence.
begin;
set local lock_timeout='5s';
update public.telegram_subcontract_response_targets set enabled=false;
do $$declare r record;begin
 if (select count(*) from public.telegram_subcontract_function_backup)<>2 then raise exception 'media_backup_required';end if;
 for r in select definition from public.telegram_subcontract_function_backup loop execute r.definition;end loop;
end $$;
revoke execute on function public.telegram_subcontract_response_control(jsonb),public.telegram_subcontract_response_ingest(jsonb),public.telegram_subcontract_response_ready(bigint,bigint,uuid,uuid,text,timestamptz) from telegram_c1a_worker;
commit;
