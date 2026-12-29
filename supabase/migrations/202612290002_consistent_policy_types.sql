alter table public.leads
  drop constraint if exists leads_insurance_type_allowed;

alter table public.leads
  add constraint leads_insurance_type_allowed
    check (insurance_type in (
      'Life insurance',
      'Health insurance',
      'Auto insurance',
      'Critical',
      'ULIP',
      'Other',
      'Health',
      'Term',
      'Travel'
    ));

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
    when 'Travel' then 'Other'
    else lead_record.insurance_type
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
