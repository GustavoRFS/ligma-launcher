package expo.modules.devicepolicy

import android.content.Context
import android.content.SharedPreferences

internal object LauncherPrefs {
  private const val NAME = "ligma_launcher"

  fun get(context: Context): SharedPreferences =
    context.getSharedPreferences(NAME, Context.MODE_PRIVATE)
}
