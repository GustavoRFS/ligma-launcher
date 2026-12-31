package expo.modules.devicepolicy

import android.app.AppOpsManager
import android.app.admin.DevicePolicyManager
import android.app.role.RoleManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.ActivityNotFoundException
import android.content.pm.LauncherApps
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.util.Base64
import android.os.Process
import android.os.UserHandle
import android.provider.Settings
import android.app.usage.UsageStatsManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject
import java.util.Calendar
import java.io.ByteArrayOutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket

class DevicePolicyModule : Module() {
  private fun context(): Context = requireNotNull(appContext.reactContext)
  private fun admin() = ComponentName(context(), BlockAdminReceiver::class.java)
  private fun dpm() = context().getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager
  private val prefs get() = LauncherPrefs.get(context())

  override fun definition() = ModuleDefinition {
    Name("DevicePolicy")
    Events("homeIntent")

    OnNewIntent { intent ->
      if (intent.action == Intent.ACTION_MAIN && intent.hasCategory(Intent.CATEGORY_HOME)) {
        sendEvent("homeIntent", mapOf("source" to "system"))
      }
    }

    AsyncFunction("loadConfig") {
      val value = prefs.getString("config", null) ?: return@AsyncFunction null
      JSONObject(value).toMap()
    }

    AsyncFunction("saveConfig") { value: Map<String, Any?> ->
      prefs.edit().putString("config", JSONObject(value).toString()).apply()
    }

    AsyncFunction("listApps") {
      val packageManager = context().packageManager
      val launcherApps = context().getSystemService(Context.LAUNCHER_APPS_SERVICE) as LauncherApps
      launcherApps.getActivityList(null, Process.myUserHandle())
        .map { it.applicationInfo }
        .distinctBy { it.packageName }
        .filter { it.packageName != context().packageName }
        .map { app ->
          val iconBitmap = Bitmap.createBitmap(96, 96, Bitmap.Config.ARGB_8888)
          val drawable = app.loadIcon(packageManager)
          drawable.setBounds(0, 0, iconBitmap.width, iconBitmap.height)
          drawable.draw(Canvas(iconBitmap))
          val bytes = ByteArrayOutputStream().use { output ->
            iconBitmap.compress(Bitmap.CompressFormat.PNG, 100, output)
            output.toByteArray()
          }
          iconBitmap.recycle()
          mapOf(
            "packageName" to app.packageName,
            "label" to packageManager.getApplicationLabel(app).toString(),
            "icon" to "data:image/png;base64,${Base64.encodeToString(bytes, Base64.NO_WRAP)}"
          )
        }
        .sortedBy { (it["label"] as String).lowercase() }
    }

    AsyncFunction("getTodayUsage") {
      val calendar = Calendar.getInstance().apply {
        set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
      }
      val start = calendar.timeInMillis
      val end = System.currentTimeMillis()
      val service = context().getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
      (service.queryUsageStats(UsageStatsManager.INTERVAL_DAILY, start, end) ?: emptyList())
        .groupBy { it.packageName }
        .mapValues { (_, entries) -> entries.sumOf { it.totalTimeInForeground } }
    }

    AsyncFunction("setSuspendedPackages") { requested: List<String> ->
      if (!dpm().isDeviceOwnerApp(context().packageName)) throw IllegalStateException("O app ainda não é Device Owner.")
      val safe = requested.distinct().filter { it != context().packageName }
      val previous = prefs.getStringSet("suspended", emptySet()).orEmpty()
      val remove = previous - safe.toSet()
      val failedToResume = if (remove.isNotEmpty()) dpm().setPackagesSuspended(admin(), remove.toTypedArray(), false).toSet() else emptySet()
      val failedToSuspend = if (safe.isNotEmpty()) dpm().setPackagesSuspended(admin(), safe.toTypedArray(), true).toSet() else emptySet()
      val failed = failedToResume + failedToSuspend
      val actuallySuspended = (safe - failedToSuspend) + (remove intersect failedToResume)
      prefs.edit().putStringSet("suspended", actuallySuspended.toSet()).apply()
      failed.toList()
    }

    AsyncFunction("isSuspended") { packageName: String ->
      if (!dpm().isDeviceOwnerApp(context().packageName)) return@AsyncFunction false
      dpm().isPackageSuspended(admin(), packageName)
    }

    AsyncFunction("launchApp") { packageName: String ->
      if (dpm().isDeviceOwnerApp(context().packageName) && dpm().isPackageSuspended(admin(), packageName)) return@AsyncFunction false
      val intent = context().packageManager.getLaunchIntentForPackage(packageName) ?: return@AsyncFunction false
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context().startActivity(intent)
      true
    }

    AsyncFunction("pingHost") { ip: String, timeoutMs: Int ->
      require(timeoutMs in 250..5000) { "O tempo limite do ping deve ficar entre 250 e 5000 ms." }
      try {
        val address = InetAddress.getByName(ip)
        // A generic reachability response can come from another service or
        // Android's TCP Echo fallback. The Ligma host is Proxmox, so require
        // its management service (HTTPS, port 8006) to accept a TCP connection.
        val reachable = address.isReachable(timeoutMs)
        if (!reachable) return@AsyncFunction false
        Socket().use { socket ->
          socket.connect(InetSocketAddress(address, 8006), timeoutMs)
        }
        true
      } catch (_: Exception) {
        false
      }
    }

    Function("isVpnActive") {
      val connectivity = context().getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
      connectivity.allNetworks.any { network ->
        connectivity.getNetworkCapabilities(network)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true
      }
    }

    AsyncFunction("setTailscaleVpn") { connect: Boolean ->
      val action = if (connect) "com.tailscale.ipn.CONNECT_VPN" else "com.tailscale.ipn.DISCONNECT_VPN"
      val intent = Intent(action).apply {
        setClassName("com.tailscale.ipn", "com.tailscale.ipn.AutomationActivity")
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      try {
        context().startActivity(intent)
        true
      } catch (_: ActivityNotFoundException) {
        false
      }
    }

    AsyncFunction("openUsageAccessSettings") {
      context().startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    AsyncFunction("startMonitoring") {
      val intent = Intent(context(), UsageMonitorService::class.java)
      if (android.os.Build.VERSION.SDK_INT >= 26) context().startForegroundService(intent) else context().startService(intent)
      Unit
    }

    Function("isHomeApp") {
      val roles = if (android.os.Build.VERSION.SDK_INT >= 29) context().getSystemService(RoleManager::class.java) else null
      val roleHeld = roles?.let { it.isRoleAvailable(RoleManager.ROLE_HOME) && it.isRoleHeld(RoleManager.ROLE_HOME) } ?: false
      roleHeld || run {
        val homeIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addCategory(Intent.CATEGORY_DEFAULT)
        context().packageManager.resolveActivity(homeIntent, 0)?.activityInfo?.packageName == context().packageName
      }
    }

    Function("canInstallPackages") {
      android.os.Build.VERSION.SDK_INT < 26 || context().packageManager.canRequestPackageInstalls()
    }

    AsyncFunction("requestHomeRole") { forcePrompt: Boolean ->
      val androidContext = context()
      val homeActivity = androidContext.packageManager.resolveActivity(
        Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setPackage(androidContext.packageName), 0
      )?.activityInfo?.let { ComponentName(it.packageName, it.name) } ?: return@AsyncFunction false
      val homeFilter = IntentFilter(Intent.ACTION_MAIN).apply {
        addCategory(Intent.CATEGORY_HOME)
        addCategory(Intent.CATEGORY_DEFAULT)
      }
      val policy = dpm()
      if (policy.isDeviceOwnerApp(androidContext.packageName)) {
        policy.addPersistentPreferredActivity(admin(), homeFilter, homeActivity)
        return@AsyncFunction true
      }
      val requestAlreadyShown = prefs.getBoolean("home_role_request_shown", false)
      if (!forcePrompt && requestAlreadyShown) return@AsyncFunction false
      prefs.edit().putBoolean("home_role_request_shown", true).apply()
      if (android.os.Build.VERSION.SDK_INT >= 29) {
        val roles = androidContext.getSystemService(RoleManager::class.java)
        if (roles.isRoleAvailable(RoleManager.ROLE_HOME)) {
          val activity = this@DevicePolicyModule.appContext.activityProvider?.currentActivity ?: return@AsyncFunction false
          @Suppress("DEPRECATION")
          activity.startActivityForResult(roles.createRequestRoleIntent(RoleManager.ROLE_HOME), 4721)
          return@AsyncFunction false
        }
      }
      androidContext.startActivity(Intent(Settings.ACTION_HOME_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      false
    }

    AsyncFunction("releaseDeviceOwner") {
      val policy = dpm()
      if (!policy.isDeviceOwnerApp(context().packageName)) return@AsyncFunction false
      val suspended = prefs.getStringSet("suspended", emptySet()).orEmpty()
      if (suspended.isNotEmpty()) policy.setPackagesSuspended(admin(), suspended.toTypedArray(), false)
      prefs.edit().putStringSet("suspended", emptySet()).apply()
      context().stopService(Intent(context(), UsageMonitorService::class.java))
      policy.clearPackagePersistentPreferredActivities(admin(), context().packageName)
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
