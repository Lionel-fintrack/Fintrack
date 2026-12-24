# FinTrack Pro — Guide complet Android natif (Notifications, Vibration, Contacts, Bulle & Retour)

> Ce document décrit exactement le contrat attendu par le pont JavaScript **`window.FinTrackAndroidBridge`** (défini dans `fintrack-notifs.js`) et le gestionnaire de retour **`window.ftHandleAndroidBack`** (version `fintrack-v31`) afin que votre application Android native (`com.projectachievement.fintrackpro`) fonctionne sans aucune erreur.

---

## 1. Permissions `AndroidManifest.xml` requises

Ajoutez ces permissions dans `android/app/src/main/AndroidManifest.xml` :

```xml
<!-- Notifications & alarmes exactes hors ligne -->
<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
<uses-permission android:name="android.permission.VIBRATE" />
<uses-permission android:name="android.permission.SCHEDULE_EXACT_ALARM" />
<uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" />

<!-- Bulle flottante ronde au-dessus des autres applications -->
<uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE_SPECIAL_USE" />

<!-- Import depuis le répertoire téléphonique (Contacts) -->
<uses-permission android:name="android.permission.READ_CONTACTS" />
```

---

## 2. Contrat exact des 3 plugins Capacitor à enregistrer

Dans `MainActivity.kt`, enregistrez vos 3 plugins natifs :

```kotlin
override fun onCreate(savedInstanceState: Bundle?) {
    registerPlugin(FinTrackAlarmPlugin::class.java)
    registerPlugin(FinTrackBubblePlugin::class.java)
    registerPlugin(FinTrackContactsPlugin::class.java)
    super.onCreate(savedInstanceState)
}
```

### A. Plugin `FinTrackAlarm` (notifications, alarmes locales, vibration)
*(Alternativement, si vous préférez un plugin prêt à l’emploi, `fintrack-notifs.js` détecte aussi automatiquement **`@capacitor/local-notifications`**.)*

Méthodes appelées par FinTrack Pro :
- `configure({ notificationsEnabled, mode, sounds })` — enregistre le mode (`sound_vibrate`, `vibrate`, `sound`, `silent`).
- `checkPermissions()` *(ou `check()`)* → `{ notifications: "granted"|"denied"|"prompt", exactAlarm: Boolean }`
- `requestPermissions()` → demande `POST_NOTIFICATIONS` (Android 13+) et ouvre les réglages `ACTION_REQUEST_SCHEDULE_EXACT_ALARM` si nécessaire.
- `show({ id, eventId, title, body, category, action, silent, vibrate })` — affiche immédiatement une vraie notification système Android (utilisée par `FinTrackNotifs.dispatch()`).
- `vibrate({ pattern: IntArray, category: String })` → appelle `Vibrator` / `VibratorManager` avec `VibrationEffect.createWaveform(pattern, -1)`.
- `schedule({ id, title, body, epochMs, at, immediate, category })` / `cancel({ id })` — alarmes système hors ligne avec canaux audio `res/raw/notification.mp3`, `res/raw/reminder.mp3`, `res/raw/important_alert.mp3`. *(Note : les deux clés `epochMs` et `at` sont envoyées avec la même valeur en millisecondes.)*

### B. Plugin `FinTrackBubble` (bulle flottante ronde en arrière-plan)
Méthodes appelées par FinTrack Pro :
- `configure({ enabled, notificationsEnabled, mode })`
- `checkOverlayPermission()` → `{ granted: Settings.canDrawOverlays(context) }` *(utilisé par l’écran Réglages pour afficher le vrai statut au lieu d’afficher « autorisation requise »)*
- `requestOverlayPermission()` → ouvre `Settings.ACTION_MANAGE_OVERLAY_PERMISSION` pour `package:$packageName`, puis renvoie `{ granted: Boolean }`.
- `showBubble({ eventId, category, action, unreadCount })` — appelée **uniquement lorsque l’application est en arrière-plan** (`!visible`) ; affiche une petite bulle ronde déplaçable avec compteur (zéro montant confidentiel).
- `hideBubble()`
- Au tap sur la bulle : ramène `MainActivity` au premier plan et exécute :
  ```kotlin
  bridge.eval("window.FinTrackAndroidBridge.openNotification('notif_center', '${eventId}')", null)
  ```
  *(La sécurité 15 min / verrouillage PIN reste strictement respectée.)*

### C. Plugin `FinTrackContacts` (répertoire téléphonique)
Méthodes appelées par FinTrack Pro (`pickCt()` dans `index.html`) :
- `checkPermission()` → `{ granted: Boolean }` (`READ_CONTACTS`).
- `requestPermission()` → demande `READ_CONTACTS` et renvoie `{ granted: Boolean }`.
- `pickContacts({ multiple: true })` → ouvre `Intent(Intent.ACTION_PICK, ContactsContract.CommonDataKinds.Phone.CONTENT_URI)` (aucune permission lourde si vous utilisez le sélecteur système !), et renvoie :
  ```json
  { "contacts": [{ "name": "Jean Dupont", "tel": "+237690000000" }] }
  ```

