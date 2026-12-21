package expo.modules.scrcpybridge.video

import java.io.EOFException
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.StandardCharsets

data class StreamInfo(
  val width: Int,
  val height: Int,
  /** scrcpy rotates the captured frames on the target; the client receives the resulting dimensions. */
  val rotation: Int = 0
)

data class ScrcpyVideoStreamHeader(
  val deviceName: String,
  val codec: String
)

sealed interface ScrcpyVideoMessage {
  data class Session(val info: StreamInfo, val clientResized: Boolean) : ScrcpyVideoMessage
  data class Packet(val packet: ScrcpyVideoPacket) : ScrcpyVideoMessage
}

data class ScrcpyVideoPacket(
  val presentationTimeUs: Long,
  val isCodecConfig: Boolean,
  val isKeyFrame: Boolean,
  val data: ByteArray
)

class ScrcpyProtocolException(message: String, cause: Throwable? = null) : Exception(message, cause)

object ScrcpyProtocolV5 {
  const val DEVICE_NAME_LENGTH = 64
  const val MAX_PACKET_BYTES = 16 * 1024 * 1024
  private const val PACKET_HEADER_LENGTH = 12
  private const val CODEC_H264 = 0x68323634
  private const val SESSION_FLAG = Long.MIN_VALUE
  private const val CONFIG_FLAG = 1L shl 62
  private const val KEY_FRAME_FLAG = 1L shl 61
  private const val PTS_MASK = KEY_FRAME_FLAG - 1
  private const val MAX_DIMENSION = 16_384
  private const val MAX_PIXELS = 100_000_000L

  /** Reads the fixed device-name field and the big-endian four-byte codec id. */
  fun readStreamHeader(input: InputStream): ScrcpyVideoStreamHeader {
    val nameBytes = ByteArray(DEVICE_NAME_LENGTH)
    readFully(input, nameBytes, "device metadata")
    val terminator = nameBytes.indexOf(0)
    val nameLength = if (terminator >= 0) terminator else nameBytes.size
    val deviceName = String(nameBytes, 0, nameLength, StandardCharsets.UTF_8)

    val codecBytes = ByteArray(4)
    readFully(input, codecBytes, "video codec metadata")
    val codecId = ByteBuffer.wrap(codecBytes).order(ByteOrder.BIG_ENDIAN).int
    if (codecId != CODEC_H264) {
      val printable = codecBytes.map { byte -> byte.toInt().toChar() }.joinToString("")
      throw ScrcpyProtocolException("Codec de vídeo não suportado: ${printable.filter { it.isLetterOrDigit() }}")
    }
    return ScrcpyVideoStreamHeader(deviceName, "h264")
  }

  /** Reads a bounded v5 video session header or one complete framed H.264 packet. */
  fun readVideoMessage(input: InputStream): ScrcpyVideoMessage? {
    val header = ByteArray(PACKET_HEADER_LENGTH)
    val first = input.read()
    if (first < 0) return null
    header[0] = first.toByte()
    try {
      readFully(input, header, 1, PACKET_HEADER_LENGTH - 1, "video packet header")
    } catch (error: EOFException) {
      throw ScrcpyProtocolException("Cabeçalho de vídeo incompleto.", error)
    }

    val ptsAndFlags = ByteBuffer.wrap(header, 0, 8).order(ByteOrder.BIG_ENDIAN).long
    if (ptsAndFlags and SESSION_FLAG != 0L) {
      if ((header[0].toInt() and 0x7f) != 0 || header[1].toInt() != 0 || header[2].toInt() != 0 ||
        (header[3].toInt() and 0xfe) != 0
      ) {
        throw ScrcpyProtocolException("Cabeçalho de sessão scrcpy inválido.")
      }
      val width = readInt(header, 4)
      val height = readInt(header, 8)
      validateDimensions(width, height)
      return ScrcpyVideoMessage.Session(
        StreamInfo(width, height),
        clientResized = header[3].toInt() and 1 != 0
      )
    }

    val packetLength = readUnsignedInt(header, 8)
    if (packetLength !in 1..MAX_PACKET_BYTES.toLong()) {
      throw ScrcpyProtocolException("Tamanho de pacote de vídeo inválido: $packetLength.")
    }
    val packet = ByteArray(packetLength.toInt())
    try {
      readFully(input, packet, "video frame")
    } catch (error: EOFException) {
      throw ScrcpyProtocolException("Quadro de vídeo incompleto.", error)
    }

    return ScrcpyVideoMessage.Packet(
      ScrcpyVideoPacket(
        presentationTimeUs = ptsAndFlags and PTS_MASK,
        isCodecConfig = ptsAndFlags and CONFIG_FLAG != 0L,
        isKeyFrame = ptsAndFlags and KEY_FRAME_FLAG != 0L,
        data = packet
      )
    )
  }

  fun readInitialSession(input: InputStream): StreamInfo {
    return when (val message = readVideoMessage(input)) {
      is ScrcpyVideoMessage.Session -> message.info
      is ScrcpyVideoMessage.Packet -> throw ScrcpyProtocolException("O primeiro pacote não contém metadados da sessão.")
      null -> throw EOFException("O servidor encerrou o fluxo antes dos metadados da sessão.")
    }
  }

  private fun validateDimensions(width: Int, height: Int) {
    if (width !in 1..MAX_DIMENSION || height !in 1..MAX_DIMENSION || width.toLong() * height > MAX_PIXELS) {
      throw ScrcpyProtocolException("Dimensões de vídeo inválidas: ${width}x$height.")
    }
  }

  private fun readInt(bytes: ByteArray, offset: Int): Int =
    ByteBuffer.wrap(bytes, offset, 4).order(ByteOrder.BIG_ENDIAN).int

  private fun readUnsignedInt(bytes: ByteArray, offset: Int): Long = readInt(bytes, offset).toLong() and 0xffff_ffffL

  private fun readFully(input: InputStream, buffer: ByteArray, label: String) =
    readFully(input, buffer, 0, buffer.size, label)

  private fun readFully(input: InputStream, buffer: ByteArray, offset: Int, length: Int, label: String) {
    var position = 0
    while (position < length) {
      val count = input.read(buffer, offset + position, length - position)
      if (count < 0) throw EOFException("EOF while reading $label")
      if (count == 0) continue
      position += count
    }
  }
}
