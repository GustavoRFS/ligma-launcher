package expo.modules.scrcpybridge.adb

import com.flyfishxu.kadb.Kadb
import com.flyfishxu.kadb.shell.AdbShellPacket
import com.flyfishxu.kadb.shell.AdbShellStream
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.io.PipedInputStream
import java.io.PipedOutputStream
import java.util.concurrent.atomic.AtomicBoolean

internal class KadbTargetConnection(
  private val adb: Kadb
) : TargetConnection {
  private val closed = AtomicBoolean(false)
  @Volatile private var cachedTargetInfo: TargetInfo? = null

  override suspend fun shell(command: String): ShellSession = withContext(Dispatchers.IO) {
    checkOpen()
    if (command.isBlank()) throw IllegalArgumentException("Shell command must not be blank")
    KadbShellSession(adb.openShell(command))
  }

  override suspend fun push(localFile: File, remotePath: String) = withContext(Dispatchers.IO) {
    checkOpen()
    require(localFile.isFile) { "Local file does not exist" }
    require(remotePath.matches(Regex("/data/local/tmp/[A-Za-z0-9_.-]{1,120}"))) {
      "Remote path must be a file in the temporary directory"
    }
    adb.push(localFile, remotePath)
  }

  override suspend fun openLocalAbstractSocket(name: String): AdbSocketStream = withContext(Dispatchers.IO) {
    checkOpen()
    require(name.matches(Regex("[A-Za-z0-9_.-]{1,100}"))) { "Invalid local abstract socket name" }
    AdbLocalAbstractStream(adb.open("localabstract:$name"))
  }

  override suspend fun getTargetInfo(): TargetInfo = withContext(Dispatchers.IO) {
    checkOpen()
    cachedTargetInfo?.let { return@withContext it }
    val response = adb.shell("getprop ro.product.model")
    if (response.exitCode != 0) throw IOException("Target model query failed")
    TargetInfo(response.output.trim().ifBlank { "Android device" }).also { cachedTargetInfo = it }
  }

  override fun close() {
    if (closed.compareAndSet(false, true)) adb.close()
  }

  private fun checkOpen() {
    check(!closed.get()) { "ADB connection is closed" }
  }
}

private class KadbShellSession(
  private val shell: AdbShellStream
) : ShellSession {
  private val stdoutPipe = PipedInputStream(64 * 1024)
  private val stdoutWriter = PipedOutputStream(stdoutPipe)
  private val stderrPipe = PipedInputStream(64 * 1024)
  private val stderrWriter = PipedOutputStream(stderrPipe)
  private val exitCode = CompletableDeferred<Int>()
  private val closed = AtomicBoolean(false)

  override val stdout = stdoutPipe
  override val stderr = stderrPipe

  init {
    Thread({ readOutput() }, "scrcpy-adb-shell").apply {
      isDaemon = true
      start()
    }
  }

  override suspend fun awaitStarted() {
    // Kadb returns after ADB accepted the shell service, which is the start boundary.
  }

  override suspend fun awaitExit(): Int = exitCode.await()

  private fun readOutput() {
    try {
      while (!closed.get()) {
        when (val packet = shell.read()) {
          is AdbShellPacket.StdOut -> stdoutWriter.write(packet.payload)
          is AdbShellPacket.StdError -> stderrWriter.write(packet.payload)
          is AdbShellPacket.Exit -> {
            exitCode.complete(packet.payload.firstOrNull()?.toInt()?.and(0xff) ?: 1)
            return
          }
        }
      }
      exitCode.completeExceptionally(IOException("ADB shell session closed"))
    } catch (error: Throwable) {
      if (!closed.get()) exitCode.completeExceptionally(error)
    } finally {
      runCatching { stdoutWriter.close() }
      runCatching { stderrWriter.close() }
      runCatching { shell.close() }
    }
  }

  override fun close() {
    if (closed.compareAndSet(false, true)) {
      runCatching { shell.close() }
      runCatching { stdoutPipe.close() }
      runCatching { stderrPipe.close() }
      exitCode.completeExceptionally(IOException("ADB shell session closed"))
    }
  }
}
