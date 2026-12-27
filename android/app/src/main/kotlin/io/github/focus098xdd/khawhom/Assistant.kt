package io.github.focus098xdd.khawhom

import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.graphics.Outline
import android.os.Bundle
import android.service.voice.VoiceInteractionService
import android.service.voice.VoiceInteractionSession
import android.service.voice.VoiceInteractionSessionService
import android.view.Gravity
import android.view.View
import android.view.ViewOutlineProvider
import android.view.WindowManager
import android.widget.FrameLayout

/** Being this service is what lets Android offer the app as the digital assistant. */
class AssistantService : VoiceInteractionService()

class AssistantSessionService : VoiceInteractionSessionService() {
    override fun onNewSession(args: Bundle?): VoiceInteractionSession = AssistantSession(this)
}

/** The overlay: the shared page as a sheet over whatever app is open. */
class AssistantSession(context: Context) : VoiceInteractionSession(context), Screen {
    private var page: Page? = null
    private lateinit var sheet: FrameLayout
    private val density = context.resources.displayMetrics.density
    private fun dp(value: Int) = (value * density).toInt()

    override fun onCreate() {
        super.onCreate()
        setDisabledShowContext(SHOW_WITH_ASSIST or SHOW_WITH_SCREENSHOT) // Android offers what is on screen; KhawHom never takes it
    }

    override fun onCreateContentView(): View {
        window.window?.apply {
            setDecorFitsSystemWindows(false)
            setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        }
        sheet = object : FrameLayout(context) {
            // Measured each time, because the session outlives a rotation.
            override fun onMeasure(width: Int, height: Int) = super.onMeasure(MeasureSpec.makeMeasureSpec(minOf(MeasureSpec.getSize(width), dp(560)), MeasureSpec.EXACTLY), height)
        }.apply {
            clipToOutline = true
            isClickable = true // a tap on the sheet's edge is not a tap outside
            outlineProvider = object : ViewOutlineProvider() { override fun getOutline(view: View, outline: Outline) = outline.setRoundRect(0, 0, view.width, view.height, dp(28).toFloat()) }
        }
        return FrameLayout(context).apply {
            padForSystemBars()
            setOnClickListener { hide() }
            addView(sheet, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, dp(180), Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply { setMargins(dp(8), 0, dp(8), dp(8)) })
        }
    }

    override fun onShow(args: Bundle?, flags: Int) {
        super.onShow(args, flags)
        // The ledger and memory are private, so a locked phone has to be unlocked first.
        if (context.getSystemService(KeyguardManager::class.java).isDeviceLocked) {
            hide()
            context.startActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            return
        }
        page?.shown() ?: Page(context, "?overlay", this).let { page = it; sheet.addView(it) }
    }

    override fun onHide() { page?.hidden(); super.onHide() }
    override fun onDestroy() { page?.destroy(); super.onDestroy() }

    override fun fit(height: Int) {
        val root = sheet.parent as? View ?: return
        val room = root.height - root.paddingTop - root.paddingBottom - dp(8)
        sheet.layoutParams = sheet.layoutParams.apply { this.height = dp(height).coerceIn(dp(96), maxOf(dp(96), room * 4 / 5)) }
    }

    override fun askForMicrophone(answer: (Boolean) -> Unit) = answer(false) // only an activity can ask; the page explains
    override fun crashed() { page = null; finish() }
}
