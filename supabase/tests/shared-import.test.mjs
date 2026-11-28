import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const file = new URL('../scripts/import-shared-users.sql', import.meta.url);
const imports = readFileSync(file, 'utf8').replace(/^\\set .*$/m, '');
const db = new PGlite();
try {
  await db.exec(`
    create schema auth;
    create schema lts_private;
    create table auth.users (
      id uuid primary key, email text unique, instance_id uuid, aud text, role text,
      encrypted_password text, email_confirmed_at timestamptz, raw_app_meta_data jsonb,
      raw_user_meta_data jsonb, created_at timestamptz, updated_at timestamptz,
      confirmation_token text, recovery_token text, email_change_token_new text, email_change text
    );
    create table auth.identities (
      id uuid primary key, user_id uuid references auth.users, provider text, provider_id text,
      identity_data jsonb, created_at timestamptz, updated_at timestamptz, unique (provider, provider_id)
    );
    create table lts_private.app_users (
      user_id text primary key, google_subject text, email text, display_name text, created_at text
    );
    create table lts_private.password_credentials (
      user_id text primary key references lts_private.app_users, password_hash text
    );
    insert into auth.users (id, email, email_confirmed_at)
      values ('00000000-0000-0000-0000-000000000001', 'existing@example.test', now());
    insert into auth.identities (id, user_id, provider, provider_id)
      values (gen_random_uuid(), '00000000-0000-0000-0000-000000000001', 'google', 'google-existing');
    insert into lts_private.app_users values
      ('lts-existing', 'google-existing', 'existing@example.test', 'Existing', now()::text),
      ('lts-password', 'local:lts-password', 'password@example.test', 'Password', now()::text),
      ('lts-google', 'google-new', 'google@example.test', 'Google', now()::text),
      ('lts-collision', 'google-other', 'existing@example.test', 'Other', now()::text);
    insert into lts_private.password_credentials values ('lts-password', '$argon2id$synthetic-fixture');
  `);

  await assert.rejects(db.exec(imports), /need manual review/);
  await db.exec('rollback');
  assert.equal((await db.query('select count(*)::int as count from auth.users')).rows[0].count, 1);
  await db.exec("delete from lts_private.app_users where user_id = 'lts-collision'");
  await db.exec(imports);
  await db.exec(imports);

  const { rows } = await db.query(`
    select m.user_id, m.auth_id, u.email_confirmed_at is not null as verified,
           i.provider, i.provider_id, u.encrypted_password = '$argon2id$synthetic-fixture' as kept_hash
    from lts_private.shared_user_ids m join auth.users u on m.auth_id = u.id::text
    join auth.identities i on i.user_id = u.id order by m.user_id
  `);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].auth_id, '00000000-0000-0000-0000-000000000001');
  assert.equal(rows[1].provider_id, 'google-new');
  assert.equal(rows[1].verified, true);
  assert.equal(rows[2].provider, 'email');
  assert.equal(rows[2].kept_hash, true);
  assert.equal(rows[2].verified, false);
  console.log('Shared import preserves IDs and hashes, rejects collisions, and reruns safely.');
} finally {
  await db.close();
}
