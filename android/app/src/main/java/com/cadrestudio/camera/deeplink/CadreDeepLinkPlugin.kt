package com.cadrestudio.camera.deeplink

import android.content.Intent
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.util.Locale

/**
 * Inline Capacitor 7 plugin delivering `cadre://`, silent legacy `bc2://`,
 * and verified `https://cadre.clarovi.io/{connect,pair}` App Links with
 * one-time launch consumption so bearer tokens in `#fragment` are never replayed.
 */
@CapacitorPlugin(name = "CadreDeepLink")
class CadreDeepLinkPlugin : Plugin() {
    @Volatile
    private var pendingLaunchUrl: String? = null

    override fun load() {
        val intent = bridge?.activity?.intent
        val url = extractDeepLinkUrl(intent)
        if (url != null) {
            synchronized(this) {
                pendingLaunchUrl = url
            }
            // Prevent config changes / activity recreations from replaying token fragments.
            intent?.data = null
        }
    }

    override fun handleOnNewIntent(intent: Intent) {
        super.handleOnNewIntent(intent)
        val url = extractDeepLinkUrl(intent) ?: return
        intent.data = null
        synchronized(this) {
            pendingLaunchUrl = url
        }
        val payload = JSObject().put("url", url)
        notifyListeners("appUrlOpen", payload, true)
    }

    @PluginMethod
    fun consumeLaunchUrl(call: PluginCall) {
        val url = synchronized(this) {
            val captured = pendingLaunchUrl
            pendingLaunchUrl = null
            captured
        }
        val result = JSObject()
        if (url != null) {
            result.put("url", url)
        } else {
            result.put("url", JSObject.NULL)
        }
        call.resolve(result)
    }

    companion object {
        private const val APP_LINK_HOST = "cadre.clarovi.io"

        fun extractDeepLinkUrl(intent: Intent?): String? {
            if (intent == null || intent.action != Intent.ACTION_VIEW) return null
            val uri = intent.data ?: return null
            val raw = intent.dataString?.trim() ?: return null
            if (raw.isEmpty()) return null

            val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return null
            if (scheme == "cadre" || scheme == "bc2") {
                return raw
            }

            if (scheme == "https") {
                val host = uri.host?.lowercase(Locale.ROOT) ?: return null
                val path = uri.path ?: ""
                val isSupportedPath =
                    path == "/connect" ||
                        path.startsWith("/connect/") ||
                        path == "/pair" ||
                        path.startsWith("/pair/")
                if (host == APP_LINK_HOST && isSupportedPath) {
                    return raw
                }
            }

            return null
        }
    }
}
