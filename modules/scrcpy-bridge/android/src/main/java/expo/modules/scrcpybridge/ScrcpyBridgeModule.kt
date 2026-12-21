package expo.modules.scrcpybridge

import android.os.Build
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Queues
import expo.modules.scrcpybridge.adb.AdbEndpoint
import expo.modules.scrcpybridge.adb.KadbHost
import expo.modules.scrcpybridge.adb.PairingEndpoint
import expo.modules.scrcpybridge.adb.ScrcpyBridgeException
import expo.modules.scrcpybridge.adb.TargetConnection
import expo.modules.scrcpybridge.session.ScrcpyServerManager
import expo.modules.scrcpybridge.session.ScrcpySessionManager
import expo.modules.scrcpybridge.view.ScrcpyStreamView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

class ScrcpyBridgeModule : Module() {
  private val connectionLock = Any()
  private val moduleScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private var adbHost: KadbHost? = null
  private var activeConnection: TargetConnection? = null
  private var activeSessionManager: ScrcpySessionManager? = null
  private var previousSystemBarsBehavior: Int? = null
  private var previousSystemUiVisibility: Int? = null

  override fun definition() = ModuleDefinition {
    Name("ScrcpyBridge")

    AsyncFunction("setImmersiveMode") { enabled: Boolean ->
      setImmersiveMode(enabled)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("pairTarget") { host: String, pairingPort: Int, pairingCode: String, promise: Promise ->
      moduleScope.launch {
        try {
          host().pair(PairingEndpoint(host.trim(), pairingPort), pairingCode)
          promise.resolve()
        } catch (error: Throwable) {
          reject(promise, error, "PAIRING_REJECTED", "Não foi possível concluir o pareamento.")
        }
      }
    }

    AsyncFunction("connectTarget") { host: String, connectionPort: Int, promise: Promise ->
      moduleScope.launch {
        var candidate: TargetConnection? = null
        try {
          synchronized(connectionLock) {
            if (activeConnection != null) {
              throw ScrcpyBridgeException("CONNECTION_ACTIVE", "Desconecte o aparelho atual antes de conectar outro.")
            }
          }

          candidate = host().connect(AdbEndpoint(host.trim(), connectionPort))
          val targetInfo = candidate.getTargetInfo()
          synchronized(connectionLock) {
            if (activeConnection != null) {
              throw ScrcpyBridgeException("CONNECTION_ACTIVE", "Desconecte o aparelho atual antes de conectar outro.")
            }
            activeConnection = candidate
            candidate = null
          }
          promise.resolve(mapOf("model" to targetInfo.model))
        } catch (error: Throwable) {
          candidate?.close()
          reject(promise, error, "ADB_CONNECT_FAILED", "Não foi possível conectar ao aparelho via ADB.")
        }
      }
    }

    AsyncFunction("startSession") { promise: Promise ->
      moduleScope.launch {
        try {
          val manager = synchronized(connectionLock) {
            val connection = activeConnection
              ?: throw ScrcpyBridgeException("ADB_CONNECT_FAILED", "Conecte primeiro o aparelho pela porta ADB de Depuração sem fio.")
            activeSessionManager ?: run {
              val context = appContext.reactContext
                ?: throw ScrcpyBridgeException("APP_CONTEXT_UNAVAILABLE", "O contexto do app não está disponível.")
              ScrcpySessionManager(connection, ScrcpyServerManager(context)).also { activeSessionManager = it }
            }
          }
          val sessionId = manager.start()
          promise.resolve(mapOf("sessionId" to sessionId))
        } catch (error: Throwable) {
          reject(promise, error, "SCRCPY_START_FAILED", "Não foi possível iniciar o scrcpy no aparelho.")
        }
      }
    }

    AsyncFunction("disconnect") { promise: Promise ->
      moduleScope.launch {
        val resources = synchronized(connectionLock) {
          val sessionManager = activeSessionManager
          val connection = activeConnection
          activeSessionManager = null
          activeConnection = null
          sessionManager to connection
        }
        try {
          resources.first?.disconnect()
        } catch (_: Throwable) {
          // Disconnect is intentionally idempotent; close every remaining ADB resource below.
        } finally {
          runCatching { resources.second?.close() }
        }
        promise.resolve()
      }
    }

    View(ScrcpyStreamView::class) {
      Events("onStreamInfo", "onStreamError", "onStreamStateChange")

      Prop("sessionId") { view: ScrcpyStreamView, sessionId: String? ->
        view.bindSession(
          sessionId,
          onSurfaceAvailable = { id, surface, listener ->
            synchronized(connectionLock) { activeSessionManager }
              ?.attachSurface(id, surface, listener) == true
          },
          onSurfaceDestroyed = { id, surface, listener ->
            synchronized(connectionLock) { activeSessionManager }
              ?.detachSurface(id, surface, listener)
          },
          onTouch = { id, actions ->
            synchronized(connectionLock) { activeSessionManager }
              ?.sendTouch(id, actions)
          },
          onRemoved = { id ->
            synchronized(connectionLock) {
              val manager = activeSessionManager
              if (manager?.endSessionFromView(id) == true) activeSessionManager = null
            }
          }
        )
      }
    }

    OnDestroy {
      moduleScope.cancel()
      synchronized(connectionLock) {
        activeSessionManager?.closeNow()
        activeSessionManager = null
        activeConnection?.close()
        activeConnection = null
      }
    }
  }

  private fun host(): KadbHost {
    synchronized(connectionLock) {
      adbHost?.let { return it }
      val context = appContext.reactContext
        ?: throw ScrcpyBridgeException("APP_CONTEXT_UNAVAILABLE", "O contexto do app não está disponível.")
      return KadbHost(context).also { adbHost = it }
    }
  }

  private fun setImmersiveMode(enabled: Boolean) {
    val activity = appContext.currentActivity ?: return
    val window = activity.window

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val controller = window.insetsController ?: return
      if (enabled) {
        if (previousSystemBarsBehavior == null) {
          previousSystemBarsBehavior = controller.systemBarsBehavior
        }
        controller.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsets.Type.systemBars())
      } else {
        controller.show(WindowInsets.Type.systemBars())
        previousSystemBarsBehavior?.let { controller.systemBarsBehavior = it }
        previousSystemBarsBehavior = null
      }
      return
    }

    val decorView = window.decorView
    if (enabled) {
      if (previousSystemUiVisibility == null) {
        previousSystemUiVisibility = decorView.systemUiVisibility
      }
      decorView.systemUiVisibility = (
        View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
          View.SYSTEM_UI_FLAG_FULLSCREEN or
          View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
          View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
          View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
          View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
        )
    } else {
      previousSystemUiVisibility?.let { decorView.systemUiVisibility = it }
      previousSystemUiVisibility = null
    }
  }

  private fun reject(promise: Promise, error: Throwable, fallbackCode: String, fallbackMessage: String) {
    if (error is CodedException) {
      promise.reject(error)
    } else {
      promise.reject(fallbackCode, fallbackMessage, null)
    }
  }
}
