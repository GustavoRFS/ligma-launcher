package expo.modules.devicepolicy

import android.app.AppOpsManager
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.LauncherApps
import android.os.Process
import android.os.UserHandle
import android.provider.Settings
import android.app.usage.UsageStatsManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject
import java.util.Calendar

class DevicePolicyModule : Module() {
  private fun context(): Context = requireNotNull(appContext.reactContext)
  private fun admin() = ComponentName(context(), BlockAdminReceiver::class.java)
  private fun dpm() = context().getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
  private val prefs get() = context().getSharedPreferences("calma", Context.MODE_PRIVATE)

  override fun definition() = ModuleDefinition {
    Name("DevicePolicy")

    AsyncFunction("loadConfig") {
      val value = prefs.getString("config", null) ?: return@AsyncFunction null
      JSONObject(value).toMap()
    }

    AsyncFunction("saveConfig") { value: Map<String, Any?> ->
      prefs.edit().putString("config", JSONObject(value).toString()).apply()
    }

    AsyncFunction("listApps") {
      val launcherApps = context().getSystemService(Context.LAUNCHER_APPS_SERVICE) as LauncherApps
      launcherApps.getActivityList(null, Process.myUserHandle())
        .map { it.applicationInfo }
        .distinctBy { it.packageName }
        .filter { it.packageName != context().packageName }
        .map { mapOf("packageName" to it.packageName, "label" to context().packageManager.getApplicationLabel(it).toString()) }
        .sortedBy { (it["label"] as String).lowercase() }
    }

    AsyncFunction("getTodayUsage") {
      val calendar = Calendar.getInstance().apply {
        set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
      }
      val start = calendar.timeInMillis
      val end = System.currentTimeMillis()
      val service = context().getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
      service.queryUsageStats(UsageStatsManager.INTERVAL_DAILY, start, end)
        .associate { it.packageName to it.totalTimeInForeground }
    }

    AsyncFunction("setSuspendedPackages") { requested: List<String> ->
      if (!dpm().isDeviceOwnerApp(context().packageName)) throw IllegalStateException("O app ainda não é Device Owner.")
      val safe = requested.distinct().filter { it != context().packageName }
      val previous = prefs.getStringSet("suspended", emptySet()).orEmpty()
      val remove = previous - safe.toSet()
      if (remove.isNotEmpty()) dpm().setPackagesSuspended(admin(), remove.toTypedArray(), false)
      val failed = if (safe.isNotEmpty()) dpm().setPackagesSuspended(admin(), safe.toTypedArray(), true).toSet() else emptySet()
      prefs.edit().putStringSet("suspended", safe.filterNot { it in failed }.toSet()).apply()
      failed.toList()
    }

    AsyncFunction("isSuspended") { packageName: String ->
      if (!dpm().isDeviceOwnerApp(context().packageName)) return@AsyncFunction false
      runCatching { dpm().isPackageSuspended(admin(), packageName) }.getOrDefault(false)
    }

    AsyncFunction("launchApp") { packageName: String ->
      val intent = context().packageManager.getLaunchIntentForPackage(packageName) ?: return@AsyncFunction false
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context().startActivity(intent)
      true
    }

    AsyncFunction("openUsageAccessSettings") {
      context().startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    AsyncFunction("startMonitoring") {
      val intent = Intent(context(), UsageMonitorService::class.java)
      if (android.os.Build.VERSION.SDK_INT >= 26) context().startForegroundService(intent) else context().startService(intent)
    }

    AsyncFunction("releaseDeviceOwner") {
      val policy = dpm()
      if (!policy.isDeviceOwnerApp(context().packageName)) return@AsyncFunction false
      val suspended = prefs.getStringSet("suspended", emptySet()).orEmpty()
      if (suspended.isNotEmpty()) policy.setPackagesSuspended(admin(), suspended.toTypedArray(), false)
      prefs.edit().putStringSet("suspended", emptySet()).apply()
      context().stopService(Intent(context(), UsageMonitorService::class.java))
      @Suppress("DEPRECATION")
      policy.clearDeviceOwnerApp(context().packageName)
      true
    }

    Function("isUsageAccessGranted") {
      val ops = context().getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
      @Suppress("DEPRECATION")
      ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), context().packageName) == AppOpsManager.MODE_ALLOWED
    }

    Function("isDeviceOwner") { dpm().isDeviceOwnerApp(context().packageName) }
  }
}

private fun JSONObject.toMap(): Map<String, Any?> {
  val result = mutableMapOf<String, Any?>()
  val keys = keys()
  while (keys.hasNext()) {
    val key = keys.next()
    val value = get(key)
    result[key] = when (value) {
      JSONObject.NULL -> null
      is JSONObject -> value.toMap()
      is org.json.JSONArray -> (0 until value.length()).map { index ->
        val entry = value.get(index)
        if (entry is JSONObject) entry.toMap() else entry
      }
      else -> value
    }
  }
  return result
}
