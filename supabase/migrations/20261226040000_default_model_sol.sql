-- GPT-6.1 Sol is the desk's default model: for requests from Telegram and WhatsApp, and wherever no model is named.
alter table public.script_requests alter column desk_model set default 'gpt-6.1-sol';
do $$
declare d text:=pg_get_functiondef('private.desk_claim_worker(boolean,boolean)'::regprocedure); old text:='''gpt-6.3-astra''';
begin
 if (length(d)-length(replace(d,old,'')))/length(old)<>1 then raise exception 'Unexpected version of desk_claim_worker'; end if;
 execute replace(d,old,'''gpt-6.1-sol''');
end $$;
