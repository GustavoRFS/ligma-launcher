package expo.modules.scrcpybridge.control

import android.os.Handler
import android.os.HandlerThread
import java.io.Closeable
import java.io.OutputStream
import java.util.concurrent.atomic.AtomicBoolean

/** Keeps all framed control writes ordered and away from the Android UI thread. */
internal class ScrcpyControlSender(
  private val output: OutputStream,
  private val onError: (Throwable) -> Unit
) : Closeable {
  private val closed = AtomicBoolean(false)
  private val stopping = AtomicBoolean(false)
  private val thread = HandlerThread("scrcpy-control-sender").apply { start() }
  private val handler = Handler(thread.looper)

  fun send(actions: List<TouchAction>) {
    if (closed.get() || stopping.get() || actions.isEmpty()) return
    handler.post {
      if (closed.get()) return@post
      try {
        actions.forEach { ScrcpyControlProtocolV5.writeTouch(output, it) }
      } catch (error: Throwable) {
        if (!closed.get()) onError(error)
      }
    }
  }

  fun closeAfterDraining(onClosed: () -> Unit) {
    if (!stopping.compareAndSet(false, true)) {
      onClosed()
      return
    }
    handler.post {
      closed.set(true)
      thread.quitSafely()
      onClosed()
    }
  }

  override fun close() {
    stopping.set(true)
    if (!closed.compareAndSet(false, true)) return
    handler.removeCallbacksAndMessages(null)
    thread.quitSafely()
  }
}
