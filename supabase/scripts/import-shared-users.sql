-- Run in isolated PostgreSQL after restoring the LTS user store into lts_private.
-- Conflicts roll the transaction back. Resolve them with ownership proof and
-- pre-populate shared_user_ids before rerunning. Never merge on email alone.
\set ON_ERROR_STOP on
begin;

create table if not exists lts_private.shared_user_ids (
  auth_id text primary key,
  user_id text not null unique references lts_private.app_users(user_id) on delete cascade
);

-- A matching Google subject is stronger than a matching email.
insert into lts_private.shared_user_ids(auth_id, user_id)
select i.user_id::text, l.user_id
from lts_private.app_users l
join auth.identities i on i.provider = 'google' and i.provider_id = l.google_subject
join auth.users u on u.id = i.user_id and lower(u.email) = lower(l.email)
where u.email_confirmed_at is not null
on conflict do nothing;

create temporary table accounts_to_import on commit drop as
select l.*, c.password_hash, gen_random_uuid() as auth_id
from lts_private.app_users l
left join lts_private.password_credentials c using (user_id)
where not exists (select 1 from lts_private.shared_user_ids m where m.user_id = l.user_id);

do $$
declare conflicts integer;
begin
  select count(*) into conflicts from accounts_to_import a
  where exists (select 1 from auth.users u where lower(u.email) = lower(a.email))
     or exists (select 1 from auth.identities i where i.provider = 'google' and i.provider_id = a.google_subject)
     or (a.google_subject like 'local:%' and coalesce(a.password_hash, '') not like '$argon2id$%')
     or (a.google_subject not like 'local:%' and a.password_hash is not null);
  if conflicts > 0 then
    raise exception '% LTS account(s) need manual review before import.', conflicts;
  end if;
end $$;

insert into auth.users
  (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data,
   raw_user_meta_data, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
select '00000000-0000-0000-0000-000000000000', auth_id, 'authenticated', 'authenticated', lower(email),
  coalesce(password_hash, ''),
  case when google_subject not like 'local:%' then created_at::timestamptz end,
  jsonb_build_object('provider', provider, 'providers', jsonb_build_array(provider)),
  jsonb_build_object('full_name', display_name), created_at::timestamptz, now(), '', '', '', ''
from accounts_to_import
cross join lateral (select case when google_subject like 'local:%' then 'email' else 'google' end as provider) p;

insert into auth.identities (id, user_id, provider, provider_id, identity_data, created_at, updated_at)
select gen_random_uuid(), auth_id, provider, subject,
  jsonb_build_object('sub', subject, 'email', lower(email), 'email_verified', provider = 'google'),
  created_at::timestamptz, now()
from accounts_to_import
cross join lateral (
  select case when google_subject like 'local:%' then 'email' else 'google' end as provider,
         case when google_subject like 'local:%' then auth_id::text else google_subject end as subject
) p;

insert into lts_private.shared_user_ids(auth_id, user_id)
select auth_id::text, user_id from accounts_to_import;

select count(*) as imported_lts_accounts from accounts_to_import;
commit;
