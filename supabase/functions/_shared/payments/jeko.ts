import type {
  InitiateRequest,
  InitiateResult,
  PaymentProviderAdapter,
  ProviderRow,
  VerifyResult,
} from "./types.ts";

// Adaptateur Jèko (Côte d'Ivoire — XOF) préparé pour l'intégration future.
// IMPORTANT :
// - Aucune URL d'API, format JSON ni signature webhook Jèko n'est inventé ici.
// - Deux modes sont prévus :
//     1. "api"  : sera branché dès réception de la documentation API Checkout officielle Jèko.
//     2. "link" : utilise uniquement des liens HTTPS configurés par l'owner dans l'Admin.
//                 Un lien statique ne prouve JAMAIS un paiement : toute activation nécessite
//                 une vérification API officielle ou une confirmation manuelle vérifiée par l'Admin.

export const jekoAdapter: PaymentProviderAdapter = {
  code: "jeko",

  isConfigured(): boolean {
    return Boolean((Deno.env.get("JEKO_API_KEY") || "").trim());
  },

  async initiate(req: InitiateRequest): Promise<InitiateResult> {
    const mode = req.providerRow.integration_mode;
    if (mode === "link") {
      const cfg = (req.providerRow.config || {}) as Record<string, unknown>;
      const links = (cfg.payment_links || {}) as Record<string, unknown>;
      const rawLink = typeof links[req.plan.code] === "string" ? String(links[req.plan.code]).trim() : "";
      if (!rawLink || !/^https:\/\//i.test(rawLink)) {
        throw new Error("JEKO_LINK_NOT_CONFIGURED");
      }
      return {
        checkoutUrl: rawLink,
        providerTransId: null,
        integrationMode: "link",
        status: "pending",
        raw: { mode: "link", plan: req.plan.code },
        warning:
          "Paiement par lien externe Jèko : l’abonnement ne sera pas activé automatiquement tant que l’API officielle Jèko n’est pas connectée (vérification requise).",
      };
    }

    throw new Error("JEKO_API_NOT_CONFIGURED");
  },

  async verifyTransaction(_providerTransId: string, _providerRow: ProviderRow): Promise<VerifyResult> {
    // Aucune API publique inventée : l'activation automatique Jèko reste désactivée
    // jusqu'à l'intégration de la documentation officielle Jèko Checkout.
    throw new Error("JEKO_API_NOT_CONFIGURED");
  },

  verifyWebhook(_req: Request): boolean {
    // Fail-closed jusqu'à intégration de la spécification webhook officielle Jèko.
    return false;
  },
};
