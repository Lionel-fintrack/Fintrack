# Guide de déploiement Supabase — FinTrack

Le client web (`assets/app.js` + `assets/cloud.js`) fonctionne dès maintenant **avec ou sans** ces extensions : il bascule automatiquement sur le RPC `fintrack_entitlement()` et la sauvegarde `fintrack_data` tant que les fonctions Edge et la table `fintrack_operations` ne sont pas déployées.

## 1. Base de données (SQL Editor)

1. Vérifier que `fintrack-supabase.sql` a déjà été exécuté sur le projet `cimzdqtwtdzbjqnddtlj`.
2. Exécuter ensuite `supabase/operations-sync.sql` pour créer :
   - `public.fintrack_operations` (journal append-only protégé par `public.fintrack_can_write()`)
   - `public.fintrack_payment_events` (idempotence des webhooks paiement)
   - `public.fintrack_grant_paid_plan(...)` (RPC réservée à `service_role`)

## 2. Secrets Edge Functions

Dans **Supabase > Project Settings > Edge Functions > Secrets** (ou via CLI) :

```bash
supabase secrets set ENTITLEMENT_SIGNING_SECRET="<chaîne-aléatoire-32+>"
supabase secrets set PAYMENT_WEBHOOK_SECRET="<chaîne-aléatoire-32+>"
```

## 3. Déploiement des Edge Functions

```bash
supabase link --project-ref cimzdqtwtdzbjqnddtlj
supabase functions deploy entitlement-token --no-verify-jwt=false
supabase functions deploy payment-webhook --no-verify-jwt
```

## 4. Contrat du webhook de paiement (`POST /functions/v1/payment-webhook`)

En-tête obligatoire : `x-fintrack-signature` = HMAC-SHA256 hex du corps JSON brut avec `PAYMENT_WEBHOOK_SECRET`.

```json
{
  "event_id": "evt_unique_12345",
  "provider": "mtn_momo",
  "user_id": "<uuid-auth-users>",
  "plan": "monthly",
  "amount_xaf": 2500,
  "status": "paid"
}
```

Tarifs acceptés :
- `monthly` : `2500` FCFA (30 jours)
- `quarterly` : `6500` FCFA (90 jours)
- `semiannual` : `12000` FCFA (180 jours)
- `annual` : `22000` FCFA (365 jours)

## 5. Checklist de vérification sur préproduction

1. Compte neuf sans essai : vérifier que `INSERT` dans `fintrack_data` et `fintrack_operations` est refusé (RLS).
2. Activer l'essai via l'app (`fintrack_start_trial`) : vérifier qu'une ligne apparaît dans `fintrack_subscriptions` avec `expires_at = started_at + 7 days`.
3. Vérifier que `POST /functions/v1/entitlement-token` retourne `{ entitlement, token }`.
4. Modifier manuellement `expires_at` dans le passé : vérifier le passage automatique en consultation seule et le refus d'écriture serveur.
5. Appeler deux fois `payment-webhook` avec le même `event_id` : la 2e réponse doit renvoyer `{"status":"duplicate"}`.

## 6. Déploiement de FinTrack AI (Google Gemini `gemini-3.5-flash-lite`)

Quotas stricts appliqués côté serveur :
- **Essai gratuit (7 jours)** : **10 requêtes AU TOTAL** sur toute la période d'essai.
- **Abonnement payant (`active`)** : **10 requêtes PAR JOUR** (UTC).
- **Expiré / sans droits** : **0 requête** (tout le reste de FinTrack reste consultable).

Étapes :
1. Exécuter `supabase/ai-module.sql` dans **Supabase > SQL Editor** (après `fintrack-supabase.sql`).
2. Ajouter le secret `GEMINI_API_KEY` dans **Supabase > Project Settings > Edge Functions > Secrets** (ne jamais mettre cette clé dans `index.html` ni dans GitHub) :
   ```bash
   supabase secrets set GEMINI_API_KEY="<votre-clé-gemini>"
   ```
3. Déployer la fonction Edge sécurisée :
   ```bash
   supabase functions deploy fintrack-ai --no-verify-jwt=false
   ```
