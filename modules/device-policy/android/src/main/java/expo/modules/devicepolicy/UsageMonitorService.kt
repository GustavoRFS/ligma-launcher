package expo.modules.devicepolicy

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.app.usage.UsageStatsManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.app.admin.DevicePolicyManager
import android.util.Log
import org.json.JSONObject
import java.util.Calendar

class UsageMonitorService : Service() {
  private val handler = Handler(Looper.getMainLooper())
  private val tick = object : Runnable {
    override fun run() {
      runCatching { enforce() }.onFailure { Log.e(TAG, "Falha ao aplicar limites de uso", it) }
      handler.postDelayed(this, 15_000L)
    }
  }

  @Suppress("DEPRECATION")
  override fun onCreate() {
    super.onCreate()
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= 26) manager.createNotificationChannel(NotificationChannel("usage_limits", "App limits", NotificationManager.IMPORTANCE_LOW))
    val notification = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, "usage_limits") else Notification.Builder(this)
    startForeground(4102, notification.setSmallIcon(android.R.drawable.ic_lock_idle_lock).setContentTitle("Ligma Launcher está ativo").setContentText("Aplicando seus limites de uso").setOngoing(true).build())
    handler.post(tick)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int) = START_STICKY
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onDestroy() { handler.removeCallbacks(tick); super.onDestroy() }

  private fun enforce() {
    val prefs = LauncherPrefs.get(this)
    val configText = prefs.getString("config", null) ?: return
    val admin = ComponentName(this, BlockAdminReceiver::class.java)
    val policy = getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
    if (!policy.isDeviceOwnerApp(packageName)) return
    val root = JSONObject(configText)
    val now = System.currentTimeMillis()
    val calendar = Calendar.getInstance().apply { set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0) }
    val start = calendar.timeInMillis
    val stats = (getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager).queryUsageStats(UsageStatsManager.INTERVAL_DAILY, start, now).orEmpty()
    val usage = stats.groupBy { it.packageName }.mapValues { (_, entries) -> entries.sumOf { it.totalTimeInForeground } }
    val blocked = mutableSetOf<String>()
    val appLimits = root.optJSONObject("appLimits") ?: JSONObject()
    appLimits.keys().forEach { pkg -> if (usage.getOrDefault(pkg, 0L) >= appLimits.optLong(pkg) * 60_000L && appLimits.optLong(pkg) > 0) blocked.add(pkg) }
    val minute = Calendar.getInstance().let { it.get(Calendar.HOUR_OF_DAY) * 60 + it.get(Calendar.MINUTE) }
    fun inWindow(window: JSONObject): Boolean {
      fun toMinute(key: String): Int { val pieces = window.optString(key).split(":"); return (pieces.getOrNull(0)?.toIntOrNull() ?: 0) * 60 + (pieces.getOrNull(1)?.toIntOrNull() ?: 0) }
      val a = toMinute("start"); val b = toMinute("end")
      return if (a <= b) minute >= a && minute < b else minute >= a || minute < b
    }
    val groups = root.optJSONArray("groups")
    for (i in 0 until (groups?.length() ?: 0)) {
      val group = groups!!.optJSONObject(i) ?: continue
      val members = group.optJSONArray("apps") ?: continue
      val packages = (0 until members.length()).map { members.optString(it) }.filter { it.isNotBlank() }
      val individual = group.optJSONObject("appLimits") ?: JSONObject()
      individual.keys().forEach { pkg ->
        val perAppLimit = individual.optLong(pkg)
        if (perAppLimit > 0 && usage.getOrDefault(pkg, 0L) >= perAppLimit * 60_000L) blocked.add(pkg)
      }
      val limit = group.optLong("limitMinutes")
      if (limit > 0 && packages.sumOf { usage.getOrDefault(it, 0L) } >= limit * 60_000L) blocked.addAll(packages)
      val windows = group.optJSONArray("blockedTimes")
      for (j in 0 until (windows?.length() ?: 0)) if (inWindow(windows!!.optJSONObject(j) ?: continue)) blocked.addAll(packages)
    }
    val schedules = root.optJSONObject("appSchedules") ?: JSONObject()
    schedules.keys().forEach { pkg ->
      val windows = schedules.optJSONArray(pkg) ?: return@forEach
      for (i in 0 until windows.length()) if (inWindow(windows.optJSONObject(i) ?: continue)) blocked.add(pkg)
    }
    blocked.remove(packageName)
    val previous = prefs.getStringSet("suspended", emptySet()).orEmpty()
    val toResume = previous - blocked
    val failedToResume = if (toResume.isNotEmpty()) policy.setPackagesSuspended(admin, toResume.toTypedArray(), false).toSet() else emptySet()
    val failedToSuspend = if (blocked.isNotEmpty()) policy.setPackagesSuspended(admin, blocked.toTypedArray(), true).toSet() else emptySet()
    if (failedToResume.isNotEmpty() || failedToSuspend.isNotEmpty()) {
      Log.w(TAG, "Android recusou alterações de suspensão. Retomada recusada=$failedToResume; suspensão recusada=$failedToSuspend")
    }
    val actuallySuspended = (blocked - failedToSuspend) + (toResume intersect failedToResume)
    prefs.edit().putStringSet("suspended", actuallySuspended).apply()
  }

  companion object { private const val TAG = "UsageMonitorService" }
}
