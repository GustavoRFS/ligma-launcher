package expo.modules.scrcpybridge.view

import android.content.Context
import android.graphics.Color
import android.graphics.RectF
import android.view.Gravity
import android.view.MotionEvent
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.widget.FrameLayout
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import expo.modules.scrcpybridge.control.TouchAction
import expo.modules.scrcpybridge.control.TouchMapper
import expo.modules.scrcpybridge.session.ScrcpySessionListener
import expo.modules.scrcpybridge.video.StreamInfo

class ScrcpyStreamView(context: Context, appContext: AppContext) : ExpoView(context, appContext), ScrcpySessionListener {
  private val onStreamInfo by EventDispatcher<Map<String, Any>>()
  private val onStreamError by EventDispatcher<Map<String, Any>>()
  private val onStreamStateChange by EventDispatcher<Map<String, Any>>()
  private val surfaceView = SurfaceView(context)
  private val surfaceContainer = FrameLayout(context)
  private val touchMapper = TouchMapper()

  private var sessionId: String? = null
  private var surface: Surface? = null
  private var streamInfo: StreamInfo? = null
  private var isAttachedToSession = false
  private var attachSurface: ((String, Surface, ScrcpySessionListener) -> Boolean)? = null
  private var detachSurface: ((String, Surface, ScrcpySessionListener) -> Unit)? = null
  private var forwardTouch: ((String, List<TouchAction>) -> Unit)? = null
  private var onViewRemoved: ((String) -> Unit)? = null

  init {
    setBackgroundColor(Color.BLACK)
    surfaceContainer.setBackgroundColor(Color.BLACK)
    addView(surfaceContainer, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    surfaceContainer.addView(
      surfaceView,
      FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT, Gravity.CENTER)
    )
    surfaceView.holder.addCallback(object : SurfaceHolder.Callback {
      override fun surfaceCreated(holder: SurfaceHolder) {
        surface = holder.surface
        attachToSessionIfReady()
      }

      override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) = Unit

      override fun surfaceDestroyed(holder: SurfaceHolder) {
        detachFromSession()
        surface = null
      }
    })
  }

  internal fun bindSession(
    id: String?,
    onSurfaceAvailable: (String, Surface, ScrcpySessionListener) -> Boolean,
    onSurfaceDestroyed: (String, Surface, ScrcpySessionListener) -> Unit,
    onTouch: (String, List<TouchAction>) -> Unit,
    onRemoved: (String) -> Unit
  ) {
    if (sessionId != id) {
      sendTouchActions(touchMapper.cancel())
      detachFromSession()
    }
    sessionId = id
    attachSurface = onSurfaceAvailable
    detachSurface = onSurfaceDestroyed
    forwardTouch = onTouch
    onViewRemoved = onRemoved
    attachToSessionIfReady()
  }

  override fun onStreamInfo(info: StreamInfo, deviceName: String) {
    post {
      sendTouchActions(touchMapper.updateStreamInfo(info))
      streamInfo = info
      updateSurfaceSize()
      onStreamInfo(
        mapOf(
          "width" to info.width,
          "height" to info.height,
          "rotation" to info.rotation,
          "deviceName" to deviceName
        )
      )
    }
  }

  override fun onStreamError(code: String, message: String) {
    post {
      sendTouchActions(touchMapper.cancel())
      onStreamError(mapOf("code" to code, "message" to message))
    }
  }

  override fun onStreamStateChange(state: String) {
    post { onStreamStateChange(mapOf("state" to state)) }
  }

  override fun onDetachedFromWindow() {
    sendTouchActions(touchMapper.cancel())
    detachFromSession()
    sessionId?.let { onViewRemoved?.invoke(it) }
    super.onDetachedFromWindow()
  }

  override fun onInterceptTouchEvent(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_DOWN) {
      val bounds = videoBounds()
      return streamInfo != null && bounds.contains(event.x, event.y)
    }
    return touchMapper.hasActivePointers()
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    val info = streamInfo ?: return false
    val actions = touchMapper.map(
      RectF(0f, 0f, width.toFloat(), height.toFloat()),
      videoBounds(),
      info.rotation,
      event
    )
    sendTouchActions(actions)
    return touchMapper.hasActivePointers() || event.actionMasked == MotionEvent.ACTION_UP ||
      event.actionMasked == MotionEvent.ACTION_CANCEL
  }

  override fun onSizeChanged(width: Int, height: Int, oldWidth: Int, oldHeight: Int) {
    super.onSizeChanged(width, height, oldWidth, oldHeight)
    updateSurfaceSize()
  }

  internal fun videoBounds(): RectF = RectF(
    (surfaceContainer.left + surfaceView.left).toFloat(),
    (surfaceContainer.top + surfaceView.top).toFloat(),
    (surfaceContainer.left + surfaceView.right).toFloat(),
    (surfaceContainer.top + surfaceView.bottom).toFloat()
  )

  private fun attachToSessionIfReady() {
    val id = sessionId ?: return
    val currentSurface = surface?.takeIf { it.isValid } ?: return
    if (isAttachedToSession) return
    isAttachedToSession = attachSurface?.invoke(id, currentSurface, this) == true
  }

  private fun sendTouchActions(actions: List<TouchAction>) {
    val id = sessionId ?: return
    if (actions.isNotEmpty()) forwardTouch?.invoke(id, actions)
  }

  private fun detachFromSession() {
    if (!isAttachedToSession) return
    val id = sessionId
    val currentSurface = surface
    if (id != null && currentSurface != null) detachSurface?.invoke(id, currentSurface, this)
    isAttachedToSession = false
  }

  private fun updateSurfaceSize() {
    val info = streamInfo ?: return
    val availableWidth = surfaceContainer.width
    val availableHeight = surfaceContainer.height
    if (availableWidth <= 0 || availableHeight <= 0) return

    val scale = minOf(availableWidth.toFloat() / info.width, availableHeight.toFloat() / info.height)
    val fittedWidth = (info.width * scale).toInt().coerceAtLeast(1)
    val fittedHeight = (info.height * scale).toInt().coerceAtLeast(1)
    val params = surfaceView.layoutParams as? FrameLayout.LayoutParams ?: return
    if (params.width != fittedWidth || params.height != fittedHeight) {
      params.width = fittedWidth
      params.height = fittedHeight
      params.gravity = Gravity.CENTER
      surfaceView.layoutParams = params
    }
  }
}
