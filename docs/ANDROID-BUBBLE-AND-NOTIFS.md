[ANDROID-BUBBLE-AND-NOTIFS.md](https://github.com/user-attachments/files/36650703/ANDROID-BUBBLE-AND-NOTIFS.md)
# FinTrack — Notifications, Audio, Déduplication & Bulle Flottante Android

## 1. Architecture centralisée mise en place

| Composant | Rôle |
|---|---|
| `fintrack-notifs.js` (`window.FinTrackNotifs`) | Gestionnaire unique : préférences (4 modes), catalogue audio (3 catégories), vibration, déduplication `eventId`, routage sécurisé post-login, pont Android natif (`window.FinTrackAndroidBridge`). |
| `fintrack-notifs.css` | Styles intégrés au thème clair/sombre FinTrack. |
| `sw.js` (`fintrack-v15`) | Coordination Web Push ↔ onglets ouverts, déduplication Cache API (TTL 24 h) sur `eventId`, clic notification avec destination (`notif_target`, `notif_id`). |
| `audio/` | Emplacements prêts à recevoir `notification.mp3`, `reminder.mp3`, `important-alert.mp3` (AUCUN fichier fictif généré). |

---

## 2. Les 4 modes unifiés (`Paramètres → Notifications`)

1. **`sound_vibrate`** — Son et vibration
2. **`vibrate`** — Vibration uniquement
3. **`sound`** — Son uniquement
4. **`silent`** — Silence (ni son ni vibration)

Les anciens drapeaux `S.settings.notifSilent` et `S.settings.notifVibrate` restent automatiquement synchronisés pour préserver la compatibilité ascendante avec les sauvegardes et le module Rappels/Alarmes.
Les préférences sont conservées immédiatement dans `localStorage` (`<KEY>_notif_prefs_v1`) **et** dans `S.settings` (si droits d'écriture actifs).

---

## 3. Limites techniques honnêtes (PWA vs Android natif vs iOS)

| Scénario | Son MP3 personnalisé | Vibration | Garantie de réception |
|---|---|---|---|
| **App ouverte (Android/Desktop)** | Oui (après 1re interaction utilisateur) | Oui sur Android (non supporté sur iOS Safari) | Oui |
| **App en arrière-plan (PWA Web Push)** | **Non** : le navigateur utilise la sonnerie du canal système Chrome/OS | Selon réglage système | Moyenne (dépend de l'optimisation batterie & serveur Push) |
| **App fermée (PWA seule)** | **Non** | Selon canal système | Non garantie sans serveur Web Push + VAPID |
| **App fermée / hors ligne (couche Android native)** | **Oui** via `NotificationChannel` dédiés + fichiers dans `res/raw/` | **Oui** | Élevée (avec `SCHEDULE_EXACT_ALARM` / `WorkManager`) |
| **Bulle flottante au-dessus d'autres apps** | **Impossible en PWA seule** | — | Uniquement via couche Android native (`SYSTEM_ALERT_WINDOW`) |

---

## 4. Couche Android native complémentaire (spécification Bulle flottante FinTrack)

Sans reconstruire FinTrack, encapsuler la PWA existante dans **Capacitor Android** avec deux plugins natifs légers :
1. **`FinTrackAlarm`** (déjà prévu dans `index.html`, lignes 1989–2045) : vraies alarmes locales hors ligne + canaux audio `res/raw/notification.mp3`, `res/raw/reminder.mp3`, `res/raw/important_alert.mp3`.
2. **`FinTrackBubble`** (nouveau plugin Kotlin à implémenter lors de la phase native) :

### Permissions `AndroidManifest.xml` requises
```xml
<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
<uses-permission android:name="android.permission.VIBRATE" />
<uses-permission android:name="android.permission.SCHEDULE_EXACT_ALARM" />
<uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" />
<uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE_SPECIAL_USE" />
```

### Fichiers Kotlin à créer dans le projet Android natif
- `FinTrackBubblePlugin.kt` — expose au JS :
  - `configure({ enabled, notificationsEnabled, mode })`
  - `requestOverlayPermission()` → ouvre `Settings.ACTION_MANAGE_OVERLAY_PERMISSION`
  - `showBubble({ eventId, category, action, unreadCount })`
  - `hideBubble()`
- `FinTrackBubbleService.kt` — service au premier plan avec `WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY` :
  - Petite bulle déplaçable (touch/drag), pastille de compteur non lue, fermeture rapide (glisser vers `×`).
  - **Confidentialité stricte** : n'affiche **aucun montant ni donnée financière** sur la bulle ni sur l'écran de verrouillage (`VISIBILITY_PRIVATE`).
  - Au tap sur la bulle : ouvre l'activité principale avec `action` et `eventId` et appelle `window.FinTrackAndroidBridge.openNotification(action, eventId)`.

### Sécurité & déconnexion automatique 15 minutes
- L'ouverture de la bulle **ne prolonge jamais** la minuterie d'inactivité et ne contourne jamais `#authGate`.
- Si la session a expiré (> 15 min) : la destination est conservée temporairement dans `sessionStorage` (`ft_pending_notif_dest_v1`), l'utilisateur voit l'écran de connexion, puis est redirigé automatiquement vers la notification après authentification réussie.

---

## 5. Configuration Supabase restante (pour Web Push hors application)

1. Générer une paire de clés **VAPID** (`npx web-push generate-vapid-keys`).
2. Créer une table `public.fintrack_push_subscriptions` (RLS strict propriétaire) pour stocker les abonnements `PushManager`.
3. Ajouter une Edge Function Supabase d'envoi Web Push envoyant systématiquement un **`eventId` unique** dans le payload JSON :
   ```json
   {
     "eventId": "debt-12-overdue-2026-12-19",
     "type": "debt",
     "category": "important",
     "title": "Dette en retard",
     "body": "Échéance à vérifier dans FinTrack.",
     "action": "debt"
   }
   ```
   *(Le Service Worker `sw.js` et `fintrack-notifs.js` utilisent cet `eventId` pour empêcher tout doublon.)*

---

## 6. Plan de tests sur appareil Android réel

- [ ] Tester les 4 modes (`Son et vibration`, `Vibration uniquement`, `Son uniquement`, `Silence`) après fermeture et réouverture de l'app.
- [ ] Vérifier les 3 catégories (`Ordinaires`, `Rappels`, `Alertes importantes`) et l'aperçu audio **après dépôt des 3 fichiers MP3 officiels**.
- [ ] Vérifier qu'un même événement (alerte locale + rappel + Push contenant le même `eventId`) ne génère qu'une seule notification visible et un seul déclenchement sonore/vibratoire.
- [ ] Tester app ouverte, en arrière-plan, fermée et en mode hors ligne.
- [ ] Tester la déconnexion automatique après 15 min → clic sur notification/bulle → écran de connexion affiché → redirection automatique vers la bonne notification après reconnexion.
- [ ] Tester l'autorisation `SYSTEM_ALERT_WINDOW`, le déplacement et la fermeture de la bulle flottante sur un vrai appareil Android (une fois le wrapper Capacitor compilé).
