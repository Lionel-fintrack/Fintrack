import type { PlanCode, PlanDefinition } from "./types.ts";

// Source de vérité unique côté serveur : ne jamais faire confiance au montant envoyé par le navigateur.
export const OFFICIAL_PLANS: Record<PlanCode, PlanDefinition> = {
  monthly: {
    code: "monthly",
    labelFr: "Mensuel (30 jours)",
    amount: 2500,
    days: 30,
  },
  quarterly: {
    code: "quarterly",
    labelFr: "Trimestriel (90 jours)",
    amount: 6500,
    days: 90,
  },
  semiannual: {
    code: "semiannual",
    labelFr: "Semestriel (180 jours)",
    amount: 12000,
    days: 180,
  },
  annual: {
    code: "annual",
    labelFr: "Annuel (365 jours)",
    amount: 22000,
    days: 365,
  },
};

export function getPlan(planCode: unknown): PlanDefinition | null {
  if (typeof planCode !== "string") return null;
  const key = planCode.trim().toLowerCase() as PlanCode;
  return Object.prototype.hasOwnProperty.call(OFFICIAL_PLANS, key) ? OFFICIAL_PLANS[key] : null;
}

export function generateExternalId(provider: string, userId: string): string {
  const prefix = provider.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 6) || "pay";
  const shortUser = userId.replace(/[^a-z0-9]/gi, "").slice(0, 8).toLowerCase();
  const rnd = crypto.randomUUID().replace(/-/g, "").slice(0, 12).toLowerCase();
  // Format compatible Fapshi : 1 à 100 caractères [a-zA-Z0-9_-]
  return `ft_${prefix}_${shortUser}_${rnd}`;
}
