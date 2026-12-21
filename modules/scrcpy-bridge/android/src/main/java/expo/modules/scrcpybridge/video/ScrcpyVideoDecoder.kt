package expo.modules.scrcpybridge.video

import android.media.MediaCodec
import android.media.MediaFormat
import android.os.Handler
import android.os.HandlerThread
import android.view.Surface
import java.io.Closeable
import java.util.ArrayDeque
import java.util.concurrent.atomic.AtomicBoolean

internal class ScrcpyVideoDecoder(
  initialInfo: StreamInfo,
  initialSurface: Surface,
  private val onError: (code: String, message: String) -> Unit
) : Closeable {
  private val thread = HandlerThread("scrcpy-video-decoder").apply { start() }
  private val handler = Handler(thread.looper)
  private val queueLock = Any()
  private val packets = ArrayDeque<ScrcpyVideoPacket>()
  private val closed = AtomicBoolean(false)
  private val errorReported = AtomicBoolean(false)

  @Volatile private var streamInfo = initialInfo
  @Volatile private var surface: Surface? = initialSurface
  @Volatile private var reconfigurePending = false
  private var codec: MediaCodec? = null
  private var lastCodecConfig: ScrcpyVideoPacket? = null
  private var drainPosted = false
  private var awaitingKeyFrame = false

  init {
    handler.post {
      try {
        configureDecoder()
      } catch (error: Throwable) {
        reportError(error)
      }
    }
  }

  fun attach(newSurface: Surface) {
    if (closed.get()) return
    handler.post {
      if (closed.get() || !newSurface.isValid) return@post
      val previous = surface
      if (previous === newSurface && codec != null) return@post
      try {
        val currentCodec = codec
        if (currentCodec != null && previous?.isValid == true) {
          try {
            currentCodec.setOutputSurface(newSurface)
            surface = newSurface
          } catch (_: Throwable) {
            surface = newSurface
            configureDecoder()
          }
        } else {
          surface = newSurface
          configureDecoder()
        }
        postDrain()
      } catch (error: Throwable) {
        reportError(error)
      }
    }
  }

  fun detach(oldSurface: Surface) {
    if (closed.get()) return
    handler.post {
      if (surface !== oldSurface) return@post
      surface = null
      synchronized(queueLock) {
        packets.clear()
        awaitingKeyFrame = true
      }
      releaseCodec()
    }
  }

  fun updateStreamInfo(info: StreamInfo) {
    if (closed.get()) return
    val dimensionsChanged = streamInfo.width != info.width || streamInfo.height != info.height
    streamInfo = info
    if (!dimensionsChanged) return
    reconfigurePending = true
    synchronized(queueLock) {
      lastCodecConfig = null
      awaitingKeyFrame = false
      packets.clear()
    }
    handler.post {
      try {
        releaseCodec()
        configureDecoder()
        reconfigurePending = false
        postDrain()
      } catch (error: Throwable) {
        reportError(error)
      }
    }
  }

  fun queue(packet: ScrcpyVideoPacket) {
    if (closed.get()) return
    synchronized(queueLock) {
      if (closed.get()) return
      if (packet.isCodecConfig) {
        lastCodecConfig = packet
        packets.removeAll { it.isCodecConfig }
        packets.addFirst(packet)
      } else {
        if (awaitingKeyFrame && !packet.isKeyFrame) return
        val queuedFrames = packets.count { !it.isCodecConfig }
        if (queuedFrames >= MAX_QUEUED_PACKETS) {
          packets.removeAll { !it.isCodecConfig }
          awaitingKeyFrame = true
          if (!packet.isKeyFrame) return
        }
        if (packet.isKeyFrame) awaitingKeyFrame = false
        packets.addLast(packet)
      }
      if (!drainPosted) {
        drainPosted = true
        handler.post(::drainQueue)
      }
    }
  }

  private fun configureDecoder() {
    if (closed.get()) return
    val outputSurface = surface?.takeIf { it.isValid } ?: return
    releaseCodec()

    val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, streamInfo.width, streamInfo.height)
    val created = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
    try {
      created.configure(format, outputSurface, null, 0)
      created.start()
      codec = created
      lastCodecConfig?.let { config ->
        synchronized(queueLock) {
          if (packets.none { it.isCodecConfig }) packets.addFirst(config)
        }
      }
      postDrain()
    } catch (error: Throwable) {
      runCatching { created.release() }
      throw error
    }
  }

  private fun drainQueue() {
    try {
      while (!closed.get()) {
        if (reconfigurePending) return
        if (codec == null || surface?.isValid != true) return
        val packet = synchronized(queueLock) {
          if (packets.isEmpty()) null else packets.removeFirst()
        } ?: return
        decode(packet)
      }
    } catch (error: Throwable) {
      reportError(error)
    } finally {
      synchronized(queueLock) { drainPosted = false }
      if (!closed.get() && !reconfigurePending && codec != null && surface?.isValid == true && synchronized(queueLock) { packets.isNotEmpty() }) {
        postDrain()
      }
    }
  }

  private fun decode(packet: ScrcpyVideoPacket) {
    val currentCodec = codec ?: return
    var inputIndex = currentCodec.dequeueInputBuffer(INPUT_TIMEOUT_US)
    if (inputIndex < 0) {
      drainOutput(currentCodec)
      inputIndex = currentCodec.dequeueInputBuffer(INPUT_TIMEOUT_US)
      if (inputIndex < 0) {
        throw IllegalStateException("O MediaCodec não liberou um buffer para o vídeo recebido.")
      }
    }

    val inputBuffer = currentCodec.getInputBuffer(inputIndex)
      ?: throw IllegalStateException("MediaCodec returned an empty input buffer")
    inputBuffer.clear()
    if (packet.data.size > inputBuffer.remaining()) {
      currentCodec.queueInputBuffer(inputIndex, 0, 0, packet.presentationTimeUs, 0)
      throw IllegalArgumentException("H.264 packet exceeds the decoder input buffer")
    }
    inputBuffer.put(packet.data)
    val flags = if (packet.isCodecConfig) MediaCodec.BUFFER_FLAG_CODEC_CONFIG else 0
    currentCodec.queueInputBuffer(inputIndex, 0, packet.data.size, packet.presentationTimeUs, flags)
    drainOutput(currentCodec)
  }

  private fun drainOutput(currentCodec: MediaCodec) {
    val info = MediaCodec.BufferInfo()
    while (true) {
      when (val outputIndex = currentCodec.dequeueOutputBuffer(info, 0)) {
        MediaCodec.INFO_TRY_AGAIN_LATER -> return
        MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> Unit
        MediaCodec.INFO_OUTPUT_BUFFERS_CHANGED -> Unit
        else -> if (outputIndex >= 0) currentCodec.releaseOutputBuffer(outputIndex, true) else return
      }
    }
  }

  private fun postDrain() {
    synchronized(queueLock) {
      if (closed.get() || drainPosted || packets.isEmpty()) return
      drainPosted = true
      handler.post(::drainQueue)
    }
  }

  private fun releaseCodec() {
    val oldCodec = codec
    codec = null
    if (oldCodec != null) {
      runCatching { oldCodec.stop() }
      runCatching { oldCodec.release() }
    }
  }

  private fun reportError(error: Throwable) {
    if (!errorReported.compareAndSet(false, true)) return
    onError("SCRCPY_DECODE_ERROR", error.message?.take(240) ?: "Falha ao decodificar o vídeo scrcpy.")
    close()
  }

  override fun close() {
    if (!closed.compareAndSet(false, true)) return
    synchronized(queueLock) { packets.clear() }
    handler.post {
      releaseCodec()
      thread.quitSafely()
    }
  }

  private companion object {
    const val MAX_QUEUED_PACKETS = 3
    const val INPUT_TIMEOUT_US = 10_000L
  }
}
