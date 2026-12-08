import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import crypto from 'node:crypto';

import type { Database, RolMiembro } from '../../../src/lib/database.types';

// Local Supabase defaults (standard deterministic dev keys from `supabase start`).
// Never falls back to `.env` cloud keys so tests cannot touch production data.
export const TEST_SUPABASE_URL = process.env.TEST_SUPABASE_URL ?? 'http://127.0.0.1:54321';
export const TEST_SUPABASE_ANON_KEY =
  process.env.TEST_SUPABASE_ANON_KEY ??
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0';
export const TEST_SUPABASE_SERVICE_ROLE_KEY =
  process.env.TEST_SUPABASE_SERVICE_ROLE_KEY ??
  process.env.SUPABASE_SERVICE_ROLE_KEY ??
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU';

export type TypedClient = SupabaseClient<Database>;

export function createAdminClient(): TypedClient {
  return createClient<Database>(TEST_SUPABASE_URL, TEST_SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

export function createAnonClient(): TypedClient {
  return createClient<Database>(TEST_SUPABASE_URL, TEST_SUPABASE_ANON_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

export type TestUser = {
  id: string;
  email: string;
  password: string;
  client: TypedClient;
};

export async function createTestUser(
  admin: TypedClient,
  prefix = 'user',
): Promise<TestUser> {
  const suffix = crypto.randomBytes(6).toString('hex');
  const email = `${prefix}.${suffix}@test.local`;
  const password = `TestPass!${suffix}`;

  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });

  if (createError || !created.user) {
    throw new Error(`No se pudo crear usuario de test (${email}): ${createError?.message}`);
  }

  const client = createAnonClient();
  const { error: signInError } = await client.auth.signInWithPassword({ email, password });
  if (signInError) {
    throw new Error(`No se pudo autenticar usuario de test (${email}): ${signInError.message}`);
  }

  return {
    id: created.user.id,
    email,
    password,
    client,
  };
}

export async function addKioscoMember(
  admin: TypedClient,
  kioscoId: string,
  userId: string,
  rol: RolMiembro,
): Promise<void> {
  const { error } = await admin
    .from('kiosco_miembros')
    .insert({ kiosco_id: kioscoId, user_id: userId, rol });
  if (error) {
    throw new Error(`No se pudo agregar miembro ${rol}: ${error.message}`);
  }
}

export async function cleanupTestResources(
  admin: TypedClient,
  options: { kioscoIds?: string[]; userIds?: string[] },
): Promise<void> {
  for (const kioscoId of options.kioscoIds ?? []) {
    await admin.from('kioscos').delete().eq('id', kioscoId);
  }
  for (const userId of options.userIds ?? []) {
    await admin.auth.admin.deleteUser(userId);
  }
}
