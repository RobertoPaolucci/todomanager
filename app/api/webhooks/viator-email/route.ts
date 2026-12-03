import { matchesWebhookSecret, webhookDiagnostic } from "@/lib/webhook-security";
import { archiveAndClassifyViatorEmail, validateViatorEmailPayload } from "@/lib/viator-email-imports";

export const runtime = "nodejs";
const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;

function json(body: unknown, status: number, stage: string, code?: string) {
  webhookDiagnostic("viator-email", stage, status, { code: code ?? null });
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...(status === 503 ? { "Retry-After": "30" } : {}) } });
}

export async function POST(request: Request) {
  const secret = process.env.VIATOR_EMAIL_WEBHOOK_SECRET;
  if (!secret?.trim()) return json({ error: "webhook_not_configured" }, 503, "authentication", "webhook_not_configured");
  // /api bypasses application login: authentication is enforced here.
  if (!matchesWebhookSecret(request.headers.get("authorization"), `Bearer ${secret}`)) {
    return json({ error: "unauthorized" }, 401, "authentication", "unauthorized");
  }
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) return json({ error: "expected_json" }, 415, "payload", "expected_json");
  const reader = request.body?.getReader();
  if (!reader) return json({ error: "invalid_payload" }, 400, "payload", "invalid_payload");
  let payload: unknown;
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_PAYLOAD_BYTES) {
        await reader.cancel();
        return json({ error: "payload_too_large" }, 413, "payload", "payload_too_large");
      }
      chunks.push(part.value);
    }
    payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return json({ error: "invalid_json" }, 400, "payload", "invalid_json");
  } finally {
    reader.releaseLock();
  }
  if (!validateViatorEmailPayload(payload)) return json({ error: "invalid_payload", required: "non_empty_body" }, 400, "payload", "invalid_payload");
  webhookDiagnostic("viator-email", "received", 200);
  try {
    const { supabaseServer } = await import("@/lib/supabase-server");
    const { http_status, ...result } = await archiveAndClassifyViatorEmail(
      supabaseServer, payload, process.env.VIATOR_EMAIL_PROCESS_BOOKINGS === "true",
    );
    const action = "action" in result && (
      result.action === "create_booking" || result.action === "cancel_booking" ||
      result.action === "reconcile_google_booking"
    ) ? result.action : null;
    webhookDiagnostic("viator-email", "archive_result", http_status, {
      import_id: Number.isSafeInteger(result.import_id) ? result.import_id : null,
      duplicate: result.duplicate,
      action,
    });
    return json(result, http_status, "archive_and_classify");
  } catch {
    return json({ error: "email_archive_unavailable", retryable: true, booking_writes_enabled: false }, 503, "archive_and_classify", "email_archive_unavailable");
  }
}
