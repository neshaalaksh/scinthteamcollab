-- Client to-do lists: one list per client space, shared by the client and the team.
--
--   * Separate from Tasks on purpose: Tasks are the team's own work and clients never see them.
--   * Anyone who can see a client space sees its list (the client, the owner and admins, and
--     members who have that space). Nobody sees another client's list.
--   * The team (members with the space, admins, owner) adds, edits and deletes items.
--   * The client ticks items done (or not done) and writes their own note on an item
--     (client_note). They can't add, edit the rest of, or delete items.
--   * Each item: title, owner (who does it, free text such as "Sanjay" or "Scinth"), due date,
--     done, a "done looks like" line, an optional note from Scinth, an optional link, and the
--     client's own note.
--   * There is no list for the Scinth space itself: the team uses Tasks.

create table if not exists public.client_todos (
  id          text primary key default private.new_id(),
  space       text not null references public.spaces (id) on delete cascade,
  title       text not null check (length(title) between 1 and 300),
  owner       text not null default '' check (length(owner) <= 100),
  due         date,
  done        boolean not null default false,
  done_at     timestamptz,
  done_by     text,
  done_looks  text not null default '' check (length(done_looks) <= 300),
  note        text not null default '' check (length(note) <= 2000),
  client_note text not null default '' check (length(client_note) <= 2000),
  link        text not null default '' check (link = '' or (length(link) <= 2000 and link ~ '^https://[^\s/]+\.[^\s/]+')),
  sort_order  double precision not null default 0,
  created_by  text,
  created_at  timestamptz not null default now(),
  updated_by  text,
  updated_at  timestamptz,
  constraint client_todos_client_space check (space <> 'scinth')
);
create index if not exists client_todos_space_idx on public.client_todos (space);
revoke all on public.client_todos from anon;

-- Who added it and when never change, an item stays in its space, and ticking it records who and when.
create or replace function private.todos_before() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  me text := private.my_email();
begin
  new.title := trim(new.title);
  new.owner := trim(coalesce(new.owner, ''));
  new.done_looks := trim(coalesce(new.done_looks, ''));
  new.note := trim(coalesce(new.note, ''));
  new.link := trim(coalesce(new.link, ''));
  new.client_note := trim(coalesce(new.client_note, ''));
  if tg_op = 'INSERT' then
    new.created_by := coalesce(me, new.created_by);
    new.created_at := now();
    new.updated_by := null;
    new.updated_at := null;
    if new.done then new.done_at := now(); new.done_by := coalesce(me, new.done_by);
    else new.done_at := null; new.done_by := null; end if;
    return new;
  end if;
  -- Clients only tick and write their own note; everything else stays as the team set it.
  if me is not null and not private.is_member()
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
drop trigger if exists todos_before on public.client_todos;
create trigger todos_before before insert or update on public.client_todos
  for each row execute function private.todos_before();

-- History (owner and admins): added, done, reopened, noted (client's note), edited, deleted.
create or replace function private.todos_log() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if pg_trigger_depth() > 1 then return null; end if;   -- e.g. a deleted space taking its list with it
  if tg_op = 'INSERT' then
    perform private.log('added', 'todo', new.id, new.title, new.space);
  elsif tg_op = 'DELETE' then
    perform private.log('deleted', 'todo', old.id, old.title, old.space);
  elsif new.done is distinct from old.done then
    perform private.log(case when new.done then 'completed' else 'reopened' end, 'todo', new.id, new.title, new.space);
  elsif (new.title, new.owner, new.due, new.done_looks, new.note, new.link)
        is distinct from (old.title, old.owner, old.due, old.done_looks, old.note, old.link) then
    perform private.log('edited', 'todo', new.id, new.title, new.space);
  elsif new.client_note is distinct from old.client_note then
    perform private.log('noted', 'todo', new.id, new.title, new.space, left(new.client_note, 200));
  end if;
  return null;
end $$;
drop trigger if exists todos_log on public.client_todos;
create trigger todos_log after insert or update or delete on public.client_todos
  for each row execute function private.todos_log();

alter table public.client_todos enable row level security;
drop policy if exists todos_select on public.client_todos;
create policy todos_select on public.client_todos for select to authenticated
  using (private.can_see(space));
drop policy if exists todos_insert on public.client_todos;
create policy todos_insert on public.client_todos for insert to authenticated
  with check ((select private.is_member()) and private.can_see(space));
drop policy if exists todos_update on public.client_todos;
create policy todos_update on public.client_todos for update to authenticated
  using ((select private.my_rank()) >= 1 and private.can_see(space))
  with check ((select private.my_rank()) >= 1 and private.can_see(space));
-- Clients tick and add notes (the trigger above checks what they change); only the team deletes.
drop policy if exists todos_delete on public.client_todos;
create policy todos_delete on public.client_todos for delete to authenticated
  using ((select private.is_member()) and private.can_see(space));

grant select, insert, update, delete on public.client_todos to authenticated;

-- Live updates: the client and the team see each other's ticks without refreshing.
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'client_todos') then
    alter publication supabase_realtime add table public.client_todos;
  end if;
end $$;
