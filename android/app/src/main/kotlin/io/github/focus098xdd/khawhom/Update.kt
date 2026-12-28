package io.github.focus098xdd.khawhom

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.widget.Toast
import java.io.IOException
import java.net.URL
import java.security.MessageDigest

/** Downloads a new version of this app and hands it to Android, which asks the user and refuses one signed by anyone else. */
class Update(private val context: Context, private val say: (String) -> Unit) {
    fun start(url: String, sha256: String) {
        if (!context.packageManager.canRequestPackageInstalls()) {
            say(context.getString(R.string.allow_updates))
            context.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            return
        }
        say(context.getString(R.string.downloading_update))
        Thread { try { install(url, sha256) } catch (err: Exception) { say(context.getString(R.string.update_failed, err.message)) } }.start()
    }

    private fun install(url: String, sha256: String) {
        val installer = context.packageManager.packageInstaller
        for (old in installer.mySessions) installer.abandonSession(old.sessionId) // a download that never finished
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply { setAppPackageName(context.packageName) }
        installer.openSession(installer.createSession(params)).use { session ->
            try {
                val digest = MessageDigest.getInstance("SHA-256")
                val connection = URL(url).openConnection().apply { connectTimeout = 15_000; readTimeout = 30_000 }
                connection.getInputStream().use { input ->
                    session.openWrite("app", 0, -1).use { output ->
                        val part = ByteArray(65_536)
                        while (true) { val n = input.read(part); if (n < 0) break; digest.update(part, 0, n); output.write(part, 0, n) }
                        session.fsync(output)
                    }
                }
                if (digest.digest().joinToString("") { "%02x".format(it) } != sha256) throw IOException("checksum")
                // Mutable, because Android adds the result to it. It can only reach the receiver below.
                val flags = PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
                session.commit(PendingIntent.getBroadcast(context, 0, Intent(context, UpdateReceiver::class.java), flags).intentSender)
            } catch (err: Exception) { session.abandon(); throw err }
        }
    }
}

/** What Android says about the installation: first "ask the user", then, only if it failed, why. Success restarts the app. */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, result: Intent) {
        when (result.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> @Suppress("DEPRECATION") result.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)?.let { context.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            PackageInstaller.STATUS_SUCCESS, PackageInstaller.STATUS_FAILURE_ABORTED -> {}
            else -> Toast.makeText(context, context.getString(R.string.update_failed, result.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)), Toast.LENGTH_LONG).show()
        }
    }
}
