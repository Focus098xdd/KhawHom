package io.github.focus098xdd.khawhom

import android.content.ComponentName
import android.content.Intent
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognitionService
import android.speech.SpeechRecognizer

/**
 * Android requires an assistant to bring a speech recognizer, and may then use it for every other app too.
 * KhawHom does its own listening, so this hands other apps to the recognizer that was already on the phone.
 */
class PassOnRecognitionService : RecognitionService() {
    private var recognizer: SpeechRecognizer? = null

    private fun other(): ComponentName? = packageManager.queryIntentServices(Intent(SERVICE_INTERFACE), 0).map { it.serviceInfo }
        .filter { it.packageName != packageName && it.exported }
        .maxByOrNull { listOf("com.google.android.as", "com.google.android.tts", "com.google.android.googlequicksearchbox").indexOf(it.packageName) }
        ?.let { ComponentName(it.packageName, it.name) }

    override fun onStartListening(intent: Intent, callback: Callback) {
        stopRecognizer()
        val target = other()
        if (target == null) { callback.error(SpeechRecognizer.ERROR_CLIENT); return }
        recognizer = SpeechRecognizer.createSpeechRecognizer(this, target).apply {
            setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) = callback.readyForSpeech(params)
                override fun onBeginningOfSpeech() = callback.beginningOfSpeech()
                override fun onRmsChanged(rmsdB: Float) = callback.rmsChanged(rmsdB)
                override fun onBufferReceived(buffer: ByteArray?) { buffer?.let(callback::bufferReceived) }
                override fun onEndOfSpeech() = callback.endOfSpeech()
                override fun onPartialResults(partial: Bundle?) { partial?.let(callback::partialResults) }
                override fun onEvent(type: Int, params: Bundle?) {}
                override fun onError(error: Int) { callback.error(error); stopRecognizer() }
                override fun onResults(results: Bundle?) { callback.results(results ?: Bundle.EMPTY); stopRecognizer() }
            })
            startListening(intent)
        }
    }

    override fun onStopListening(callback: Callback) { recognizer?.stopListening() }
    override fun onCancel(callback: Callback) = stopRecognizer()
    override fun onDestroy() { stopRecognizer(); super.onDestroy() }

    private fun stopRecognizer() { recognizer?.destroy(); recognizer = null }
}
