package io.github.focus098xdd.khawhom

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.os.Bundle
import android.widget.FrameLayout

class MainActivity : Activity(), Screen {
    private lateinit var page: Page
    private var microphone: ((Boolean) -> Unit)? = null
    private var started = false

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        window.setDecorFitsSystemWindows(false)
        page = Page(this, "", this)
        setContentView(FrameLayout(this).apply { padForSystemBars(); addView(page) })
    }

    override fun onStart() { super.onStart(); if (started) page.shown(); started = true } // the first time, the page starts itself
    override fun onStop() { page.hidden(); super.onStop() }
    override fun onDestroy() { page.destroy(); super.onDestroy() }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() { page.evaluateJavascript("window.khBack?.()") { handled -> if (handled != "true") moveTaskToBack(true) } }

    override fun hide() { moveTaskToBack(true) }
    override fun crashed() { recreate() }
    override fun askForMicrophone(answer: (Boolean) -> Unit) {
        microphone?.invoke(false)
        microphone = answer
        requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 1)
    }
    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) {
        microphone?.invoke(results.firstOrNull() == PackageManager.PERMISSION_GRANTED)
        microphone = null
    }
}
