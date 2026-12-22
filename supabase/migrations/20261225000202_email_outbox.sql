-- Phase 3, email outbox.
--
-- A booking function writes the mails it causes into this table in the same
-- transaction as the booking, so a mail exists exactly when the booking does.
-- A sender in the API then claims rows, sends them and reports back.
--
-- The payload holds the facts needed to write the mail and its calendar file
-- (who, when, the trainer's meeting link). It never holds a password or a
-- token, and it does not hold the address: that is read from the profile when
-- the row is claimed, so a changed email is honoured.
--
-- Nobody reads the table but admins. Rows are written only by the functions
-- in this schema; the claim and mark functions answer to an admin or to the
-- outbox worker key (see app.is_worker).

do $$
begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'app' and t.typname = 'outbox_status') then
    create type app.outbox_status as enum ('pending', 'sending', 'sent', 'failed');
  end if;
end
$$;

create table if not exists app.email_outbox (
  id uuid primary key default gen_random_uuid(),
  to_user_id uuid not null references app.profiles (id) on delete cascade,
  kind text not null
    check (kind in ('booking_confirmed', 'booking_cancelled', 'booking_rescheduled')),
  payload jsonb not null
    check (jsonb_typeof(payload) = 'object' and char_length(payload::text) <= 8000),
  status app.outbox_status not null default 'pending',
  attempts integer not null default 0 check (attempts >= 0),
  last_error text check (last_error is null or char_length(last_error) <= 500),
  created_by uuid references app.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  next_attempt_at timestamptz not null default now(),
  claimed_at timestamptz,
  sent_at timestamptz
);

-- The sender's question: what is due. The admin screen's: newest first.
create index if not exists email_outbox_due_idx on app.email_outbox (next_attempt_at)
  where status = 'pending';
create index if not exists email_outbox_sending_idx on app.email_outbox (claimed_at)
  where status = 'sending';
create index if not exists email_outbox_page_idx on app.email_outbox (created_at desc, id desc);
create index if not exists email_outbox_recipient_idx
  on app.email_outbox (to_user_id, created_at desc);

-- Internal: called by the booking functions, which run as their owner. The
-- API role calling it directly is refused, so nobody can queue a mail of
-- their own wording.
create or replace function app.queue_email(p_to uuid, p_kind text, p_payload jsonb) returns uuid
language plpgsql set search_path = ''
as $$
declare
  v_id uuid;
begin
  if current_user = 'wingz_api' then
    raise exception 'internal function' using errcode = '42501';
  end if;
  insert into app.email_outbox (to_user_id, kind, payload, created_by)
  values (p_to, p_kind, p_payload, app.current_user_id())
  returning id into v_id;
  return v_id;
end
$$;

create or replace function app.assert_outbox_sender() returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not (app.is_admin() or app.is_worker('outbox')) then
    raise exception 'the outbox is for the mail sender' using errcode = '42501';
  end if;
end
$$;

-- Takes up to p_limit mails that are due and marks them 'sending'. Two
-- senders running together never get the same row (skip locked). A mail
-- left in 'sending' for 10 minutes (the sender died) is offered again; after
-- 5 tries it is marked failed. A mail to an account that is no longer active
-- is failed without being offered.
--   42501  not an admin and no valid worker key      22023  p_limit not 1..100
create or replace function app.claim_outbox(p_limit integer default 20)
returns table (
  id uuid, kind text, payload jsonb, to_user_id uuid, to_email text, to_name text,
  attempts integer, created_at timestamptz
)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  perform app.assert_outbox_sender();
  if p_limit is null or p_limit not between 1 and 100 then
    raise exception 'limit must be between 1 and 100' using errcode = '22023';
  end if;

  update app.email_outbox o
  set status = 'failed',
      last_error = case when o.attempts >= 5 then coalesce(o.last_error, 'gave up after 5 tries')
                        else 'the recipient is not an active account' end
  where o.id in (
    select x.id from app.email_outbox x
    where (x.status = 'sending' and x.claimed_at < now() - interval '10 minutes' and x.attempts >= 5)
       or (x.status = 'pending' and not exists (
             select 1 from app.profiles p where p.id = x.to_user_id and p.status = 'active'))
    for update skip locked
  );

  return query
  with due as (
    select o.id
    from app.email_outbox o
    where (o.status = 'pending' and o.next_attempt_at <= now())
       or (o.status = 'sending' and o.claimed_at < now() - interval '10 minutes')
    order by o.created_at
    limit p_limit
    for update skip locked
  )
  update app.email_outbox o
  set status = 'sending', attempts = o.attempts + 1, claimed_at = now()
  from due, app.profiles p
  where o.id = due.id and p.id = o.to_user_id
  returning o.id, o.kind, o.payload, o.to_user_id, p.email, p.full_name, o.attempts, o.created_at;
end
$$;

-- The mail went out.
--   42501  as above        P0002  no such mail in 'sending'
create or replace function app.mark_outbox_sent(p_id uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.assert_outbox_sender();
  update app.email_outbox o
  set status = 'sent', sent_at = now(), last_error = null
  where o.id = p_id and o.status = 'sending';
  if not found then
    raise exception 'mail not found' using errcode = 'P0002';
  end if;
end
$$;

-- The mail could not be sent. It goes back to 'pending' to be tried again
-- after 5 minutes times the number of tries so far, or to 'failed' after the
-- fifth try. Returns the new status. p_error is cut to 500 characters; pass a
-- short reason, never the provider's full response.
--   42501  as above        P0002  no such mail in 'sending'
create or replace function app.mark_outbox_failed(p_id uuid, p_error text)
returns app.outbox_status
language plpgsql security definer set search_path = ''
as $$
declare
  v_status app.outbox_status;
begin
  perform app.assert_outbox_sender();
  update app.email_outbox o
  set status = case when o.attempts >= 5 then 'failed' else 'pending' end::app.outbox_status,
      next_attempt_at = now() + o.attempts * interval '5 minutes',
      last_error = left(coalesce(nullif(btrim(p_error), ''), 'unknown error'), 500)
  where o.id = p_id and o.status = 'sending'
  returning o.status into v_status;
  if not found then
    raise exception 'mail not found' using errcode = 'P0002';
  end if;
  return v_status;
end
$$;

revoke all on all functions in schema app from public;
grant execute on all functions in schema app to wingz_api;
