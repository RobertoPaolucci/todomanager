export const supplierPaymentIntentChanged = "Verifica l’esito del salvataggio precedente prima di inviarne uno diverso.";

export function pendingSupplierPaymentIntent(scope: string) {
  try {
    return window.sessionStorage.getItem("tm-supplier-pending:" + scope);
  } catch {
    return null;
  }
}

export function clearSupplierPaymentIntent(scope: string, pending: string) {
  try {
    if (pendingSupplierPaymentIntent(scope) === pending) {
      window.sessionStorage.removeItem("tm-supplier-pending:" + scope);
      window.dispatchEvent(new Event("supplier-payment-intent"));
    }
  } catch { /* Storage is optional. */ }
}

// Persist only the opaque operation key and a fingerprint of the form in this tab.
export async function beginSupplierPaymentIntent(formData: FormData, scope: string) {
  const fields = [...formData.entries()]
    .filter(([name]) => !name.startsWith("$ACTION_") && name !== "supplier_operation_id" && name !== "save_correlation_id")
    .sort(([a], [b]) => a.localeCompare(b));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([scope.split(":")[0], fields])));
  const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  const storageKey = "tm-supplier-operation:" + fingerprint;
  const pending = pendingSupplierPaymentIntent(scope);
  const [previousId, previousFingerprint] = pending?.split(":") ?? [];
  if (previousFingerprint && previousFingerprint !== fingerprint) {
    throw new Error(supplierPaymentIntentChanged);
  }
  let id = previousId || crypto.randomUUID();
  let stored = id + ":" + fingerprint;
  let retry = Boolean(previousId);
  try {
    const storage = window.sessionStorage;
    const previous = previousId || storage.getItem(storageKey);
    retry = Boolean(previous);
    id = previous || id;
    stored = id + ":" + fingerprint;
    storage.setItem("tm-supplier-pending:" + scope, stored);
    storage.removeItem(storageKey);
    window.dispatchEvent(new Event("supplier-payment-intent"));
  } catch {
    // The form still carries the operation key when browser storage is unavailable.
  }
  formData.set("supplier_operation_id", id);
  return (rejected = false) => {
    if (!rejected || !retry) clearSupplierPaymentIntent(scope, stored);
  };
}
