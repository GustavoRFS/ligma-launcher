package expo.modules.scrcpybridge.adb

import com.flyfishxu.kadb.stream.AdbStream
import java.util.concurrent.atomic.AtomicBoolean

internal class AdbLocalAbstractStream(
  private val stream: AdbStream
) : AdbSocketStream {
  override val input = stream.source.inputStream()
  override val output = stream.sink.outputStream()
  private val closed = AtomicBoolean(false)

  override fun close() {
    if (closed.compareAndSet(false, true)) stream.close()
  }
}
