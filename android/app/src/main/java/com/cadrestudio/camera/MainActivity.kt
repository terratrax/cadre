package com.cadrestudio.camera

import android.graphics.Color
import android.os.Bundle
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import com.cadrestudio.camera.camera.CadreCameraPlugin
import com.cadrestudio.camera.camera.NativeFrameMemoryStore
import com.cadrestudio.camera.deeplink.CadreDeepLinkPlugin
import com.getcapacitor.BridgeActivity
import com.getcapacitor.BridgeWebViewClient
import java.io.ByteArrayInputStream

class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(CadreCameraPlugin::class.java)
        registerPlugin(CadreDeepLinkPlugin::class.java)
        super.onCreate(savedInstanceState)

        // Allow native CameraX PreviewView to composite transparently behind WebView HUD
        bridge?.let { capBridge ->
            val customClient = object : BridgeWebViewClient(capBridge) {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse? {
                    val path = request.url?.path ?: ""
                    if (path.startsWith(FRAME_PREFIX)) {
                        val token = path.removePrefix(FRAME_PREFIX)
                        val bytes = NativeFrameMemoryStore.consumeStill(token)
                        return if (bytes != null) {
                            buildJpegResponse(bytes)
                        } else {
                            WebResourceResponse(
                                "text/plain",
                                "utf-8",
                                404,
                                "Not Found",
                                mapOf("Cache-Control" to "no-store"),
                                ByteArrayInputStream(ByteArray(0))
                            )
                        }
                    }
                    if (path.startsWith(ANALYSIS_PREFIX)) {
                        val seq = path.removePrefix(ANALYSIS_PREFIX).toLongOrNull() ?: -1L
                        val bytes = NativeFrameMemoryStore.getAnalysisFrame(seq)
                        return if (bytes != null) {
                            buildJpegResponse(bytes)
                        } else {
                            WebResourceResponse(
                                "text/plain",
                                "utf-8",
                                404,
                                "Not Found",
                                mapOf("Cache-Control" to "no-store"),
                                ByteArrayInputStream(ByteArray(0))
                            )
                        }
                    }
                    return super.shouldInterceptRequest(view, request)
                }
            }
            capBridge.webView.setBackgroundColor(Color.TRANSPARENT)
            capBridge.setWebViewClient(customClient)
        }
    }

    private fun buildJpegResponse(bytes: ByteArray): WebResourceResponse {
        return WebResourceResponse(
            "image/jpeg",
            null,
            200,
            "OK",
            mapOf(
                "Cache-Control" to "no-store, no-cache, must-revalidate, max-age=0",
                "Pragma" to "no-cache",
                "Access-Control-Allow-Origin" to "*"
            ),
            ByteArrayInputStream(bytes)
        )
    }

    companion object {
        private const val FRAME_PREFIX = "/__cadre_native__/frame/"
        private const val ANALYSIS_PREFIX = "/__cadre_native__/analysis/"
    }
}
