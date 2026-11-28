alter table public.leads
  add column if not exists stage text not null default 'new'
    check (stage in ('new', 'contacted', 'qualified', 'quote_sent', 'application', 'documents_pending', 'won', 'lost')),
  add column if not exists last_contacted_at timestamptz,
  add column if not exists converted_client_id uuid references public.clients(id) on delete set null;

grant update (stage, last_contacted_at, converted_client_id)
  on public.leads to authenticated;

create or replace function public.convert_lead_to_client(p_lead_id uuid)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  lead_record public.leads%rowtype;
  new_client_id uuid;
  converted_policy_type text;
begin
  select *
  into lead_record
  from public.leads
  where id = p_lead_id
  for update;

  if not found then
    raise exception 'Lead not found or access denied';
  end if;

  if lead_record.converted_client_id is not null then
    return lead_record.converted_client_id;
  end if;

  converted_policy_type := case lead_record.insurance_type
    when 'Health' then 'Health insurance'
    when 'Term' then 'Life insurance'
    when 'Travel' then 'Travel insurance'
    else 'Other'
  end;

  new_client_id := public.save_client_with_policy(
    lead_record.workspace_id,
    null,
    lead_record.full_name,
    lead_record.email,
    lead_record.phone,
    lead_record.source,
    lead_record.notes,
    converted_policy_type,
    lead_record.insurer,
    lead_record.policy_name,
    lead_record.application_type,
    null,
    'pending',
    null,
    null,
    null,
    null
  );

  update public.leads
  set stage = 'won',
      converted_client_id = new_client_id,
      follow_up_completed = true
  where id = p_lead_id;

  return new_client_id;
end;
$$;

revoke all on function public.convert_lead_to_client(uuid) from public, anon;
grant execute on function public.convert_lead_to_client(uuid) to authenticated;

create table if not exists public.push_subscriptions (
  endpoint text primary key,
  workspace_id uuid not null,
  user_id uuid not null,
  subscription jsonb not null check (jsonb_typeof(subscription) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint push_subscriptions_member_fkey
    foreign key (workspace_id, user_id)
    references public.workspace_members(workspace_id, user_id)
    on delete cascade
);

create index if not exists push_subscriptions_workspace_idx
  on public.push_subscriptions (workspace_id);

alter table public.push_subscriptions enable row level security;

drop policy if exists "Members can manage their own push subscriptions" on public.push_subscriptions;
create policy "Members can manage their own push subscriptions"
on public.push_subscriptions for all to authenticated
using (
  user_id = (select auth.uid())
  and (select public.is_workspace_member(workspace_id))
)
with check (
  user_id = (select auth.uid())
  and (select public.is_workspace_member(workspace_id))
);

revoke all on public.push_subscriptions from anon, authenticated;
grant select, delete on public.push_subscriptions to authenticated;
grant insert (endpoint, workspace_id, user_id, subscription)
  on public.push_subscriptions to authenticated;
grant update (endpoint, workspace_id, user_id, subscription)
  on public.push_subscriptions to authenticated;

drop trigger if exists push_subscriptions_set_updated_at on public.push_subscriptions;
create trigger push_subscriptions_set_updated_at
before update on public.push_subscriptions
for each row execute function public.set_updated_at();
