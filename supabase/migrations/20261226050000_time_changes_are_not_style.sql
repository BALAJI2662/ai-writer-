-- A change of the time alone ("Change the length to 40 sec.") is a choice for one script: the writing style doesn't learn from it.
do $$
declare d text:=pg_get_functiondef('private.script_version_save()'::regprocedure); old text:='if k=''refine'' then'; n int;
begin
 n:=(length(d)-length(replace(d,old,'')))/length(old);
 if n<>1 then raise exception 'Unexpected version of script_version_save (%)',n; end if;
 execute replace(d,old,'if k=''refine'' and r.revision_prompt !~ ''^Change the length to [0-9.]+ (sec|min)\.$'' then');
end $$;
