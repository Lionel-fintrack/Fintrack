import { fapshiAdapter } from "./fapshi.ts";
import { jekoAdapter } from "./jeko.ts";
import type { PaymentProviderAdapter, ProviderRow } from "./types.ts";

const ADAPTERS: Record<string, PaymentProviderAdapter> = {
  fapshi: fapshiAdapter,
  jeko: jekoAdapter,
};

export function getAdapter(code: string): PaymentProviderAdapter | null {
  const key = String(code || "").trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(ADAPTERS, key) ? ADAPTERS[key] : null;
}

export function selectProviderForCountry(
  providers: ProviderRow[],
  countryCode: string | null | undefined,
): ProviderRow | null {
  const enabled = providers.filter((p) => p && p.is_enabled === true);
  if (!enabled.length) return null;

  const cc = String(countryCode || "").trim().toUpperCase();
  if (cc) {
    const exact = enabled.find((p) => Array.isArray(p.countries) && p.countries.map((c) => c.toUpperCase()).includes(cc));
    if (exact) return exact;
  }

  // Repli vers le prestataire par défaut actif (ex. Fapshi pour anciens comptes sans country_code)
  return enabled.find((p) => p.is_default === true) || null;
}
