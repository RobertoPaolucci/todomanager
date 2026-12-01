import "server-only";

import { createClient, type User } from "@supabase/supabase-js";
import { cookies } from "next/headers";

type AuthorizationCode = "AUTH_REQUIRED" | "FORBIDDEN" | "AUTH_UNAVAILABLE";
type AuthorizationFailure = { code: AuthorizationCode; error: string };
type AuthorizationResult = { user: User } | AuthorizationFailure;

const messages: Record<AuthorizationCode, string> = {
  AUTH_REQUIRED: "Sessione non valida o scaduta. Accedi nuovamente al gestionale.",
  FORBIDDEN: "Account non autorizzato a eseguire questa operazione.",
  AUTH_UNAVAILABLE: "Verifica della sessione temporaneamente non disponibile. Riprova tra poco.",
};

function failure(code: AuthorizationCode): AuthorizationFailure {
  return { code, error: messages[code] };
}

/** Shared operational access, identical to the verified-session rule in proxy.ts.
 * Basic Auth, form fields and editable user_metadata never authorize Todo Manager.
 * Verify each invocation; do not cache authorization across requests or users.
 */
export async function authorizeServerAction(): Promise<AuthorizationResult> {
  try {
    const token = (await cookies()).get("tm-auth-token")?.value;
    if (!token) return failure("AUTH_REQUIRED");

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !anonKey) return failure("AUTH_UNAVAILABLE");

    // Authentication itself needs no service_role credentials or database access.
    const client = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: {
        fetch: (input, init) => fetch(input, {
          ...init,
          cache: "no-store",
          signal: AbortSignal.timeout(10_000),
        }),
      },
    });
    const { data, error } = await client.auth.getUser(token);
    if (error) {
      if (error.status === 401 ||
          ["bad_jwt", "session_not_found", "session_expired", "user_not_found"].includes(error.code ?? "")) {
        return failure("AUTH_REQUIRED");
      }
      if (error.status === 403) return failure("FORBIDDEN");
      return failure("AUTH_UNAVAILABLE");
    }
    const user = data?.user;
    if (!user?.id) return failure("AUTH_REQUIRED");
    if (user.role !== "authenticated" || user.is_anonymous === true) {
      return failure("FORBIDDEN");
    }
    return { user };
  } catch {
    // Network failures/timeouts must never permit a write or expose credentials.
    return failure("AUTH_UNAVAILABLE");
  }
}

export class ServerActionAuthorizationError extends Error {
  readonly code: AuthorizationCode;

  constructor(result: AuthorizationFailure) {
    super(result.error);
    this.name = "ServerActionAuthorizationError";
    this.code = result.code;
  }
}

/** For form actions and callers whose existing error contract is an exception. */
export async function requireServerActionUser(): Promise<User> {
  const result = await authorizeServerAction();
  if ("error" in result) throw new ServerActionAuthorizationError(result);
  return result.user;
}
