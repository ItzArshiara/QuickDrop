alter table public.items
  add column if not exists folder_path text not null default '',
  add column if not exists content_hash text,
  add column if not exists deleted_at timestamptz,
  add column if not exists purge_at timestamptz;

create index if not exists items_user_folder_created_idx
  on public.items (user_id, folder_path, created_at desc)
  where deleted_at is null;
create index if not exists items_user_hash_idx
  on public.items (user_id, content_hash)
  where content_hash is not null and deleted_at is null;
create index if not exists items_trash_purge_idx
  on public.items (purge_at)
  where deleted_at is not null;

create table if not exists public.quickdrop_folders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  parent_path text not null default '',
  path text not null,
  created_at timestamptz not null default now(),
  unique (user_id, path)
);
create index if not exists quickdrop_folders_user_idx
  on public.quickdrop_folders (user_id, parent_path, name);

create table if not exists public.quickdrop_activity (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id uuid,
  action text not null,
  item_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists quickdrop_activity_user_created_idx
  on public.quickdrop_activity (user_id, created_at desc);

create table if not exists public.quickdrop_shares (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  item_id uuid not null references public.items(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  access_count bigint not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists quickdrop_shares_user_created_idx
  on public.quickdrop_shares (user_id, created_at desc);

create table if not exists public.quickdrop_email_approvals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id uuid not null references public.quickdrop_devices(id) on delete cascade,
  token_hash text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists quickdrop_email_approvals_lookup_idx
  on public.quickdrop_email_approvals (id, user_id, device_id, expires_at)
  where used_at is null;

alter table public.quickdrop_folders enable row level security;
alter table public.quickdrop_activity enable row level security;
alter table public.quickdrop_shares enable row level security;
alter table public.quickdrop_email_approvals enable row level security;

drop policy if exists "deny browser role direct folders access" on public.quickdrop_folders;
create policy "deny browser role direct folders access" on public.quickdrop_folders
  for all to anon, authenticated using (false) with check (false);
drop policy if exists "deny browser role direct activity access" on public.quickdrop_activity;
create policy "deny browser role direct activity access" on public.quickdrop_activity
  for all to anon, authenticated using (false) with check (false);
drop policy if exists "deny browser role direct shares access" on public.quickdrop_shares;
create policy "deny browser role direct shares access" on public.quickdrop_shares
  for all to anon, authenticated using (false) with check (false);
drop policy if exists "deny browser role direct email approvals access" on public.quickdrop_email_approvals;
create policy "deny browser role direct email approvals access" on public.quickdrop_email_approvals
  for all to anon, authenticated using (false) with check (false);

revoke all on public.quickdrop_folders, public.quickdrop_activity, public.quickdrop_shares, public.quickdrop_email_approvals from anon, authenticated;
grant all on public.quickdrop_folders, public.quickdrop_activity, public.quickdrop_shares, public.quickdrop_email_approvals to service_role;
grant select, insert, update, delete on public.items to service_role;
