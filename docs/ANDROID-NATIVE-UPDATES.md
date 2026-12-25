# FinTrack Pro — Mises à jour natives Android (Étape 7)

Le dossier natif Android (`android/`, Capacitor, `MainActivity.kt`) n’est pas présent dans ce dépôt web. Voici les 4 ajustements prêts à copier-coller dans votre projet Android Studio avant de regénérer l’APK :

## 1. Bouton « Quitter » = mettre l’application en arrière-plan (`moveTaskToBack(true)`)
Dans `MainActivity.kt` (package `com.projectachievement.fintrackpro`), exposez le pont JavaScript `FinTrackAndroidBridge` utilisé par `index.html` :

```kotlin
import android.webkit.JavascriptInterface

class FinTrackBridge(private val activity: Activity) {
    @JavascriptInterface
    fun minimizeApp() {
        activity.runOnUiThread {
            activity.moveTaskToBack(true)
        }
    }
}
```
Puis dans `onCreate()` (après `super.onCreate(savedInstanceState)`), attachez-le au `WebView` :
```kotlin
bridge.webView.addJavascriptInterface(FinTrackBridge(this), "FinTrackAndroidBridge")
```
Ainsi, **Quitter** réduit l’app comme le bouton Accueil (sans déconnecter la session ni bloquer les notifications), tandis que **Se déconnecter** déconnecte réellement le compte et réinitialise le verrou Chauffeur / Admin.

## 2. Barre de notifications native (`#cloudStatus`) bien positionnée sous la barre d’état
Dans `MainActivity.kt`, activez les marges `WindowInsets` et marquez `html.ft-native-android` :
```kotlin
ViewCompat.setOnApplyWindowInsetsListener(bridge.webView) { v, insets ->
    val bars = insets.getInsets(WindowInsetsCompat.Type.statusBars() or WindowInsetsCompat.Type.navigationBars())
    v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
    insets
}
```
Et côté CSS dans `index.html`, la classe `html.ft-native-android` applique déjà automatiquement le décalage vertical (`safe-area-inset-top` + 34 px min) pour ne jamais empiéter sur le nom ni le logo **FinTrack Pro**.

## 3. Autofill / Gestionnaire de mots de passe Android
Dans `index.html`, le formulaire de connexion utilise déjà `<form id="authForm" method="post" autocomplete="on">`, `name="email"` (`autocomplete="username"`) et `name="password"` (`autocomplete="current-password"`), sans stocker aucun mot de passe en local.
Dans `MainActivity.kt`, assurez-vous que l’auto-remplissage est actif :
```kotlin
if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
    bridge.webView.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_YES
    window.decorView.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_YES
}
```

## 4. Copie des fichiers web mis à jour + compilation APK
1. Copiez les fichiers web du ZIP (`index.html`, `admin.html`, `admin.css`, `admin.js`, `fintrack-admin.js`, `fintrack-portal.css`, `fintrack-portal.js`, `sw.js`, etc.) dans votre dossier `www/` / `dist/`.
2. Lancez `npx cap sync android`.
3. Dans Android Studio : **Build → Generate Signed Bundle / APK**.

## 5. Checklist SQL Supabase (dans l’ordre)
1. `fintrack-admin.sql` *(déjà exécuté ✅)*
2. `fintrack-admin-step3.sql`
3. `fintrack-admin-step4.sql`
4. `fintrack-admin-step567.sql`
5. Activer **MFA (TOTP)** dans **Supabase → Authentication → MFA**.
6. Déployer l’Edge Function `supabase/functions/fintrack-admin-actions/index.ts` (pour suppression définitive et réinitialisation mot de passe).
