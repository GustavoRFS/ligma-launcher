package expo.modules.scrcpybridge.session

import android.content.Context
import expo.modules.scrcpybridge.adb.ScrcpyBridgeException
import expo.modules.scrcpybridge.adb.ShellSession
import expo.modules.scrcpybridge.adb.TargetConnection
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

internal class ScrcpyServerManager(context: Context) {
  private val appContext = context.applicationContext

  suspend fun start(connection: TargetConnection, sessionId: String): ShellSession {
    require(sessionId.matches(Regex("[0-9a-f]{8}"))) { "Invalid scrcpy session id" }
    val serverCopy = File.createTempFile("scrcpy-server-", ".jar", appContext.cacheDir)

    try {
      withContext(Dispatchers.IO) {
        appContext.assets.open(ASSET_NAME).use { input ->
          serverCopy.outputStream().use { output -> input.copyTo(output) }
        }
      }
      connection.push(serverCopy, REMOTE_SERVER_PATH)
    } catch (error: CancellationException) {
      throw error
    } catch (_: Throwable) {
      throw ScrcpyBridgeException("SCRCPY_START_FAILED", "Não foi possível enviar o servidor scrcpy ao aparelho.")
    } finally {
      serverCopy.delete()
    }

    val command = "CLASSPATH=$REMOTE_SERVER_PATH app_process / $SERVER_CLASS $VERSION " +
      "scid=$sessionId tunnel_forward=true video=true video_codec=h264 audio=false " +
      "video_bit_rate=8000000 max_size=1920 max_fps=60 control=true " +
      "send_device_meta=true send_stream_meta=true send_dummy_byte=false cleanup=false"

    try {
      return connection.shell(command).also { it.awaitStarted() }
    } catch (error: CancellationException) {
      throw error
    } catch (_: Throwable) {
      throw ScrcpyBridgeException("SCRCPY_START_FAILED", "O Android não iniciou o servidor scrcpy. Confira a versão do sistema e tente novamente.")
    }
  }

  private companion object {
    const val ASSET_NAME = "scrcpy-server"
    const val REMOTE_SERVER_PATH = "/data/local/tmp/scrcpy-server.jar"
    const val SERVER_CLASS = "com.genymobile.scrcpy.Server"
    const val VERSION = "5.0.1"
  }
}
