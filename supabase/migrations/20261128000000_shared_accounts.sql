-- Creating a shared identity never grants FID membership.
drop trigger if exists on_auth_user_enforce_invitation on auth.users;
drop trigger if exists on_auth_user_created_profile on auth.users;

create or replace function public.hook_before_user_created(event jsonb)
returns jsonb language sql stable set search_path = ''
as $$ select '{}'::jsonb $$;

create function public.claim_fid_membership(p_code text default null)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  account auth.users;
  invitation public.invitations;
  cohort public.cohorts;
  enrollment_status text;
begin
  select * into account from auth.users
   where id = auth.uid() and email_confirmed_at is not null and email is not null
   for update;
  if not found then return 'verification_required'; end if;

  select status into enrollment_status from public.profiles where id = account.id;
  if found then return enrollment_status; end if;

  select * into invitation from public.invitations where email = lower(trim(account.email));
  if found then
    insert into public.profiles
      (id, email, church, cohort, given_name, family_name, mother_tongue, other_languages)
    values (account.id, lower(trim(account.email)), invitation.church, invitation.cohort,
      invitation.given_name, invitation.family_name, invitation.mother_tongue, invitation.other_languages);
    return 'active';
  end if;

  select * into cohort from public.cohorts
   where join_code = coalesce(nullif(trim(p_code), ''), account.raw_user_meta_data ->> 'join_code');
  if not found then return 'invitation_required'; end if;

  enrollment_status := case when cohort.join_requires_approval then 'pending' else 'active' end;
  insert into public.profiles
    (id, email, church, cohort, given_name, family_name, mother_tongue, other_languages, status)
  values (account.id, lower(trim(account.email)), cohort.church, cohort.id,
    nullif(trim(account.raw_user_meta_data ->> 'given_name'), ''),
    nullif(trim(account.raw_user_meta_data ->> 'family_name'), ''),
    nullif(trim(account.raw_user_meta_data ->> 'mother_tongue'), ''),
    nullif(trim(account.raw_user_meta_data ->> 'other_languages'), ''),
    enrollment_status);
  if enrollment_status = 'active' then
    insert into public.invitations (email, church, cohort)
    values (lower(trim(account.email)), cohort.church, cohort.id)
    on conflict (email) do nothing;
  end if;
  return enrollment_status;
end;
$$;

revoke execute on function public.claim_fid_membership(text) from public, anon;
grant execute on function public.claim_fid_membership(text) to authenticated;

-- Shared registration must not confer administrative access before verification.
create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from auth.users u join public.admins a on a.email = lower(u.email)
    where u.id = auth.uid() and u.email_confirmed_at is not null
  );
$$;

create or replace function public.my_admin_church()
returns text language sql stable security definer set search_path = ''
as $$
  select ca.church from public.church_admins ca
  join auth.users u on lower(u.email) = ca.email
  where u.id = auth.uid() and u.email_confirmed_at is not null;
$$;

create or replace function public.decline_join_request(p_user uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  member public.profiles;
begin
  perform 1 from auth.users where id = p_user for update;
  select * into member from public.profiles where id = p_user and status = 'pending' for update;
  if not found then raise exception 'No such request.'; end if;
  if not public.can_manage_church(member.church) then
    raise exception 'Admins only.' using errcode = 'insufficient_privilege';
  end if;
  delete from public.profiles where id = p_user;
  -- The same submitted code must not recreate a declined request on next sign-in.
  update auth.users set raw_user_meta_data = raw_user_meta_data - 'join_code' where id = p_user;
end;
$$;

create or replace function public.admin_remove_person(p_email text)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  e text := lower(trim(p_email));
  target uuid;
  removed text := 'none';
begin
  if not public.is_admin() then
    raise exception 'Admins only.' using errcode = 'insufficient_privilege';
  end if;
  if exists (select 1 from public.admins where email = e) then
    raise exception 'That person is an admin. Remove their admin rights first.'
      using errcode = 'insufficient_privilege';
  end if;

  select id into target from auth.users where lower(email) = e for update;
  delete from public.church_admins where email = e;
  delete from public.profiles where id = target;
  if found then
    removed := 'account';
    delete from public.notes where user_id = target;
    delete from public.progress where user_id = target;
  end if;
  update auth.users set raw_user_meta_data = raw_user_meta_data - 'join_code' where id = target;
  delete from public.invitations where email = e;
  if found and removed = 'none' then removed := 'invitation'; end if;
  return removed;
end;
$$;
