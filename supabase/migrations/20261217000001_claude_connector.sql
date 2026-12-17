-- Claude connector for clients: their own space in Teamspace, from Claude.
--
-- A client can connect Claude to Teamspace and, from Claude, use the same client view they have
-- in Teamspace, for their one space and nothing else:
--   * To-do list: see it, tick items, write their own note.
--   * Drive: see the files and links in their space, and add a link (no uploads through Claude).
--   * Calendar: see the events made for them and their calls.
--   * Calls: see their call requests and ask for a call.
--
--   * Sign-in: Supabase Auth's OAuth 2.1 server. The client signs in with Google on Teamspace's
--     own consent page (/oauth/consent) and approves Claude. Claude then holds a token for that
--     one person. The "teamspace-mcp" server function passes that token through to the database,
--     so every rule below is checked as that person; the function never uses the server key.
--   * Such a token (it carries a client_id claim; a normal Teamspace sign-in does not) is shut
--     out of everything else: private.my_email() returns nothing for it, so every existing
--     rule (tasks, Drive, docs, calendar, team, live doc channels...) treats it as signed out.
--   * It may only read the to-do list of one space: the person's connector_space, which only
--     the owner sets (Team & roles). Off (empty) by default for everyone, so nobody can use the
--     connector until the owner turns it on for them.
--   * Through it, people get a client's rights at most, whatever their role: on to-dos they only
--     tick and note, and they can't rename, move or remove anything, cancel calls or touch
--     Tasks, Docs, Sheets, Daily, History or the team list. The team does all that in Teamspace.

-- ---------------------------------------------------------------- who is calling

-- A normal Teamspace sign-in. Connector (OAuth) tokens get nothing here, so all existing rules
-- fail closed for them.
create or replace function private.my_email() returns text
language sql stable set search_path = '' as $$
  select case when nullif(auth.jwt() ->> 'client_id', '') is null
              then lower(nullif(auth.jwt() ->> 'email', '')) end
$$;

-- The person behind a connector (OAuth) token; nothing for a normal sign-in.
create or replace function private.connector_email() returns text
language sql stable security definer set search_path = '' as $$
  select case when nullif(auth.jwt() ->> 'client_id', '') is not null then
    coalesce(lower(nullif(auth.jwt() ->> 'email', '')),
             (select lower(u.email) from auth.users u where u.id = auth.uid()))
  end
$$;

-- ---------------------------------------------------------------- which space the connector shows

alter table public.team add column if not exists connector_space text
  references public.spaces (id) on delete set null;
alter table public.team drop constraint if exists team_connector_client_space;
alter table public.team add constraint team_connector_client_space check (connector_space <> 'scinth');

-- The one space a connector token may see: the caller's connector_space, while they can still see it.
create or replace function private.connector_space() returns text
language sql stable security definer set search_path = '' as $$
  select t.connector_space
    from public.team t
   where t.email = private.connector_email()
     and t.connector_space is not null
     and (t.role in ('owner', 'admin')
          or (t.role = 'member' and trim(t.spaces) = '*')
          or t.connector_space = any (select trim(x) from unnest(string_to_array(t.spaces, ',')) x))
$$;

-- Only the owner turns the connector on or off for someone. If a person loses the space, it turns off.
create or replace function private.team_connector_rules() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  me text := private.my_email();
begin
  if new.connector_space = '' then new.connector_space := null; end if;
  if me is not null
     and new.connector_space is distinct from (case when tg_op = 'UPDATE' then old.connector_space end)
     and private.my_rank() < 4 then
    raise exception 'Only the owner can turn the Claude connector on or off.';
  end if;
  if new.connector_space is not null and new.role in ('member', 'guest')
     and not (new.role = 'member' and trim(new.spaces) = '*')
     and not (new.connector_space = any (select trim(x) from unnest(string_to_array(new.spaces, ',')) x)) then
    new.connector_space := null;
  end if;
  return new;
end $$;
drop trigger if exists team_connector_rules on public.team;
create trigger team_connector_rules before insert or update on public.team
  for each row execute function private.team_connector_rules();

-- For the consent page: is the connector on for me, and for which space? (Normal sign-in only.)
create or replace function public.connector_status() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('space', s.id, 'spaceName', s.name)
    from public.team t join public.spaces s on s.id = t.connector_space
   where t.email = private.my_email()
     and (t.role in ('owner', 'admin')
          or (t.role = 'member' and trim(t.spaces) = '*')
          or t.connector_space = any (select trim(x) from unnest(string_to_array(t.spaces, ',')) x))
$$;
revoke execute on function public.connector_status() from anon, public;
grant execute on function public.connector_status() to authenticated;

-- ---------------------------------------------------------------- what a connector token may do

-- See its one space's name, and that space's to-do list.
drop policy if exists spaces_select_connector on public.spaces;
create policy spaces_select_connector on public.spaces for select to authenticated
  using (id = (select private.connector_space()));

drop policy if exists todos_select_connector on public.client_todos;
create policy todos_select_connector on public.client_todos for select to authenticated
  using (space = (select private.connector_space()));

