package expo.modules.scrcpybridge.control

import android.view.MotionEvent
import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.roundToInt

internal data class TouchAction(
  val action: Int,
  val pointerId: Long,
  val x: Int,
  val y: Int,
  val screenWidth: Int,
  val screenHeight: Int,
  val pressure: Float
)

/** Scrcpy v5.0.1 control-message serializer for INJECT_TOUCH_EVENT. */
internal object ScrcpyControlProtocolV5 {
  private const val TYPE_INJECT_TOUCH_EVENT = 2
  private const val TOUCH_PACKET_LENGTH = 32

  fun writeTouch(output: OutputStream, action: TouchAction) {
    output.write(encodeTouch(action))
    output.flush()
  }

  fun encodeTouch(action: TouchAction): ByteArray {
    require(action.action in setOf(
      MotionEvent.ACTION_DOWN,
      MotionEvent.ACTION_UP,
      MotionEvent.ACTION_MOVE
    )) { "Unsupported scrcpy touch action" }
    require(action.screenWidth in 1..0xffff && action.screenHeight in 1..0xffff) {
      "Scrcpy touch dimensions are outside the protocol range"
    }
    require(action.x in 0 until action.screenWidth && action.y in 0 until action.screenHeight) {
      "Scrcpy touch coordinates are outside the target display"
    }

    val pressure = (action.pressure.coerceIn(0f, 1f) * 0xffff).roundToInt()
    return ByteBuffer.allocate(TOUCH_PACKET_LENGTH)
      .order(ByteOrder.BIG_ENDIAN)
      .put(TYPE_INJECT_TOUCH_EVENT.toByte())
      .put(action.action.toByte())
      .putLong(action.pointerId)
      .putInt(action.x)
      .putInt(action.y)
      .putShort(action.screenWidth.toShort())
      .putShort(action.screenHeight.toShort())
      .putShort(pressure.toShort())
      .putInt(0) // actionButton: fingers do not send mouse buttons
      .putInt(0) // buttons
      .array()
  }
}
