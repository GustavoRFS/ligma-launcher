package expo.modules.scrcpybridge.session

import expo.modules.scrcpybridge.adb.AdbSocketStream
import expo.modules.scrcpybridge.adb.ScrcpyBridgeException
import expo.modules.scrcpybridge.adb.ShellSession
import expo.modules.scrcpybridge.adb.TargetConnection
import expo.modules.scrcpybridge.control.ScrcpyControlSender
import expo.modules.scrcpybridge.control.TouchAction
import expo.modules.scrcpybridge.video.ScrcpyProtocolException
import expo.modules.scrcpybridge.video.ScrcpyProtocolV5
import expo.modules.scrcpybridge.video.ScrcpyVideoDecoder
import expo.modules.scrcpybridge.video.ScrcpyVideoMessage
import expo.modules.scrcpybridge.video.StreamInfo
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.InputStream
import java.io.EOFException
import java.security.SecureRandom
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

interface ScrcpySessionListener {
  fun onStreamInfo(info: StreamInfo, deviceName: String)
  fun onStreamError(code: String, message: String)
  fun onStreamStateChange(state: String)
}

internal class ScrcpySessionManager(
  private val connection: TargetConnection,
  private val serverManager: ScrcpyServerManager
) {
  private val startStopLock = Mutex()
  private val stateLock = Any()
  private val workerScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  @Volatile private var activeSession: ActiveSession? = null
  @Volatile private var lastFailure: SessionFailure? = null

  suspend fun start(): String = startStopLock.withLock {
    synchronized(stateLock) {
      if (activeSession != null) {
        throw ScrcpyBridgeException("SESSION_ACTIVE", "A sessão scrcpy atual ainda está ativa.")
      }
    }

    val sessionId = newSessionId()
    var server: ShellSession? = null
    var video: AdbSocketStream? = null
    var control: AdbSocketStream? = null
    var logs: ServerLogs? = null
    var logJobs: List<kotlinx.coroutines.Job> = emptyList()
    var serverExit: kotlinx.coroutines.Deferred<Int>? = null

    try {
      val runningServer = serverManager.start(connection, sessionId)
      server = runningServer
      val logBuffer = ServerLogs()
      logs = logBuffer
      logJobs = listOf(
        workerScope.launch { runningServer.stdout.copyToLogs(logBuffer) },
        workerScope.launch { runningServer.stderr.copyToLogs(logBuffer) }
      )
      val runningServerExit = workerScope.async { runningServer.awaitExit() }
      serverExit = runningServerExit

      // DesktopConnection accepts video first and control second when audio is disabled.
      video = openSocket("scrcpy_$sessionId", "vídeo", runningServerExit, logBuffer)
      control = openSocket("scrcpy_$sessionId", "controle", runningServerExit, logBuffer)
      currentCoroutineContext().ensureActive()

      val videoSocket = requireNotNull(video)
      val controlSocket = requireNotNull(control)
      val ready = ActiveSession(sessionId, runningServer, videoSocket, controlSocket, logJobs, runningServerExit)
      ready.controlSender = ScrcpyControlSender(controlSocket.output) { error ->
        failSession(ready, "SCRCPY_STREAM_CLOSED", error.message?.take(240) ?: "A conexão de controle foi encerrada.")
      }
      synchronized(stateLock) {
        if (activeSession != null) {
          throw ScrcpyBridgeException("SESSION_ACTIVE", "A sessão scrcpy atual ainda está ativa.")
        }
        activeSession = ready
        lastFailure = null
      }
      ready.videoJob = workerScope.launch { readVideoStream(ready) }
      ready.serverMonitor = workerScope.launch {
        try {
          runningServerExit.await()
          failSession(ready, "SCRCPY_STREAM_CLOSED", "O servidor scrcpy encerrou a sessão.")
        } catch (_: CancellationException) {
          // Normal when the session is disconnected.
        } catch (_: Throwable) {
          failSession(ready, "SCRCPY_STREAM_CLOSED", "A conexão com o servidor scrcpy foi encerrada.")
        }
      }
      server = null
      video = null
      control = null
      logJobs = emptyList()
      serverExit = null
      sessionId
    } catch (error: CancellationException) {
      closeResources(video, control, server, logJobs, serverExit)
      throw error
    } catch (error: ScrcpyBridgeException) {
      closeResources(video, control, server, logJobs, serverExit)
      throw error
    } catch (_: Throwable) {
      val details = logs?.usefulMessage()
      closeResources(video, control, server, logJobs, serverExit)
      val suffix = details?.let { " Detalhe: $it" }.orEmpty()
      throw ScrcpyBridgeException("SCRCPY_START_FAILED", "Não foi possível abrir os canais de vídeo e controle.$suffix")
    }
  }

  suspend fun disconnect() = startStopLock.withLock {
    closeNow()
  }

  fun closeNow() {
    val session = synchronized(stateLock) {
      activeSession.also {
        activeSession = null
        lastFailure = null
      }
    }
    session?.close()
    workerScope.cancel()
  }

  fun attachSurface(sessionId: String, surface: android.view.Surface, listener: ScrcpySessionListener): Boolean {
    val session = activeSession?.takeIf { it.id == sessionId }
    if (session == null) {
      val failure = lastFailure?.takeIf { it.sessionId == sessionId } ?: return false
      listener.onStreamError(failure.code, failure.message)
      listener.onStreamStateChange("error")
      return true
    }
    session.listener = listener
    session.surfaceGate.set(surface)
    session.decoder?.attach(surface)
    session.streamInfo?.let { listener.onStreamInfo(it, session.deviceName.orEmpty()) }
    listener.onStreamStateChange(session.state)
    return true
  }

  fun detachSurface(sessionId: String, surface: android.view.Surface, listener: ScrcpySessionListener) {
    val session = activeSession?.takeIf { it.id == sessionId } ?: return
    if (session.listener !== listener) return
    session.listener = null
    session.surfaceGate.clear(surface)
    session.decoder?.detach(surface)
  }

  fun sendTouch(sessionId: String, actions: List<TouchAction>) {
    val session = activeSession?.takeIf { it.id == sessionId } ?: return
    session.controlSender?.send(actions)
  }

  fun endSessionFromView(sessionId: String): Boolean {
    val session = synchronized(stateLock) {
      activeSession?.takeIf { it.id == sessionId }?.also {
        activeSession = null
        lastFailure = null
      }
    } ?: return false
    session.closeAfterControlDrain()
    workerScope.cancel()
    return true
  }

  private suspend fun openSocket(
    name: String,
    channel: String,
    serverExit: kotlinx.coroutines.Deferred<Int>,
    logs: ServerLogs
  ): AdbSocketStream {
    var lastError: Throwable? = null
    repeat(SOCKET_START_ATTEMPTS) {
      if (serverExit.isCompleted) {
        throw ScrcpyBridgeException(
          "SCRCPY_START_FAILED",
          "O servidor scrcpy encerrou antes de abrir o canal de $channel.${logs.usefulMessage()?.let { " $it" }.orEmpty()}"
        )
      }
      try {
        return connection.openLocalAbstractSocket(name)
      } catch (error: CancellationException) {
        throw error
      } catch (error: Throwable) {
        lastError = error
        delay(SOCKET_RETRY_DELAY_MS)
      }
    }
    val detail = logs.usefulMessage() ?: if (lastError != null) "Verifique se o ADB continua conectado." else ""
    throw ScrcpyBridgeException("SCRCPY_START_FAILED", "Tempo esgotado ao abrir o canal de $channel. $detail".trim())
  }

  private fun newSessionId(): String = String.format(Locale.ROOT, "%08x", secureRandom.nextInt(Int.MAX_VALUE))

  private suspend fun readVideoStream(session: ActiveSession) {
    try {
      val header = ScrcpyProtocolV5.readStreamHeader(session.video.input)
      session.deviceName = header.deviceName
      val initialInfo = ScrcpyProtocolV5.readInitialSession(session.video.input)
      publishStreamInfo(session, initialInfo)

      while (!session.isClosed()) {
        when (val message = ScrcpyProtocolV5.readVideoMessage(session.video.input)) {
          null -> throw EOFException("O fluxo de vídeo foi encerrado pelo aparelho.")
          is ScrcpyVideoMessage.Session -> publishStreamInfo(session, message.info)
          is ScrcpyVideoMessage.Packet -> {
            var decoder = session.decoder
            if (decoder == null) {
              val surface = session.surfaceGate.awaitSurface()
              currentCoroutineContext().ensureActive()
              decoder = synchronized(session.decoderLock) {
                session.decoder ?: ScrcpyVideoDecoder(session.streamInfo ?: initialInfo, surface) { code, detail ->
                  workerScope.launch { failSession(session, code, detail) }
                }.also { session.decoder = it }
              }
              decoder.attach(surface)
              session.state = "streaming"
              session.listener?.onStreamStateChange("streaming")
            }
            decoder.queue(message.packet)
          }
        }
      }
    } catch (_: CancellationException) {
      // Expected when disconnect closes the active session.
    } catch (error: ScrcpyProtocolException) {
      failSession(session, "SCRCPY_PROTOCOL_ERROR", error.message ?: "O fluxo scrcpy recebido é inválido.")
    } catch (error: EOFException) {
      failSession(session, "SCRCPY_STREAM_CLOSED", error.message ?: "O aparelho encerrou o fluxo scrcpy.")
    } catch (_: Throwable) {
      failSession(session, "SCRCPY_STREAM_CLOSED", "A conexão de vídeo com o aparelho foi encerrada.")
    }
  }

  private fun publishStreamInfo(session: ActiveSession, info: StreamInfo) {
    session.streamInfo = info
    session.decoder?.updateStreamInfo(info)
    session.listener?.onStreamInfo(info, session.deviceName.orEmpty())
  }

  private fun failSession(session: ActiveSession, code: String, message: String) {
    session.listener?.onStreamError(code, message)
    session.listener?.onStreamStateChange("error")
    session.state = "error"
    val shouldClose = synchronized(stateLock) {
      if (activeSession === session) {
        activeSession = null
        lastFailure = SessionFailure(session.id, code, message)
        true
      } else {
        false
      }
    }
    if (shouldClose) session.close()
  }

  private data class SessionFailure(val sessionId: String, val code: String, val message: String)

  private fun closeResources(
    video: AdbSocketStream?,
    control: AdbSocketStream?,
    server: ShellSession?,
    logJobs: List<kotlinx.coroutines.Job>,
    serverExit: kotlinx.coroutines.Deferred<Int>?
  ) {
    runCatching { video?.close() }
    runCatching { control?.close() }
    runCatching { server?.close() }
    logJobs.forEach { it.cancel() }
    serverExit?.cancel()
  }

  private class ActiveSession(
    val id: String,
    val server: ShellSession,
    val video: AdbSocketStream,
    val control: AdbSocketStream,
    val logJobs: List<kotlinx.coroutines.Job>,
    val serverExit: kotlinx.coroutines.Deferred<Int>
  ) {
    private val closed = AtomicBoolean(false)
    val decoderLock = Any()
    val surfaceGate = SurfaceGate()
    @Volatile var controlSender: ScrcpyControlSender? = null
    @Volatile var decoder: ScrcpyVideoDecoder? = null
    @Volatile var listener: ScrcpySessionListener? = null
    @Volatile var streamInfo: StreamInfo? = null
    @Volatile var deviceName: String? = null
    @Volatile var state: String = "starting"
    @Volatile var videoJob: kotlinx.coroutines.Job? = null
    @Volatile var serverMonitor: kotlinx.coroutines.Job? = null

    fun isClosed(): Boolean = closed.get()

    fun close() {
      if (!closed.compareAndSet(false, true)) return
      closeResources(closeControlSender = true)
    }

    fun closeAfterControlDrain() {
      if (!closed.compareAndSet(false, true)) return
      val sender = controlSender
      if (sender == null) {
        closeResources(closeControlSender = false)
      } else {
        sender.closeAfterDraining { closeResources(closeControlSender = false) }
      }
    }

    private fun closeResources(closeControlSender: Boolean) {
      if (closeControlSender) runCatching { controlSender?.close() }
      runCatching { decoder?.close() }
      runCatching { video.close() }
      runCatching { control.close() }
      runCatching { server.close() }
      logJobs.forEach { it.cancel() }
      videoJob?.cancel()
      serverMonitor?.cancel()
      serverExit.cancel()
    }
  }

  private class SurfaceGate {
    private var surface: android.view.Surface? = null
    private var changed = CompletableDeferred<android.view.Surface?>()

    @Synchronized fun set(value: android.view.Surface) {
      surface = value
      changed.complete(value)
    }

    @Synchronized fun clear(value: android.view.Surface) {
      if (surface === value) {
        surface = null
        changed.complete(null)
        changed = CompletableDeferred()
      }
    }

    suspend fun awaitSurface(): android.view.Surface {
      while (true) {
        val (current, signal) = synchronized(this) { surface to changed }
        if (current?.isValid == true) return current
        signal.await()
      }
    }
  }

  private class ServerLogs {
    private val buffer = StringBuilder()
    private val lock = Any()

    fun append(bytes: ByteArray, count: Int) {
      synchronized(lock) {
        val remaining = MAX_LOG_CHARS - buffer.length
        if (remaining > 0) buffer.append(String(bytes, 0, count, Charsets.UTF_8).take(remaining))
      }
    }

    fun usefulMessage(): String? = synchronized(lock) {
      buffer.toString()
        .lineSequence()
        .map { line -> line.filter { !it.isISOControl() || it == '\t' }.trim() }
        .lastOrNull { it.isNotBlank() }
        ?.take(MAX_ERROR_CHARS)
    }

    private companion object {
      const val MAX_LOG_CHARS = 8192
      const val MAX_ERROR_CHARS = 240
    }
  }

  private suspend fun InputStream.copyToLogs(logs: ServerLogs) {
    val bytes = ByteArray(1024)
    try {
      while (true) {
        val count = read(bytes)
        if (count < 0) return
        if (count > 0) logs.append(bytes, count)
      }
    } catch (_: Throwable) {
      // Closing a shell session closes its pipes; this is expected during teardown.
    } finally {
      runCatching { close() }
    }
  }

  private companion object {
    const val SOCKET_START_ATTEMPTS = 40
    const val SOCKET_RETRY_DELAY_MS = 100L
    val secureRandom = SecureRandom()
  }
}
