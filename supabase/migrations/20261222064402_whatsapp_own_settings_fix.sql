do $do$ declare f text:=pg_get_functiondef('public.wa_next(text)'::regprocedure); begin
 if position('g.id=1)) and' in f)=0 then raise exception 'not found'; end if;
 execute replace(f,'g.id=1)) and','g.id=1)::text[]) and');
end $do$;
