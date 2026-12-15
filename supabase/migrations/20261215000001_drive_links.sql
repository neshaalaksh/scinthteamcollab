-- Links in Drive: clients and the team add a link (a Google Doc, Sheet, Slides, or any web page)
-- next to the files they upload, in the same space and folders.
--
--   * drive_files.source: 'upload' (a file the "drive" function put in Google Drive) or 'link'
--     (just a link someone added; Teamspace never opens, moves or deletes what it points to).
--   * Rows added straight from the website are always links. Only the "drive" function (with the
--     server's own key) can add an 'upload' row, so nobody can make a row that points at some other
--     file in Google Drive and then have the function delete or move it.
--   * A link's type (Doc, Sheet, Slides, Form, other) is worked out here from its address.
--   * Who sees and changes a link is the same as for files: anyone who can see the space sees it
--     and adds links; the person who added it, the owner and admins rename, move and remove it.

alter table public.drive_files add column if not exists source text not null default 'upload';
alter table public.drive_files drop constraint if exists drive_files_source_check;
alter table public.drive_files add constraint drive_files_source_check check (source in ('upload', 'link'));

-- Uploads stay in Google Drive; a link may point anywhere on the web (https only).
alter table public.drive_files drop constraint if exists drive_files_url_check;
alter table public.drive_files add constraint drive_files_url_check check (
  length(url) <= 2000
  and (url ~ '^https://(drive|docs)\.google\.com/' or (source = 'link' and url ~ '^https://[^\s/]+\.[^\s/]+'))
);

-- What a link is, from its address.
create or replace function private.link_mime(p_url text) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_url ~ '^https://docs\.google\.com/document/' then 'application/vnd.google-apps.document'
    when p_url ~ '^https://docs\.google\.com/spreadsheets/' then 'application/vnd.google-apps.spreadsheet'
    when p_url ~ '^https://docs\.google\.com/presentation/' then 'application/vnd.google-apps.presentation'
    when p_url ~ '^https://docs\.google\.com/forms/' then 'application/vnd.google-apps.form'
    when p_url ~ '^https://drive\.google\.com/drive/(u/\d+/)?folders/' then 'application/vnd.google-apps.folder'
    else 'text/x-uri'
  end
$$;

-- The Google file ID in a link, if it has one (else the link itself, so drive_id is never empty).
create or replace function private.link_id(p_url text) returns text
language sql immutable set search_path = '' as $$
  select coalesce(substring(p_url from '/d/(?:e/)?([A-Za-z0-9_-]{10,})'),
                  substring(p_url from '/folders/([A-Za-z0-9_-]{10,})'),
                  left(p_url, 500))
$$;

-- Who added it, when, and where the file lives in Drive never change after it is added.
create or replace function private.drive_before() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  server boolean := coalesce(auth.jwt() ->> 'role', '') = 'service_role';
begin
  new.name := trim(new.name);
  new.folder := trim(coalesce(new.folder, ''));
  if tg_op = 'INSERT' then
    -- Only the "drive" function (signed in with the server key) adds uploads; it says who uploaded.
    if server then
      new.source := coalesce(new.source, 'upload');
    else
      new.source := 'link';
      new.uploaded_by := coalesce(private.my_email(), new.uploaded_by);
    end if;
    if new.source = 'link' then
      new.url := trim(new.url);
      new.mime := private.link_mime(new.url);
      new.drive_id := private.link_id(new.url);
      new.size := 0;
      new.drive_folder := null;
    end if;
    new.uploaded_at := now();
    new.updated_at := null;
    new.updated_by := null;
    return new;
  end if;
  new.source := old.source;
  new.drive_id := old.drive_id;
  new.url := old.url;
  new.mime := old.mime;
  new.size := old.size;
  new.uploaded_by := old.uploaded_by;
  new.uploaded_at := old.uploaded_at;
  if new.source = 'link' then
    new.drive_folder := null;   -- a link isn't in our Google Drive folder, so there is nothing to sort
  elsif (new.space, new.folder) is distinct from (old.space, old.folder)
     and new.drive_folder is not distinct from old.drive_folder then
    -- Moved without saying where it now is in Drive (e.g. its space was deleted): sort it again later.
    new.drive_folder := null;
  end if;
  if (new.name, new.space, new.folder) is distinct from (old.name, old.space, old.folder) then
    new.updated_at := now();
    new.updated_by := coalesce(private.my_email(), old.updated_by);
  else
    new.updated_at := old.updated_at;
    new.updated_by := old.updated_by;
  end if;
  return new;
end $$;

-- History: "added a link" for links, and the uploader's name (not "system") for uploads the
-- function adds with the server key.
create or replace function private.drive_log() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  place text;
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if tg_op = 'INSERT' then
    perform private.log(case new.source when 'link' then 'added' else 'uploaded' end,
                        case new.source when 'link' then 'link' else 'file' end,
                        new.id, new.name, new.space, null, new.uploaded_by);
  elsif tg_op = 'DELETE' then
    perform private.log(case old.source when 'link' then 'removed' else 'deleted' end,
                        case old.source when 'link' then 'link' else 'file' end, old.id, old.name, old.space);
  else
    if new.name is distinct from old.name then
      perform private.log('renamed', 'file', new.id, new.name, new.space, old.name);
    end if;
    if (new.space, new.folder) is distinct from (old.space, old.folder) then
      select s.name into place from public.spaces s where s.id = new.space;
      place := coalesce(place, new.space) || case when new.folder <> '' then ' / ' || new.folder else '' end;
      perform private.log('moved', 'file', new.id, new.name, new.space, place);
    end if;
  end if;
  return null;
end $$;

-- Links never wait to be sorted into a Google Drive folder.
drop index if exists public.drive_files_unsorted_idx;
create index if not exists drive_files_unsorted_idx on public.drive_files (id) where drive_folder is null and source = 'upload';
