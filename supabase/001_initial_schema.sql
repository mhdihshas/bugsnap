-- ============================================
-- BugSnap Initial Schema + RLS Policies
-- ============================================

create or replace function public.handle_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 120),
  base_url text not null,
  api_key_hash text not null unique,
  api_key_prefix text not null,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index idx_projects_owner_id on public.projects(owner_id);

create trigger set_projects_updated_at
  before update on public.projects
  for each row execute function public.handle_updated_at();

create table public.bugs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  title text not null check (char_length(trim(title)) between 1 and 200),
  description text not null default '',
  page_url text not null,
  screenshot_key text,
  console_logs jsonb not null default '[]'::jsonb,
  network_logs jsonb not null default '[]'::jsonb,
  device_info jsonb not null default '{}'::jsonb,
  ai_summary text,
  repro_steps jsonb not null default '[]'::jsonb,
  expected_result text,
  actual_result text,
  suspected_layer text check (suspected_layer in ('ui', 'api', 'network', 'auth', 'other')),
  severity text not null default 'medium' check (severity in ('low', 'medium', 'high', 'critical')),
  status text not null default 'open' check (status in ('open', 'in_progress', 'resolved', 'ignored')),
  source text not null default 'extension' check (source in ('extension', 'playwright')),
  share_token text unique,
  external_provider text check (external_provider in ('github', 'jira')),
  external_issue_key text,
  external_issue_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index idx_bugs_project_created on public.bugs(project_id, created_at desc);
create index idx_bugs_project_status_severity on public.bugs(project_id, status, severity);

create trigger set_bugs_updated_at
  before update on public.bugs
  for each row execute function public.handle_updated_at();

create table public.integrations (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  provider text not null check (provider in ('github', 'jira')),
  config_json jsonb not null default '{}'::jsonb,
  encrypted_token text not null,
  token_iv text not null,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, provider)
);

create trigger set_integrations_updated_at
  before update on public.integrations
  for each row execute function public.handle_updated_at();

create table public.test_runs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  status text not null default 'running' check (status in ('running', 'passed', 'failed', 'error')),
  summary_json jsonb not null default '{}'::jsonb,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);

create index idx_test_runs_project_started on public.test_runs(project_id, started_at desc);

alter table public.projects enable row level security;
alter table public.bugs enable row level security;
alter table public.integrations enable row level security;
alter table public.test_runs enable row level security;

create policy "projects_select_own" on public.projects
  for select to authenticated
  using ((select auth.uid()) = owner_id);

create policy "projects_insert_own" on public.projects
  for insert to authenticated
  with check ((select auth.uid()) = owner_id);

create policy "projects_update_own" on public.projects
  for update to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

create policy "projects_delete_own" on public.projects
  for delete to authenticated
  using ((select auth.uid()) = owner_id);

create policy "bugs_select_own" on public.bugs
  for select to authenticated
  using (
    exists (
      select 1 from public.projects p
      where p.id = bugs.project_id and p.owner_id = (select auth.uid())
    )
  );

create policy "bugs_insert_own" on public.bugs
  for insert to authenticated
  with check (
    exists (
      select 1 from public.projects p
      where p.id = bugs.project_id and p.owner_id = (select auth.uid())
    )
  );

create policy "bugs_update_own" on public.bugs
  for update to authenticated
  using (
    exists (
      select 1 from public.projects p
      where p.id = bugs.project_id and p.owner_id = (select auth.uid())
    )
  )
  with check (
    exists (
      select 1 from public.projects p
      where p.id = bugs.project_id and p.owner_id = (select auth.uid())
    )
  );

create policy "bugs_delete_own" on public.bugs
  for delete to authenticated
  using (
    exists (
      select 1 from public.projects p
      where p.id = bugs.project_id and p.owner_id = (select auth.uid())
    )
  );

-- integrations: intentionally no client policies (service_role via Worker API only)

create policy "test_runs_select_own" on public.test_runs
  for select to authenticated
  using (
    exists (
      select 1 from public.projects p
      where p.id = test_runs.project_id and p.owner_id = (select auth.uid())
    )
  );

create policy "test_runs_delete_own" on public.test_runs
  for delete to authenticated
  using (
    exists (
      select 1 from public.projects p
      where p.id = test_runs.project_id and p.owner_id = (select auth.uid())
    )
  );
