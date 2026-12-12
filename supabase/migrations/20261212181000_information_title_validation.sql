-- Align the inbox title check with the existing v1 clients. Only validation changes.
-- Preserve the function OID (also used in a CHECK), grants, payloads and fingerprints.
do $migration$
declare
  definition text := pg_catalog.pg_get_functiondef('public.pricetrace_information_record_valid(text)'::regprocedure);
  prior text := $old$length(btrim(p->>'title')) = 0 or length(p->>'title') > 200$old$;
  revised text := $new$length(btrim(p->>'title',
      U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')) = 0
    or length(p->>'title') > 200
    -- Four-byte UTF-8 characters occupy two UTF-16 code units in the clients.
    or (length(p->>'title') > 100 and length(p->>'title') + (
      select count(*) from regexp_split_to_table(p->>'title', '') as chars(ch)
      where octet_length(ch) = 4
    ) > 200)$new$;
begin
  if current_setting('server_encoding') <> 'UTF8'
    or row_security_active('public.pricetrace_information_inbox'::regclass) then
    raise exception 'Title validation requires UTF-8 and a complete inbox preflight';
  end if;
  if length(definition) - length(replace(definition, prior, '')) <> length(prior) then
    raise exception 'Unexpected inbox validation definition. Review before applying.';
  end if;
  lock table public.pricetrace_information_inbox in share row exclusive mode nowait;
  execute replace(definition, prior, revised);
  -- Refuse the entire change if an existing row would no longer pass its CHECK.
  if exists (select 1 from public.pricetrace_information_inbox
             where public.pricetrace_information_record_valid(payload_text) is not true) then
    raise exception 'Existing inbox data needs review. Title validation was not changed.';
  end if;
end;
$migration$;
