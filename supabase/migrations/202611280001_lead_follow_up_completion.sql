alter table public.leads
  add column if not exists follow_up_completed boolean not null default false;

grant update (follow_up_completed)
  on public.leads to authenticated;
