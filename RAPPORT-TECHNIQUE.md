# FinTrack — rapport technique de la mise à jour

## 1. Livrables

| Fichier | Rôle |
|---|---|
| `index.html` | Application complète mise à jour (remplace l'ancien `index.html`) |
| `sw.js` | Service worker v5 (remplace l'ancien) — à déployer avec `index.html` |
| `fintrack-supabase.sql` | Script SQL complet (tables, RPC, RLS) |
| `tests/` | Banc de test (Chromium + faux serveur) et résultats |

`manifest.webmanifest` : inchangé.

## 2. Ordre de mise en service

1. Supabase (projet `cimzdqtwtdzbjqnddtlj`) : exécuter `fintrack-supabase.sql` en entier dans le SQL Editor. Lire d'abord le résultat de l'étape 0 (liste des politiques).
2. Supabase > Authentication > URL Configuration : Site URL = `https://lionel-fintrack.github.io/FinTrack/` ; ajouter la même URL dans « Redirect URLs » (confirmation d'e-mail, réinitialisation de mot de passe, changement d'e-mail).
3. Vérifier que « Confirm email » est activé (Authentication > Providers > Email).
4. Déployer `index.html` + `sw.js` sur GitHub Pages. Vérifier que `supabase-2.45.4.min.js`, `manifest.webmanifest` et les icônes sont toujours dans le dépôt (ils n'étaient pas dans les fichiers transmis).
5. Tester avec un compte neuf (voir section 6).

## 3. Ce qui a été modifié

**Supabase** : nouvelle URL et nouvelle clé publique. Aucune clé `service_role` dans le fichier. L'ancien projet n'apparaît plus nulle part.

**Essai gratuit de 7 jours** : aucun essai ne démarre à la création du compte. Le bouton « ACTIVER MON ESSAI GRATUIT DE 7 JOURS » (Plus > Abonnements) appelle la fonction `fintrack_start_trial()`. Les dates sont fixées par le serveur (`now()` et `now() + 7 jours`). Refus si : non authentifié, essai déjà utilisé, abonnement actif.

**Droits d'écriture (cœur de la mise à jour)** — quatre couches :
1. **Avant l'action** : chaque action de l'interface qui écrit ou ouvre un formulaire est refusée avant toute modification de l'état. Seules les actions de consultation et de navigation sont autorisées (liste `ENT_OK`).
2. **État gelé** : en consultation seule, les données en mémoire sont gelées. Une modification faite par un chemin que je n'aurais pas prévu échoue avant d'être appliquée. `save()` annule en plus tout changement et restaure la dernière version enregistrée.
3. **Synchronisation** : `queueCloudSync()` et `syncCloudNow()` refusent d'envoyer sans droit valide (contrôlé auprès du serveur si connecté).
4. **Serveur** : politiques RLS *restrictives* sur INSERT/UPDATE/DELETE de `fintrack_data`. Elles s'ajoutent à toute politique existante : une ancienne politique permissive ne peut plus les contourner. C'est ce qui corrige le défaut constaté (recette synchronisée sans abonnement).

**Hors connexion** : les droits sont lus auprès du serveur (heure serveur incluse) et mis en cache. L'horloge de référence du cache n'avance que du temps réellement écoulé et ne recule jamais : reculer l'heure du téléphone ne rouvre pas l'écriture. À l'expiration, l'application passe seule en consultation, même sans Internet. Si les droits ne peuvent pas être établis : écriture bloquée.

**Opérations en attente après expiration** : conservées sur l'appareil, jamais supprimées, jamais envoyées automatiquement. Une bannière l'indique. Après un nouvel abonnement, un bouton « Envoyer maintenant les opérations en attente » les envoie sur décision de l'utilisateur.

**Mon profil** (Plus) : nom et téléphone (métadonnées Supabase Auth), e-mail (avec confirmation), mot de passe (`updateUser({password})`, jamais stocké). Les anciennes données locales « Mon compte » préremplissent les champs ; elles ne sont ni supprimées ni modifiées.

**Réglages** : « Mon compte » et « Charges fixes et projets » retirés. Les données et fonctions correspondantes sont intactes (projets dans l'onglet Projets, charges fixes dans Historique).

**Paiements** : aucune référence à CamPay ni à Fapshi. Boutons de paiement désactivés. Tarifs et durées inchangés (2 500 / 6 500 / 12 000 / 22 000 FCFA ; 30 / 90 / 180 / 365 jours).

## 4. Décisions à valider

1. **Préférences d'affichage en consultation seule.** Thème, période affichée, ordre des blocs d'accueil, réglages de notification restent modifiables : ce sont des réglages de l'appareil, enregistrés localement et jamais envoyés au serveur. Tout le reste est bloqué. Si vous voulez tout bloquer, vider la liste `ENT_PREF` dans `index.html`.
2. **« Blocs de l'accueil » réapparaît dans Réglages.** Le code prévoyait déjà de remplacer « Charges fixes et projets » par ce bloc, mais une ancre obsolète empêchait l'affichage. Je l'ai corrigée. Dites-moi si vous préférez ne pas l'afficher.
3. **« Abonnements » déplacé** de Réglages vers Plus (à côté de Mon profil).
4. **Migration depuis l'ancien projet.** Avant : un compte différent sur un téléphone masquait les données locales (copie archivée). Avec le nouveau projet, tous les comptes sont nouveaux : sans correction, les données existantes auraient disparu de l'écran. Au premier lancement sur le nouveau projet, l'application propose maintenant d'associer les données locales au nouveau compte (rien n'est supprimé). Elles restent consultables et partent vers le serveur dès l'activation de l'essai.

## 5. Tests réellement exécutés

62 tests sur 62 réussis, exécutés dans Chromium (`tests/tests.js`, résultats dans `tests/results.json`).

**Important : ils tournent contre un faux serveur** qui reproduit le comportement prévu de mon SQL (RLS, RPC, heure serveur). Ils prouvent que l'application se comporte correctement face à un serveur conforme. **Le SQL lui-même n'a pas été exécuté sur un vrai PostgreSQL** (aucun disponible ici) : voir section 6.

| Test | Résultat |
|---|---|
| A — nouvel utilisateur : création, confirmation e-mail, aucun essai automatique, écritures bloquées en ligne et hors connexion (y compris après rechargement hors connexion), contournements par la console refusés | réussi |
| B — activation : dates serveur (+7 jours exacts), écritures autorisées, synchronisation | réussi |
| C — réactivation refusée, dates inchangées | réussi |
| D — expiration : consultation seule, aucune opération envoyée, opérations en attente conservées, écriture serveur directe refusée, champs désactivés, renouvellement puis envoi explicite | réussi |
| E — hors connexion : écriture pendant l'essai, synchronisation au retour sans doublon, blocage après expiration (+8 jours), recul d'horloge de 9 jours sans effet | réussi |
| F — profil : nom, téléphone, mot de passe, persistance après reconnexion, e-mail en attente de confirmation | réussi |
| G — anciennes fonctions : recettes, dépenses, historique, projets, dettes, sauvegarde, déconnexion après 15 min, menus | réussi |
| H — aucune référence CamPay/Fapshi/service_role/ancien projet, tarifs, paiements désactivés | réussi |
| M — migration : données locales conservées puis synchronisées après l'essai | réussi |

**Non testé** : le SQL sur un vrai Supabase ; l'envoi réel des e-mails ; l'installation PWA et le service worker sur téléphone ; l'expiration survenant pendant que l'écran est ouvert (le minuteur existe, sans test dédié) ; l'affichage en anglais ; Notifications/alarmes natives, fonctions de contacts, restauration manuelle (couvertes par blocage, pas exécutées).

## 6. Tests à faire chez vous après le SQL

1. Avec un compte neuf, avant l'essai : ajouter une recette → refusée. Dans Supabase > Table Editor, `fintrack_data` doit rester vide.
2. Activer l'essai : une ligne apparaît dans `fintrack_subscriptions` (`plan=trial`, `expires_at` = début + 7 jours). Ajouter une recette → elle apparaît dans `fintrack_data`.
3. Table Editor : mettre `expires_at` dans le passé → l'écriture doit être refusée et la consultation rester possible.
4. Étape 7 du SQL : vérifier les politiques et les droits des fonctions.

## 7. Limitations

- **Cache local non inviolable.** Un utilisateur qui modifie le code ou le stockage de son téléphone peut fabriquer un faux cache et écrire localement. Il ne peut pas synchroniser ces données : le serveur les refuse (RLS). L'empreinte du cache détecte les modifications maladroites, pas une falsification déterminée. Un renforcement possible : jeton signé par une Edge Function.
- **Étalement du temps d'essai.** Si quelqu'un recule l'heure à chaque ouverture, le temps où l'application est fermée n'est pas compté : l'essai dure toujours 7 jours d'utilisation, mais peut s'étaler dans le temps. Aucun gain de droit au-delà.
- **Un essai par compte, pas par personne.** Rien n'empêche de créer un second compte avec une autre adresse e-mail. Une vérification par téléphone serait nécessaire pour l'empêcher.
- **Synchronisation en bloc.** FinTrack envoie l'ensemble des données en une fois, pas opération par opération. Après expiration, les opérations en attente ne peuvent donc pas être triées : elles sont toutes retenues, puis envoyées toutes ensemble sur décision de l'utilisateur.
- **Connexion hors ligne.** La déconnexion après 15 minutes d'inactivité (conservée telle quelle) impose une reconnexion, qui nécessite Internet. Hors connexion, l'utilisateur doit donc ne pas dépasser cette inactivité pour continuer.
- **Abonnements payants** : à créer à la main dans `fintrack_subscriptions` tant qu'aucun prestataire n'est branché (exemple en annexe du SQL).
- **CGU et politique de confidentialité** : non modifiées. Une clause sur l'essai gratuit y serait utile.
- **`_headers`** (non transmis) : s'il contient une politique de sécurité mentionnant l'ancien projet Supabase, la mettre à jour.