---

## 3. Flux d’autorisations recommandé au 1er lancement

Côté Android natif, à la première ouverture après installation :
1. Demander `POST_NOTIFICATIONS` (Android 13+).
2. Vérifier `canScheduleExactAlarms()` pour les rappels hors ligne.
3. Ne demander `SYSTEM_ALERT_WINDOW` (bulle flottante) et `READ_CONTACTS` qu’au moment où l’utilisateur active la bulle ou clique sur *« Choisir dans mon répertoire »* (bonne pratique Google Play, évite les refus).
4. Depuis le web, `window.FinTrackAndroidBridge.checkPermissions()` et `requestAllPermissions()` sont prêts à orchestrer ces appels.

---

## 4. Bouton retour matériel Android (`@capacitor/app` ou `MainActivity.kt`)

Le web (`index.html`, `fintrack-v30`) expose globalement `window.ftHandleAndroidBack` (alias `window.FinTrackBack`), ré-arme automatiquement l’historique PWA après la première interaction utilisateur (protection Chrome 122+), et s’abonne avec réessai à :
```js
Capacitor.Plugins.App.addListener("backButton", () => ftHandleAndroidBack());
```

**Si le plugin `@capacitor/app` n’est pas installé ou ne capte pas la touche retour**, ajoutez ce relais dans `MainActivity.kt` :
```kotlin
onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
    override fun handleOnBackPressed() {
        bridge.webView.evaluateJavascript("window.ftHandleAndroidBack && window.ftHandleAndroidBack()", null)
    }
})
```
*(Pensez ensuite à recompiler et réinstaller l’APK après chaque mise à jour des fichiers web sur GitHub si l’APK embarque les fichiers localement.)*

Comportement exact :
1. Ferme d’abord les modales / recherche / panneau de notifications.
2. Remonte d’un cran dans la rubrique (*Réglages › Notifications* → *Réglages*, *Vidange et entretien › Pneus › Pneu AG* → *Pneus* → *Vidange et entretien*).
3. Retourne à *Plus* depuis une sous-page de *Plus*, puis **directement à l’Accueil** depuis tout onglet principal (*Historique*, *Projets*, *Bilan*, *Plus*).
4. Uniquement sur l’Accueil : affiche *« Voulez-vous quitter l’application ? »*, sauvegarde les notes/modifications en attente, puis appelle `App.exitApp()` **sans jamais déconnecter l’utilisateur**.

---

## 5. Checklist de validation sur appareil Android réel

- [ ] Tester la **vibration** dans *Réglages › Notifications & sons*.
- [ ] Vérifier le badge de la **Bulle flottante** (non coupé sur petit écran) et son statut réel (`Autorisation Android accordée` après activation).
- [ ] Tester le tap sur la **bulle ronde** quand FinTrack est en arrière-plan → ouvre les notifications (après reconnexion si > 15 min).
- [ ] Tester **Contacts › Choisir dans mon répertoire** (ouvre le sélecteur Android natif ; import `.vcf` conservé en secours).
- [ ] Tester le **bouton retour** depuis *Réglages › Notifications*, *Vidange et entretien › Pneus › Pneu AG*, *Bilan*, *Projets*, *Historique*, puis depuis *Accueil* (confirmation de sortie sans déconnexion).
- [ ] Tester *Réglages › Planning & objectifs* (horaires journaliers, pause flexible, alertes fin de journée / journée manquée à confirmer avec motif + repos mobile dans le Bilan).
- [ ] Vérifier que la **barre supérieure** (Notifications, Recherche, IA, Bloc-notes, Déconnexion) reste bien **sous la barre d’état Android** et réagit au premier appui.

---

## 6. Barre d’état Android (edge-to-edge) & zone tactile en haut d’écran

Sur Android 14/15 en mode plein écran / *edge-to-edge*, si le WebView dessine derrière la barre d’état système, la barre supérieure (`#cloudStatus`) ne reçoit plus les appuis.

1. Côté web (`fintrack-v31`), `#cloudStatus`, `.ft-notif-panel` et `#noteSearchPanel` appliquent déjà `env(safe-area-inset-top, 0px)` et `z-index: 30+`.
2. Côté Android (`MainActivity.kt`), assurez-vous que le WebView reçoit bien les marges système :
```kotlin
ViewCompat.setOnApplyWindowInsetsListener(bridge.webView) { v, insets ->
    val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
    v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
    WindowInsetsCompat.CONSUMED
}
```
*(Utilisez soit ce `setPadding` dans `MainActivity.kt`, soit `env(safe-area-inset-top)` côté web — si le WebView applique déjà `bars.top`, `env(safe-area-inset-top)` vaut `0px` automatiquement, donc aucun double décalage.)*
