// Persist only the opaque operation key and a fingerprint of the form in this tab.
export async function beginSupplierPaymentIntent(formData: FormData, scope: string) {
  const fields = [...formData.entries()]
    .filter(([name]) => !name.startsWith("$ACTION_") && name !== "supplier_operation_id" && name !== "save_correlation_id")
    .sort(([a], [b]) => a.localeCompare(b));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([scope, fields])));
  const storageKey = "tm-supplier-operation:" + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  let id = crypto.randomUUID();
  try {
    const storage = window.sessionStorage;
    id = (storage.getItem(storageKey) as typeof id | null) ?? id;
    storage.setItem(storageKey, id);
  } catch {
    // The form still carries the operation key when browser storage is unavailable.
  }
  formData.set("supplier_operation_id", id);
  return () => {
    try { window.sessionStorage.removeItem(storageKey); } catch { /* Storage is optional. */ }
  };
}