-- Update items there; the trigger below allows only the tick and the person's own note.
-- (No insert or delete policy: a connector token can't add or remove items.)
drop policy if exists todos_update_connector on public.client_todos;
create policy todos_update_connector on public.client_todos for update to authenticated
  using (space = (select private.connector_space()))
  with check (space = (select private.connector_space()));

-- Same as before, plus: a connector token counts as "who did it", and may only tick and note.
create or replace function private.todos_before() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  via_claude boolean := private.connector_email() is not null;
  me text := coalesce(private.my_email(), private.connector_email());
begin
  new.title := trim(new.title);
  new.owner := trim(coalesce(new.owner, ''));
  new.done_looks := trim(coalesce(new.done_looks, ''));
  new.note := trim(coalesce(new.note, ''));
  new.link := trim(coalesce(new.link, ''));
  new.client_note := trim(coalesce(new.client_note, ''));
  if tg_op = 'INSERT' then
    if via_claude then raise exception 'Only the Scinth team adds to-do items.'; end if;
    new.created_by := coalesce(me, new.created_by);
    new.created_at := now();
    new.updated_by := null;
    new.updated_at := null;
    if new.done then new.done_at := now(); new.done_by := coalesce(me, new.done_by);
    else new.done_at := null; new.done_by := null; end if;
    return new;
  end if;
  -- Clients (and anyone using the Claude connector) only tick and write their own note.
  if me is not null and (via_claude or not private.is_member())
     and (new.title, new.owner, new.due, new.done_looks, new.note, new.link, new.sort_order)
         is distinct from (old.title, old.owner, old.due, old.done_looks, old.note, old.link, old.sort_order) then
    raise exception 'You can tick items and add your notes. Ask the Scinth team to change the rest.';
  end if;
  new.id := old.id;
  new.space := old.space;
  new.created_by := old.created_by;
  new.created_at := old.created_at;
  if new.done is distinct from old.done then
    if new.done then new.done_at := now(); new.done_by := coalesce(me, new.done_by);
    else new.done_at := null; new.done_by := null; end if;
  else
    new.done_at := old.done_at;
    new.done_by := old.done_by;
  end if;
  if (new.title, new.owner, new.due, new.done_looks, new.note, new.link, new.done, new.client_note)
     is distinct from (old.title, old.owner, old.due, old.done_looks, old.note, old.link, old.done, old.client_note) then
    new.updated_at := now();
    new.updated_by := coalesce(me, old.updated_by);
  else
    new.updated_at := old.updated_at;
    new.updated_by := old.updated_by;
  end if;
  return new;
end $$;

-- History: same as before; changes made through Claude show who made them and say "via Claude".
create or replace function private.todos_log() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  via text := private.connector_email();   -- set only for the Claude connector
  tag text := case when via is not null then 'via Claude' end;
begin
  if pg_trigger_depth() > 1 then return null; end if;   -- e.g. a deleted space taking its list with it
  if tg_op = 'INSERT' then
    perform private.log('added', 'todo', new.id, new.title, new.space);
  elsif tg_op = 'DELETE' then
    perform private.log('deleted', 'todo', old.id, old.title, old.space);
  elsif new.done is distinct from old.done then
    perform private.log(case when new.done then 'completed' else 'reopened' end, 'todo', new.id, new.title, new.space, tag, via);
  elsif (new.title, new.owner, new.due, new.done_looks, new.note, new.link)
        is distinct from (old.title, old.owner, old.due, old.done_looks, old.note, old.link) then
    perform private.log('edited', 'todo', new.id, new.title, new.space);
  elsif new.client_note is distinct from old.client_note then
    perform private.log('noted', 'todo', new.id, new.title, new.space,
                        left(new.client_note, 200) || case when via is not null then ' (via Claude)' else '' end, via);
  end if;
  return null;
end $$;

-- ---------------------------------------------------------------- Drive, calendar and calls

-- The connector person's role (security definer: a connector token can't read the team list).
create or replace function private.connector_role() returns text
language sql stable security definer set search_path = '' as $$
  select t.role from public.team t where t.email = private.connector_email()
$$;

-- Drive: see the space's files and links; add a link there, as themselves. (Uploads are only
-- ever added by the "drive" function, which a connector token can't use: see my_email() above.)
drop policy if exists drive_select_connector on public.drive_files;
create policy drive_select_connector on public.drive_files for select to authenticated
  using (space = (select private.connector_space()));
drop policy if exists drive_insert_connector on public.drive_files;
create policy drive_insert_connector on public.drive_files for insert to authenticated
  with check (space = (select private.connector_space())
              and source = 'link'
              and uploaded_by = (select private.connector_email()));

-- Calendar: the events made for them (as a client sees them in Teamspace), while the connector is on.
drop policy if exists events_select_connector on public.events;
create policy events_select_connector on public.events for select to authenticated
  using ((select private.connector_space()) is not null
         and client = (select private.connector_email()));

-- Calls: see their own requests; clients (guests) ask for a call in their space, as themselves.
drop policy if exists calls_select_connector on public.call_requests;
create policy calls_select_connector on public.call_requests for select to authenticated
  using ((select private.connector_space()) is not null
         and email = (select private.connector_email()));
drop policy if exists calls_insert_connector on public.call_requests;
create policy calls_insert_connector on public.call_requests for insert to authenticated
  with check ((select private.connector_role()) = 'guest'
              and space = (select private.connector_space())
              and email = (select private.connector_email()));

-- History: a call asked for through Claude shows who asked (not "system") and says "via Claude".
create or replace function private.calls_log() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  via text := private.connector_email();
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if tg_op = 'INSERT' then
    perform private.log('requested', 'call', new.id, new.topic, new.space,
                        case when via is not null then 'via Claude' end, via);
  elsif new.status is distinct from old.status or new.meeting_at is distinct from old.meeting_at then
    perform private.log(case new.status when 'scheduled' then 'scheduled' when 'declined' then 'declined'
                        when 'cancelled' then 'cancelled' else 'updated' end, 'call', new.id, new.topic, new.space,
                        to_char(new.meeting_at at time zone 'utc', 'YYYY-MM-DD HH24:MI "UTC"'));
  end if;
  return null;
end $$;

grant execute on all functions in schema private to authenticated;
