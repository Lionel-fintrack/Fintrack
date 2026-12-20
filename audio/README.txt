FINTRACK — EMPLACEMENTS AUDIO OFFICIELS (EN ATTENTE DES FICHIERS DU PROPRIÉTAIRE)
================================================================================

AUCUN fichier audio n'a été généré, téléchargé ni simulé.
Déposez vos véritables fichiers audio MP3 dans ce dossier `audio/` avec les noms
de référence suivants (ou transmettez-les pour intégration) :

  1. audio/notification.mp3      -> Notifications ordinaires (alertes générales FinTrack)
  2. audio/reminder.mp3          -> Rappels (rendez-vous, échéances, tâches programmées)
  3. audio/important-alert.mp3   -> Alertes importantes (dettes en retard, anomalies financières)

RECOMMANDATIONS TECHNIQUES :
  - Format : MP3 (codec standard MPEG-1 Layer III) ou compatible mobile Android/Chrome.
  - Durée conseillée :
      * notification.mp3      : 0,5 à 2 secondes
      * reminder.mp3          : 1,5 à 4 secondes
      * important-alert.mp3   : 2 à 5 secondes
  - Poids conseillé : < 150 Ko par fichier pour un chargement PWA rapide.
  - Volume normalisé afin d'éviter toute saturation sur haut-parleur de téléphone.

SONS ALTERNATIFS :
  Vous pourrez ajouter plusieurs alternatives dans `SOUND_CATALOG` (fichier
  `fintrack-notifs.js`) en ajoutant de nouvelles entrées pointant vers vos fichiers
  dans ce dossier `audio/` (par ex. `audio/reminder-alt1.mp3`).

LIMITES IMPORTANTES :
  - Application ouverte : lecture directe de vos fichiers MP3 intégrés (sauf mode
    Silence / Vibration uniquement, ou si le navigateur bloque la lecture sans
    interaction préalable).
  - Notifications système / arrière-plan / écran verrouillé (PWA) : Chrome Android
    et iOS Safari imposent la sonnerie définie par le système/canal du navigateur ;
    un MP3 personnalisé dans une notification système nécessite une application
    Android native dotée de NotificationChannel dédiés.