4. Tester dans l'application : icône étoile **FinTrack AI** en haut (à côté de Notifications et Recherche). Vérifier que le compteur `Essai (7 j) : 9/10 restantes` ou `Aujourd’hui : 9/10 restantes` s'affiche et que la 11e requête renvoie un refus HTTP `429` clair.

## 7. Activation du Web Push (notifications application fermée)

Web Push permet de recevoir les notifications et vibrations (**son par défaut du téléphone**) même lorsque FinTrack est fermée (Android Chrome/Edge et iOS 16.4+ PWA installée sur l'écran d'accueil). Les sonneries MP3 personnalisées application fermée nécessitent la couche Android native.

Étapes :
1. Exécuter `supabase/web-push.sql` dans **Supabase > SQL Editor** (crée `fintrack_push_subscriptions` et `fintrack_push_log` avec RLS strictement limité à `auth.uid() = user_id`).
2. Générer une paire de clés VAPID (sur votre ordinateur, ne jamais partager la clé privée) :
   ```bash
   npx web-push generate-vapid-keys
   ```
3. Enregistrer les secrets dans **Supabase > Project Settings > Edge Functions > Secrets** :
   ```bash
   supabase secrets set VAPID_PUBLIC_KEY="<votre-clé-publique>"
   supabase secrets set VAPID_PRIVATE_KEY="<votre-clé-privée>"
   supabase secrets set VAPID_SUBJECT="mailto:votre-email@domaine.com"
   supabase secrets set PUSH_DISPATCH_SECRET="<chaîne-aléatoire-32+>"
   ```
4. Déployer les deux fonctions Edge :
   ```bash
   supabase functions deploy web-push-config --no-verify-jwt
   supabase functions deploy web-push-send --no-verify-jwt
   ```
   *(Note : `web-push-send` vérifie lui-même soit le JWT utilisateur Supabase limité à son propre `user_id`, soit l'en-tête interne `x-push-secret`.)*
5. Dans FinTrack : **Paramètres → Notifications → Notifications push (application fermée) → Activer le Push arrière-plan**, puis tester avec **Tester une notification push**.

## 8. Paiements multi-prestataires — Fapshi Live (Cameroun) & Jèko (préparé, Côte d'Ivoire)

### Secrets Supabase à enregistrer (Project Settings → Edge Functions → Secrets)
Ne jamais inscrire ces valeurs dans le code ni dans GitHub :
```bash
supabase secrets set FAPSHI_ENV="live"
supabase secrets set FAPSHI_API_USER="<votre-apiuser-fapshi-live>"
supabase secrets set FAPSHI_API_KEY="<votre-apikey-fapshi-live>"
supabase secrets set FAPSHI_WEBHOOK_SECRET="<secret-identique-au-dashboard-fapshi>"
supabase secrets set APP_PUBLIC_URL="https://fintrackpro.app"
```

### Déploiement des Edge Functions
```bash
supabase functions deploy payment-initiate --no-verify-jwt=false
supabase functions deploy payment-verify --no-verify-jwt=false
supabase functions deploy payment-webhook-fapshi --no-verify-jwt
```

### Configuration dans le tableau de bord Fapshi (Live)
- **URL de webhook** : `https://cimzdqtwtdzbjqnddtlj.supabase.co/functions/v1/payment-webhook-fapshi`
- **Secret webhook** (`x-wh-secret`) : même chaîne exacte que `FAPSHI_WEBHOOK_SECRET`.
- Aucune sélection d'opérateur côté FinTrack Pro : Fapshi présente lui-même les modalités et instructions.
- Chaque webhook est authentifié (`x-wh-secret` en temps constant) puis **revérifié** via `GET /payment-status/{transId}` avant activation.

### Jèko (Côte d'Ivoire — désactivé par défaut)
- Configurable depuis **Admin → Santé & Paramètres → Passerelles de paiement** (modes `api` ou `link`).
- Ne pas activer tant que la documentation officielle Jèko Checkout et les identifiants API (RCCM) ne sont pas fournis. Un lien de paiement statique ne prouve jamais un paiement et n'active jamais automatiquement d'abonnement.

