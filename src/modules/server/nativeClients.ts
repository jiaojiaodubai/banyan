import { getPref, setPref } from "../../utils/prefs";

export const TRUSTED_NATIVE_CLIENTS_PREF = "serverTrustedNativeClients";

// This is a policy for self-reported names, not an attestation of the process.
export const builtInClients: readonly string[] = [
  "Banyan for Word VBA",
  "Banyan for WPS",
];

export function isThirdPartyClient(name: string): boolean {
  return (
    /^[\w .:@/-]{1,80}$/.test(name) &&
    name === name.trim() &&
    !builtInClients.includes(name)
  );
}

export function listTrustedNativeClients(): string[] {
  try {
    const names: unknown = JSON.parse(getPref(TRUSTED_NATIVE_CLIENTS_PREF));
    if (!Array.isArray(names)) return [];
    return [
      ...new Set(
        names.filter(
          (name): name is string =>
            typeof name === "string" && isThirdPartyClient(name),
        ),
      ),
    ];
  } catch {
    return [];
  }
}

export function isTrustedNativeClient(name: string): boolean {
  return (
    builtInClients.includes(name) || listTrustedNativeClients().includes(name)
  );
}

export function setNativeClientAccess(name: string, allowed: boolean): void {
  if (!isThirdPartyClient(name)) return;
  const names = new Set(listTrustedNativeClients());
  if (allowed) names.add(name);
  else names.delete(name);
  setPref(TRUSTED_NATIVE_CLIENTS_PREF, JSON.stringify([...names]));
}
