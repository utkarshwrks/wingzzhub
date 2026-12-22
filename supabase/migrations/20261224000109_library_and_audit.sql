-- Phase 2, library manager and audit log.
--
-- The library table from Phase 1 already has the four sections (kind:
-- newsletter, article, youtube, novel), https-only links, a sort order and a
-- hidden flag (is_published = false). This adds atomic reordering.
--
-- The audit log gets the indexes its filters need, and the time and the
-- actor's role of every entry now come from the database rather than from
-- whatever the caller sent.

create or replace function app.reorder_library(p_kind app.library_kind, p_ids uuid[])
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  v_found integer;
begin
  if not app.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  perform app.assert_reorder_ids(p_ids);
  select count(*) into v_found
  from (
    select 1 from app.library_items i
    where i.kind = p_kind and i.id = any (p_ids) for update
  ) s;
  if v_found <> cardinality(p_ids) then
    raise exception 'every item must belong to the section' using errcode = '22023';
  end if;
  update app.library_items i set sort_order = o.ord::integer * 10
  from unnest(p_ids) with ordinality as o (id, ord)
  where i.id = o.id;
  return v_found;
end
$$;

-- Filters: by action, by entity, by actor (exists), by date (exists).
-- Page through the log with (at, id) as the cursor.
create index if not exists audit_log_action_idx on app.audit_log (action, at desc);
create index if not exists audit_log_entity_at_idx
  on app.audit_log (entity_type, entity_id, at desc);
create index if not exists audit_log_page_idx on app.audit_log (at desc, id desc);

-- An entry written by the API role cannot be back-dated and cannot claim a
-- role the actor does not have.
create or replace function app.audit_log_stamp() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user = 'wingz_api' then
    new.at := now();
    new.actor_role := app.current_user_role();
  end if;
  return new;
end
$$;

drop trigger if exists audit_log_stamp on app.audit_log;
create trigger audit_log_stamp before insert on app.audit_log
  for each row execute function app.audit_log_stamp();

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to wingz_api;
