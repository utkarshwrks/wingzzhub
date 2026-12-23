-- Row-level security policies call app.is_staff(), app.is_admin(),
-- app.is_active() and app.feature_allowed('…'). Written bare, Postgres runs
-- them once for every row a statement reads; each run looks the caller up in
-- app.profiles. A load test (docs/LOAD_TEST.md) showed this, not a missing
-- index, is what makes list pages slow: the admin dashboard took over a second.
--
-- Writing the call as a scalar sub-select, (select app.is_staff()), makes
-- Postgres run it once per statement and compare each row with the result.
-- The functions are stable and take no row as an argument, so the answer for
-- every row is exactly what it was before. No rule changes: who may read or
-- write what is untouched. Helpers that take the row (app.can_view_lesson,
-- app.has_course_access and the like) are left as they are.
--
-- The rewrite is done for every policy in schema app, and the migration fails
-- if any bare call is left, so a policy cannot be half converted.

do $$
declare
  r record;
  v_using text;
  v_check text;
  v_left integer;
  -- A bare call: not already inside "( SELECT ".
  c_helper constant text := '(?<!SELECT )app\.(is_staff|is_admin|is_active)\(\)';
  c_feature constant text := '(?<!SELECT )app\.feature_allowed\((''[a-z_]+''::text)\)';
begin
  for r in
    select schemaname, tablename, policyname, qual, with_check
    from pg_policies
    where schemaname = 'app'
  loop
    v_using := r.qual;
    v_check := r.with_check;
    if v_using is not null then
      v_using := regexp_replace(v_using, c_helper, '(SELECT app.\1())', 'g');
      v_using := regexp_replace(v_using, c_feature, '(SELECT app.feature_allowed(\1))', 'g');
    end if;
    if v_check is not null then
      v_check := regexp_replace(v_check, c_helper, '(SELECT app.\1())', 'g');
      v_check := regexp_replace(v_check, c_feature, '(SELECT app.feature_allowed(\1))', 'g');
    end if;
    if v_using is distinct from r.qual or v_check is distinct from r.with_check then
      execute format('alter policy %I on %I.%I', r.policyname, r.schemaname, r.tablename)
        || coalesce(' using (' || v_using || ')', '')
        || coalesce(' with check (' || v_check || ')', '');
    end if;
  end loop;

  select count(*) into v_left
  from pg_policies
  where schemaname = 'app'
    and (coalesce(qual, '') || ' ' || coalesce(with_check, ''))
        ~ '(?<!SELECT )app\.(is_staff|is_admin|is_active)\(\)|(?<!SELECT )app\.feature_allowed\(';
  if v_left > 0 then
    raise exception 'policies_once_per_statement: % policies still call a helper once per row', v_left;
  end if;
end
$$;
