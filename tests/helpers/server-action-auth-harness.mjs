import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const code = ts.transpileModule(readFileSync('lib/server-action-auth.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

// Execute the real authorization policy; replace only cookies and Auth I/O.
export function loadServerActionAuth({
  cookies = async () => ({ get: name => name === 'tm-auth-token' ? { value: 'fixture-session-token' } : undefined }),
  getUser = async () => ({ data: { user: { id: 'fixture-user', role: 'authenticated', is_anonymous: false } }, error: null }),
  env = { NEXT_PUBLIC_SUPABASE_URL: 'https://auth.example.test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'public-test-key' },
  createClient = (_url, key) => {
    assert.equal(key, 'public-test-key');
    return { auth: { getUser } };
  },
  fetch = () => { throw Error('Unexpected network request'); },
  abortSignal = AbortSignal,
} = {}) {
  const mod = { exports: {} };
  vm.runInNewContext(code, {
    module: mod, exports: mod.exports, process: { env }, fetch, AbortSignal: abortSignal, Error,
    require(name) {
      if (name === 'server-only') return {};
      if (name === 'next/headers') return { cookies };
      if (name === '@supabase/supabase-js') return { createClient };
      throw Error(`Unexpected authorization dependency: ${name}`);
    },
  });
  return mod.exports;
}
