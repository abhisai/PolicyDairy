create table if not exists public.client_payouts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  client_id uuid not null,
  payout_year integer not null check (payout_year between 1900 and 9999),
  amount numeric(14, 2) not null check (amount > 0),
  paid_on date not null,
  notes text check (notes is null or char_length(notes) <= 4000),
  created_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint client_payouts_client_workspace_fkey
    foreign key (client_id, workspace_id)
    references public.clients(id, workspace_id)
    on delete cascade,
  constraint client_payouts_client_year_unique unique (client_id, payout_year)
);

create index if not exists client_payouts_workspace_year_idx
  on public.client_payouts (workspace_id, payout_year desc);

drop trigger if exists client_payouts_set_updated_at on public.client_payouts;
create trigger client_payouts_set_updated_at
before update on public.client_payouts
for each row execute function public.set_updated_at();

alter table public.client_payouts enable row level security;

drop policy if exists "Members can read client payouts" on public.client_payouts;
create policy "Members can read client payouts"
on public.client_payouts for select to authenticated
using ((select public.is_workspace_member(workspace_id)));

drop policy if exists "Members can create client payouts" on public.client_payouts;
create policy "Members can create client payouts"
on public.client_payouts for insert to authenticated
with check (
  (select public.is_workspace_member(workspace_id))
  and created_by = (select auth.uid())
  and exists (
    select 1 from public.clients c
    where c.id = client_id and c.workspace_id = client_payouts.workspace_id
  )
);

drop policy if exists "Members can update client payouts" on public.client_payouts;
create policy "Members can update client payouts"
on public.client_payouts for update to authenticated
using ((select public.is_workspace_member(workspace_id)))
with check (
  (select public.is_workspace_member(workspace_id))
  and exists (
    select 1 from public.clients c
    where c.id = client_id and c.workspace_id = client_payouts.workspace_id
  )
);

drop policy if exists "Owners can delete client payouts" on public.client_payouts;
create policy "Owners can delete client payouts"
on public.client_payouts for delete to authenticated
using ((select public.is_workspace_owner(workspace_id)));

revoke all on public.client_payouts from anon, authenticated;
grant select, delete on public.client_payouts to authenticated;
grant insert (workspace_id, client_id, payout_year, amount, paid_on, notes)
  on public.client_payouts to authenticated;
grant update (client_id, payout_year, amount, paid_on, notes)
  on public.client_payouts to authenticated;
