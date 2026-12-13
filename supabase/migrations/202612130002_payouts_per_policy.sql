alter table public.client_payouts
  add column if not exists policy_id uuid references public.policies(id) on delete cascade;

alter table public.client_payouts
  drop constraint if exists client_payouts_client_year_unique;

update public.client_payouts payout
set policy_id = p.id
from public.policies p
where payout.policy_id is null
  and payout.client_id = p.client_id
  and (
    select count(*)
    from public.policies candidate
    where candidate.client_id = payout.client_id
  ) = 1;

create unique index if not exists client_payouts_policy_year_unique
  on public.client_payouts (policy_id, payout_year)
  where policy_id is not null;

drop policy if exists "Members can create client payouts" on public.client_payouts;
create policy "Members can create client payouts"
on public.client_payouts for insert to authenticated
with check (
  (select public.is_workspace_member(workspace_id))
  and created_by = (select auth.uid())
  and exists (
    select 1
    from public.policies p
    where p.id = policy_id
      and p.client_id = client_payouts.client_id
      and p.workspace_id = client_payouts.workspace_id
  )
);

drop policy if exists "Members can update client payouts" on public.client_payouts;
create policy "Members can update client payouts"
on public.client_payouts for update to authenticated
using ((select public.is_workspace_member(workspace_id)))
with check (
  (select public.is_workspace_member(workspace_id))
  and exists (
    select 1
    from public.policies p
    where p.id = policy_id
      and p.client_id = client_payouts.client_id
      and p.workspace_id = client_payouts.workspace_id
  )
);

grant insert (workspace_id, client_id, policy_id, payout_year, amount, paid_on, notes)
  on public.client_payouts to authenticated;
grant update (client_id, policy_id, payout_year, amount, paid_on, notes)
  on public.client_payouts to authenticated;
