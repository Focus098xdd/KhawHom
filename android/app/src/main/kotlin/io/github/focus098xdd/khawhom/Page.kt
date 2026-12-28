package io.github.focus098xdd.khawhom

import android.Manifest
import android.annotation.SuppressLint
import android.app.role.RoleManager
import android.content.ActivityNotFoundException
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import android.view.View
import android.view.WindowInsets
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import java.io.IOException

private const val HOST = "khawhom.local" // never looked up: every request is answered from the app's own files
private val TYPES = mapOf("html" to "text/html", "js" to "text/javascript", "css" to "text/css", "woff2" to "font/woff2")

/** What differs between the app and the overlay. */
interface Screen {
    fun fit(height: Int) {}
    fun hide()
    fun askForMicrophone(answer: (Boolean) -> Unit)
    fun crashed()
}

/** The shared screens from ui/, plus `window.Android`, which ui/phone.js calls. */
@SuppressLint("SetJavaScriptEnabled", "ViewConstructor")
class Page(context: Context, query: String, private val screen: Screen) : WebView(context) {
    private val audio = context.getSystemService(AudioManager::class.java)
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
        .build()

    init {
        setBackgroundColor(context.getColor(R.color.background))
        overScrollMode = OVER_SCROLL_NEVER
        settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW // the page is https, the server is ws:// inside Tailscale
            allowFileAccess = false
            allowContentAccess = false
            textZoom = 100
        }
        webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                if (request.url.scheme != "https" && request.url.scheme != "http") return null
                val path = request.url.path.orEmpty().trimStart('/')
                val type = TYPES[path.substringAfterLast('.')]
                return try {
                    if (request.url.host != HOST || type == null) throw IOException()
                    WebResourceResponse(type, if (type.startsWith("text")) "utf-8" else null, context.assets.open(path))
                } catch (_: IOException) {
                    WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), null)
                }
            }
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean { screen.crashed(); return true }
        }
        webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                if (request.origin.host != HOST || PermissionRequest.RESOURCE_AUDIO_CAPTURE !in request.resources) { request.deny(); return }
                val answer = { ok: Boolean -> if (ok) request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) else request.deny() }
                if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) answer(true) else screen.askForMicrophone(answer)
            }
        }
        addJavascriptInterface(Bridge(), "Android")
        loadUrl("https://$HOST/index.html$query")
    }

    fun shown() { onResume(); evaluateJavascript("window.khShown?.()", null) }

    fun hidden() { evaluateJavascript("window.khHidden?.()", null); audio.abandonAudioFocusRequest(focus) }

    /** Called on a WebView thread; anything that touches the screen is posted. */
    @Suppress("unused")
    inner class Bridge {
        @JavascriptInterface fun deviceName(): String = Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME) ?: Build.MODEL
        @JavascriptInterface fun isAssistant() = context.getSystemService(RoleManager::class.java).isRoleHeld(RoleManager.ROLE_ASSISTANT)
        @JavascriptInterface fun fit(height: Int) { post { screen.fit(height) } }
        @JavascriptInterface fun hide() { post { screen.hide() } }
        @JavascriptInterface fun openApp() { post { screen.hide(); open(Intent(context, MainActivity::class.java)) } }
        @JavascriptInterface fun assistantSettings() { post { open(Intent(Settings.ACTION_VOICE_INPUT_SETTINGS)) } }

        @JavascriptInterface fun version(): String = context.packageManager.getPackageInfo(context.packageName, 0).versionName.orEmpty()
        @JavascriptInterface fun installUpdate(url: String, sha256: String) { post { Update(context) { text -> post { Toast.makeText(context, text, Toast.LENGTH_LONG).show() } }.start(url, sha256) } }

        @JavascriptInterface fun openPage(url: String) { if (url.startsWith("http")) post { open(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } }

        /** Music pauses while listening or speaking, and the screen stays on. */
        @JavascriptInterface fun busy(on: Boolean) { post { keepScreenOn = on; if (on) audio.requestAudioFocus(focus) else audio.abandonAudioFocusRequest(focus) } }

        @JavascriptInterface fun openFile(name: String, base64: String) {
            val type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            val files = context.contentResolver
            val uri = files.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, ContentValues().apply { put(MediaStore.Downloads.DISPLAY_NAME, name); put(MediaStore.Downloads.MIME_TYPE, type) }) ?: return
            files.openOutputStream(uri)?.use { it.write(Base64.decode(base64, Base64.DEFAULT)) }
            post { open(Intent(Intent.ACTION_VIEW).setDataAndType(uri, type).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)) }
        }

        private fun open(intent: Intent) {
            try { context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: ActivityNotFoundException) {
                Toast.makeText(context, R.string.saved_to_downloads, Toast.LENGTH_LONG).show()
            }
        }
    }
}

/** Keeps a view clear of the status bar, the navigation bar and the keyboard. */
fun View.padForSystemBars() = setOnApplyWindowInsetsListener { view, insets ->
    val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
    view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
    WindowInsets.CONSUMED
}
