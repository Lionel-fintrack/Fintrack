package com.fintrack.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import org.json.JSONObject;
import java.util.Map;

/** Après redémarrage (ou mise à jour de l'app) : reprogramme les alarmes futures. */
public class BootReceiver extends BroadcastReceiver {
  @Override public void onReceive(Context c, Intent i) {
    SharedPreferences sp = c.getSharedPreferences(FinTrackAlarmPlugin.PREFS, Context.MODE_PRIVATE);
    long now = System.currentTimeMillis();
    for (Map.Entry<String, ?> e : sp.getAll().entrySet()) {
      try {
        JSONObject o = new JSONObject((String) e.getValue());
        long at = o.getLong("at");
        if (at > now) FinTrackAlarmPlugin.schedule(c, e.getKey(), o.optString("title"), o.optString("body"), at);
        else sp.edit().remove(e.getKey()).apply();
      } catch (Exception ignored) {}
    }
  }
}
