package com.fintrack.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import androidx.core.app.NotificationCompat;

/** Déclenché par AlarmManager : sonnerie d'alarme (canal USAGE_ALARM, insistante) + écran plein si autorisé. */
public class AlarmReceiver extends BroadcastReceiver {
  static final String CHANNEL = "fintrack_alarm";

  @Override public void onReceive(Context c, Intent i) {
    String id = i.getStringExtra("id");
    String title = i.getStringExtra("title");
    String body = i.getStringExtra("body");
    NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
    Uri sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
    if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
      NotificationChannel ch = new NotificationChannel(CHANNEL, "Alarmes FinTrack", NotificationManager.IMPORTANCE_HIGH);
      ch.setSound(sound, new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
      ch.enableVibration(true);
      ch.setBypassDnd(false); // le mode Ne pas déranger autorise les alarmes par défaut ; pas de contournement forcé
      nm.createNotificationChannel(ch);
    }
    Intent open = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
    PendingIntent pi = PendingIntent.getActivity(c, 0, open, PendingIntent.FLAG_IMMUTABLE);
    NotificationCompat.Builder b = new NotificationCompat.Builder(c, CHANNEL)
      .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
      .setContentTitle(title == null ? "FinTrack" : title)
      .setContentText(body == null ? "" : body)
      .setCategory(NotificationCompat.CATEGORY_ALARM)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setSound(sound, android.media.AudioManager.STREAM_ALARM)
      .setAutoCancel(true)
      .setFullScreenIntent(pi, true)
      .setContentIntent(pi);
    android.app.Notification n = b.build();
    n.flags |= android.app.Notification.FLAG_INSISTENT; // le son se répète jusqu'à l'action de l'utilisateur
    nm.notify(id == null ? 1 : id.hashCode(), n);
    if (id != null) c.getSharedPreferences(FinTrackAlarmPlugin.PREFS, Context.MODE_PRIVATE).edit().remove(id).apply();
  }
}
