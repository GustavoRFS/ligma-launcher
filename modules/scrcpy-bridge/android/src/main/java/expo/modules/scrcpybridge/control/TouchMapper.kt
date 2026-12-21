package expo.modules.scrcpybridge.control

import android.graphics.RectF
import android.view.MotionEvent
import expo.modules.scrcpybridge.video.StreamInfo
import kotlin.math.roundToInt

/** Maps native view touch events onto the letterboxed video rectangle. */
internal class TouchMapper {
  private data class PointerPosition(val id: Long, val x: Int, val y: Int, val pressure: Float)

  private val activePointers = LinkedHashMap<Long, PointerPosition>()
  @Volatile private var streamInfo: StreamInfo? = null

  @Synchronized fun updateStreamInfo(info: StreamInfo): List<TouchAction> {
    val previousInfo = streamInfo
    val releases = if (previousInfo == null) {
      activePointers.clear()
      emptyList()
    } else {
      activePointers.values.map { pointer ->
        val normalizedX = pointer.x.toFloat() / previousInfo.width
        val normalizedY = pointer.y.toFloat() / previousInfo.height
        val updated = pointer.copy(
          x = (normalizedX * info.width).roundToInt().coerceIn(0, info.width - 1),
          y = (normalizedY * info.height).roundToInt().coerceIn(0, info.height - 1),
          pressure = 0f
        )
        updated.toTouchAction(MotionEvent.ACTION_UP, info, pressure = 0f)
      }.also { activePointers.clear() }
    }
    streamInfo = info
    return releases
  }

  @Synchronized fun hasActivePointers(): Boolean = activePointers.isNotEmpty()

  @Synchronized fun map(
    viewBounds: RectF,
    videoBounds: RectF,
    rotation: Int,
    event: MotionEvent
  ): List<TouchAction> {
    val info = streamInfo ?: return emptyList()
    // Scrcpy reports dimensions after rotating its captured display. A second coordinate
    // rotation would misalign input; reject unknown metadata and map into those dimensions.
    if (rotation !in SUPPORTED_ROTATIONS) return emptyList()
    if (viewBounds.isEmpty || videoBounds.isEmpty || !viewBounds.contains(videoBounds)) return emptyList()

    return when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> beginPointer(info, videoBounds, event, event.actionIndex, resetExisting = true)
      MotionEvent.ACTION_POINTER_DOWN -> beginPointer(info, videoBounds, event, event.actionIndex, resetExisting = false)
      MotionEvent.ACTION_MOVE -> movePointers(info, videoBounds, event)
      MotionEvent.ACTION_POINTER_UP, MotionEvent.ACTION_UP -> endPointer(info, videoBounds, event, event.actionIndex)
      MotionEvent.ACTION_CANCEL -> releaseAll()
      else -> emptyList()
    }
  }

  @Synchronized fun cancel(): List<TouchAction> = releaseAll()

  private fun beginPointer(
    info: StreamInfo,
    videoBounds: RectF,
    event: MotionEvent,
    index: Int,
    resetExisting: Boolean
  ): List<TouchAction> {
    val releases = if (resetExisting && activePointers.isNotEmpty()) releaseAll() else emptyList()
    if (activePointers.size >= MAX_POINTERS) return releases

    val position = mapPosition(info, videoBounds, event.getX(index), event.getY(index), requireInside = true)
      ?: return releases
    val pointerId = event.getPointerId(index).toLong()
    activePointers[pointerId] = position.copy(id = pointerId, pressure = event.getPressure(index).coerceIn(0f, 1f))
    return releases + activePointers.getValue(pointerId).toTouchAction(MotionEvent.ACTION_DOWN, info)
  }

  private fun movePointers(info: StreamInfo, videoBounds: RectF, event: MotionEvent): List<TouchAction> {
    if (activePointers.isEmpty()) return emptyList()
    val actions = ArrayList<TouchAction>(activePointers.size)
    val iterator = activePointers.entries.iterator()
    while (iterator.hasNext()) {
      val entry = iterator.next()
      val index = event.findPointerIndex(entry.key.toInt())
      if (index < 0) {
        actions += entry.value.toTouchAction(MotionEvent.ACTION_UP, info, pressure = 0f)
        iterator.remove()
        continue
      }
      val position = mapPosition(info, videoBounds, event.getX(index), event.getY(index), requireInside = false)
        ?: continue
      val updated = position.copy(id = entry.key, pressure = event.getPressure(index).coerceIn(0f, 1f))
      entry.setValue(updated)
      actions += updated.toTouchAction(MotionEvent.ACTION_MOVE, info)
    }
    return actions
  }

  private fun endPointer(info: StreamInfo, videoBounds: RectF, event: MotionEvent, index: Int): List<TouchAction> {
    val pointerId = event.getPointerId(index).toLong()
    val existing = activePointers[pointerId] ?: return emptyList()
    val latest = mapPosition(info, videoBounds, event.getX(index), event.getY(index), requireInside = false)
      ?.copy(id = pointerId, pressure = event.getPressure(index).coerceIn(0f, 1f))
      ?: existing
    activePointers.remove(pointerId)
    return listOf(latest.toTouchAction(MotionEvent.ACTION_UP, info))
  }

  private fun releaseAll(): List<TouchAction> {
    val info = streamInfo ?: run {
      activePointers.clear()
      return emptyList()
    }
    val actions = activePointers.values.map { it.toTouchAction(MotionEvent.ACTION_UP, info, pressure = 0f) }
    activePointers.clear()
    return actions
  }

  private fun mapPosition(
    info: StreamInfo,
    videoBounds: RectF,
    x: Float,
    y: Float,
    requireInside: Boolean
  ): PointerPosition? {
    if (requireInside && !videoBounds.contains(x, y)) return null
    val normalizedX = ((x - videoBounds.left) / videoBounds.width()).coerceIn(0f, 1f)
    val normalizedY = ((y - videoBounds.top) / videoBounds.height()).coerceIn(0f, 1f)
    return PointerPosition(
      id = -1,
      x = (normalizedX * (info.width - 1)).roundToInt().coerceIn(0, info.width - 1),
      y = (normalizedY * (info.height - 1)).roundToInt().coerceIn(0, info.height - 1),
      pressure = 1f
    )
  }

  private fun PointerPosition.toTouchAction(action: Int, info: StreamInfo, pressure: Float = this.pressure) =
    TouchAction(action, id, x, y, info.width, info.height, pressure)

  private companion object {
    const val MAX_POINTERS = 10
    val SUPPORTED_ROTATIONS = setOf(0, 90, 180, 270)
  }
}
