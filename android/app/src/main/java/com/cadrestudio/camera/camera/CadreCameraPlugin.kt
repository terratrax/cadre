package com.cadrestudio.camera.camera

import android.Manifest
import android.content.ContentValues
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Matrix
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.util.Log
import android.util.Size
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.coordinatorlayout.widget.CoordinatorLayout
import androidx.core.content.ContextCompat
import androidx.exifinterface.media.ExifInterface
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

@CapacitorPlugin(
    name = "CadreCamera",
    permissions = [
        Permission(
            alias = "camera",
            strings = [Manifest.permission.CAMERA]
        )
    ]
)
class CadreCameraPlugin : Plugin() {
    private val tag = "CadreCamera"
    private val analysisExecutor = Executors.newSingleThreadExecutor()
    private val captureExecutor = Executors.newSingleThreadExecutor()

    private var cameraProvider: ProcessCameraProvider? = null
    private var previewView: PreviewView? = null
    private var camera: Camera? = null
    private var imageCapture: ImageCapture? = null
    private var imageAnalysis: ImageAnalysis? = null

    private var currentFacingMode: String = "environment"
    private var currentLensMode: String = "1x"
    private var currentZoomMode: String = "native-1x"
    private var currentFastBurst12Mp: Boolean = false

    @Volatile
    private var analysisMode: String = "pose"
    @Volatile
    private var analysisMaxWidth: Int = 320
    @Volatile
    private var analysisMaxHeight: Int = 480
    @Volatile
    private var analysisTargetFps: Int = 15

    private val lastAnalysisEmitMs = AtomicLong(0L)
    private val analysisBusy = AtomicBoolean(false)

    private var maxPhotoWidth: Int = 0
    private var maxPhotoHeight: Int = 0

    override fun handleOnPause() {
        super.handleOnPause()
        NativeFrameMemoryStore.purgeAll()
    }

    override fun handleOnDestroy() {
        super.handleOnDestroy()
        NativeFrameMemoryStore.purgeAll()
        activity?.runOnUiThread {
            unbindCameraInternal()
            removePreviewView()
        }
        analysisExecutor.shutdown()
        captureExecutor.shutdown()
    }

    @PluginMethod
    fun startPreview(call: PluginCall) {
        if (getPermissionState("camera") != PermissionState.GRANTED) {
            requestPermissionForAlias("camera", call, "cameraPermissionCallback")
            return
        }
        startPreviewInternal(call)
    }

    @PermissionCallback
    private fun cameraPermissionCallback(call: PluginCall) {
        if (getPermissionState("camera") == PermissionState.GRANTED) {
            startPreviewInternal(call)
        } else {
            call.reject("Camera permission denied.")
        }
    }

    private fun startPreviewInternal(call: PluginCall) {
        currentFacingMode = call.getString("facingMode") ?: "environment"
        currentLensMode = call.getString("lensMode") ?: "1x"
        analysisMode = call.getString("analysisMode") ?: "pose"
        applyAnalysisDefaults(analysisMode)

        val previewRectObj = call.getObject("previewRect")

        activity?.runOnUiThread {
            try {
                ensurePreviewView(previewRectObj)
                makeWebViewTransparent()

                val future = ProcessCameraProvider.getInstance(context)
                future.addListener({
                    try {
                        val provider = future.get()
                        cameraProvider = provider
                        bindUseCases(provider, currentFastBurst12Mp)
                        applyLensModeInternal(currentLensMode)

                        val zoomState = camera?.cameraInfo?.zoomState?.value
                        val minZoom = zoomState?.minZoomRatio ?: 1.0f
                        val maxZoom = zoomState?.maxZoomRatio ?: 1.0f

                        val result = JSObject().apply {
                            put("platform", "android")
                            put("minZoomRatio", minZoom.toDouble())
                            put("maxZoomRatio", maxZoom.toDouble())
                            put("hasOptical2x", maxZoom >= 2.0f)
                            put("maxPhotoWidth", maxPhotoWidth)
                            put("maxPhotoHeight", maxPhotoHeight)
                            put("supportsFastBurst12Mp", true)
                        }
                        call.resolve(result)
                    } catch (e: Exception) {
                        Log.e(tag, "Failed to bind CameraX use cases", e)
                        call.reject("Failed to start native camera: ${e.message}")
                    }
                }, ContextCompat.getMainExecutor(context))
            } catch (e: Exception) {
                Log.e(tag, "Failed to initialize PreviewView", e)
                call.reject("Failed to initialize camera preview: ${e.message}")
            }
        }
    }

    @PluginMethod
    fun stopPreview(call: PluginCall) {
        NativeFrameMemoryStore.purgeAll()
        activity?.runOnUiThread {
            unbindCameraInternal()
            removePreviewView()
            restoreWebViewOpaque()
            call.resolve()
        }
    }

    @PluginMethod
    fun setPreviewRect(call: PluginCall) {
        val x = call.getInt("x") ?: 0
        val y = call.getInt("y") ?: 0
        val width = call.getInt("width") ?: 0
        val height = call.getInt("height") ?: 0
        activity?.runOnUiThread {
            applyPreviewRect(x, y, width, height)
            call.resolve()
        }
    }

    @PluginMethod
    fun setLensMode(call: PluginCall) {
        val requested = call.getString("lensMode") ?: "1x"
        currentLensMode = requested
        activity?.runOnUiThread {
            val res = applyLensModeInternal(requested)
            call.resolve(res)
        }
    }

    @PluginMethod
    fun setAnalysisMode(call: PluginCall) {
        val mode = call.getString("mode") ?: "pose"
        analysisMode = mode
        applyAnalysisDefaults(mode)
        call.getInt("maxWidth")?.let { if (it > 0) analysisMaxWidth = it }
        call.getInt("maxHeight")?.let { if (it > 0) analysisMaxHeight = it }
        call.getInt("targetFps")?.let { if (it > 0) analysisTargetFps = it }
        call.resolve()
    }

    @PluginMethod
    fun captureStill(call: PluginCall) {
        val requestedFastBurst = call.getBoolean("fastBurst12Mp") ?: false
        val jpegQuality = ((call.getDouble("jpegQuality") ?: 0.94) * 100.0).roundToInt().coerceIn(70, 100)

        val capture = imageCapture
        if (capture == null) {
            call.reject("Native camera is not started.")
            return
        }

        // Rebind only if user toggled between Max Sensor Quality and 12MP Fast-Burst
        val performCapture = {
            try {
                imageCapture?.takePicture(
                    captureExecutor,
                    object : ImageCapture.OnImageCapturedCallback() {
                        override fun onCaptureSuccess(image: ImageProxy) {
                            try {
                                val buffer = image.planes[0].buffer
                                val rawBytes = ByteArray(buffer.remaining())
                                buffer.get(rawBytes)
                                val rotationDeg = image.imageInfo.rotationDegrees

                                val normalized = normalizeJpegUprightIfNeeded(
                                    rawBytes,
                                    rotationDeg,
                                    jpegQuality
                                )
                                val token = NativeFrameMemoryStore.putStill(normalized.bytes)

                                val out = JSObject().apply {
                                    put("token", token)
                                    put("frameUrl", "/__cadre_native__/frame/$token")
                                    put("width", normalized.width)
                                    put("height", normalized.height)
                                    put("byteSize", normalized.bytes.size)
                                    put("mimeType", "image/jpeg")
                                    put("zoomMode", currentZoomMode)
                                    put("captureSource", "native-camerax")
                                }
                                call.resolve(out)
                            } catch (e: Exception) {
                                Log.e(tag, "Error processing captured still", e)
                                call.reject("Failed to process still frame: ${e.message}")
                            } finally {
                                image.close()
                            }
                        }

                        override fun onError(exception: ImageCaptureException) {
                            Log.e(tag, "CameraX capture failed", exception)
                            call.reject("Capture failed: ${exception.message}")
                        }
                    }
                ) ?: call.reject("ImageCapture unavailable.")
            } catch (e: Exception) {
                call.reject("Failed to trigger capture: ${e.message}")
            }
        }

        if (requestedFastBurst != currentFastBurst12Mp) {
            val provider = cameraProvider
            if (provider != null) {
                activity?.runOnUiThread {
                    try {
                        currentFastBurst12Mp = requestedFastBurst
                        bindUseCases(provider, currentFastBurst12Mp)
                        applyLensModeInternal(currentLensMode)
                        performCapture()
                    } catch (e: Exception) {
                        Log.e(tag, "Failed to switch capture profile", e)
                        performCapture()
                    }
                }
                return
            }
        }

        performCapture()
    }

    @PluginMethod
    fun purgeFrame(call: PluginCall) {
        val token = call.getString("token")
        if (!token.isNullOrEmpty()) {
            NativeFrameMemoryStore.purgeStill(token)
        }
        call.resolve()
    }

    @PluginMethod
    fun purgeAllFrames(call: PluginCall) {
        NativeFrameMemoryStore.purgeAll()
        call.resolve()
    }

    @PluginMethod
    fun saveToPhotos(call: PluginCall) {
        val base64Data = call.getString("base64Data")
        if (base64Data.isNullOrEmpty()) {
            call.reject("Missing base64Data.")
            return
        }
        val filename = call.getString("filename") ?: "cadre-${System.currentTimeMillis()}.jpg"
        val mimeType = call.getString("mimeType") ?: "image/jpeg"

        captureExecutor.execute {
            try {
                val bytes = Base64.decode(base64Data, Base64.DEFAULT)
                val resolver = context.contentResolver
                val values = ContentValues().apply {
                    put(MediaStore.Images.Media.DISPLAY_NAME, filename)
                    put(MediaStore.Images.Media.MIME_TYPE, mimeType)
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        put(
                            MediaStore.Images.Media.RELATIVE_PATH,
                            "${Environment.DIRECTORY_PICTURES}/Cadre"
                        )
                        put(MediaStore.Images.Media.IS_PENDING, 1)
                    }
                }
                val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                    ?: throw IllegalStateException("MediaStore insert returned null URI.")

                resolver.openOutputStream(uri)?.use { stream ->
                    stream.write(bytes)
                    stream.flush()
                } ?: throw IllegalStateException("Failed to open MediaStore output stream.")

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    values.clear()
                    values.put(MediaStore.Images.Media.IS_PENDING, 0)
                    resolver.update(uri, values, null, null)
                }

                call.resolve(JSObject().apply {
                    put("saved", true)
                    put("uri", uri.toString())
                })
            } catch (e: Exception) {
                Log.e(tag, "saveToPhotos failed", e)
                call.reject("Failed to save photo: ${e.message}")
            }
        }
    }

    private fun applyAnalysisDefaults(mode: String) {
        when (mode) {
            "qr" -> {
                analysisMaxWidth = 640
                analysisMaxHeight = 480
                analysisTargetFps = 8
            }
            "pose" -> {
                analysisMaxWidth = 320
                analysisMaxHeight = 480
                analysisTargetFps = 15
            }
            else -> {
                analysisTargetFps = 0
            }
        }
    }

    private fun bindUseCases(provider: ProcessCameraProvider, fastBurst12Mp: Boolean) {
        provider.unbindAll()

        val selector = if (currentFacingMode == "user") {
            CameraSelector.DEFAULT_FRONT_CAMERA
        } else {
            CameraSelector.DEFAULT_BACK_CAMERA
        }

        val preview = Preview.Builder().build().also {
            it.surfaceProvider = previewView?.surfaceProvider
        }

        val captureResolutionSelector = if (fastBurst12Mp) {
            ResolutionSelector.Builder()
                .setResolutionStrategy(
                    ResolutionStrategy(
                        Size(4032, 3024),
                        ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER
                    )
                )
                .build()
        } else {
            ResolutionSelector.Builder()
                .setResolutionStrategy(ResolutionStrategy.HIGHEST_AVAILABLE_STRATEGY)
                .build()
        }

        val capture = ImageCapture.Builder()
            .setCaptureMode(
                if (fastBurst12Mp) {
                    ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY
                } else {
                    ImageCapture.CAPTURE_MODE_MAXIMIZE_QUALITY
                }
            )
            .setResolutionSelector(captureResolutionSelector)
            .build()

        val analysis = ImageAnalysis.Builder()
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
            .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
            .setResolutionSelector(
                ResolutionSelector.Builder()
                    .setResolutionStrategy(
                        ResolutionStrategy(
                            Size(640, 480),
                            ResolutionStrategy.FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER
                        )
                    )
                    .build()
            )
            .build()

        analysis.setAnalyzer(analysisExecutor) { image ->
            processAnalysisFrame(image)
        }

        imageCapture = capture
        imageAnalysis = analysis
        camera = provider.bindToLifecycle(activity, selector, preview, capture, analysis)

        capture.resolutionInfo?.resolution?.let { res ->
            maxPhotoWidth = res.width
            maxPhotoHeight = res.height
        }
    }

    private fun processAnalysisFrame(image: ImageProxy) {
        try {
            val mode = analysisMode
            val targetFps = analysisTargetFps
            if (mode == "paused" || targetFps <= 0) {
                return
            }
            val nowMs = System.currentTimeMillis()
            val minIntervalMs = (1000L / max(1, targetFps))
            if (nowMs - lastAnalysisEmitMs.get() < minIntervalMs) {
                return
            }
            if (!analysisBusy.compareAndSet(false, true)) {
                return
            }
            try {
                lastAnalysisEmitMs.set(nowMs)
                val plane = image.planes[0]
                val rowStride = plane.rowStride
                val pixelStride = plane.pixelStride
                val width = image.width
                val height = image.height
                val rowPaddingBytes = rowStride - pixelStride * width
                val paddedWidth = width + (if (pixelStride > 0) rowPaddingBytes / pixelStride else 0)

                val fullBitmap = Bitmap.createBitmap(paddedWidth, height, Bitmap.Config.ARGB_8888)
                plane.buffer.rewind()
                fullBitmap.copyPixelsFromBuffer(plane.buffer)

                val croppedBitmap = if (paddedWidth != width) {
                    val b = Bitmap.createBitmap(fullBitmap, 0, 0, width, height)
                    fullBitmap.recycle()
                    b
                } else {
                    fullBitmap
                }

                val rotDeg = image.imageInfo.rotationDegrees.toFloat()
                val rotatedW = if (image.imageInfo.rotationDegrees % 180 != 0) height else width
                val rotatedH = if (image.imageInfo.rotationDegrees % 180 != 0) width else height
                val scale = min(
                    1.0f,
                    min(
                        analysisMaxWidth.toFloat() / max(1, rotatedW).toFloat(),
                        analysisMaxHeight.toFloat() / max(1, rotatedH).toFloat()
                    )
                )

                val matrix = Matrix().apply {
                    if (rotDeg != 0f) postRotate(rotDeg)
                    if (scale < 0.999f) postScale(scale, scale)
                }

                val outputBitmap = if (rotDeg != 0f || scale < 0.999f) {
                    val b = Bitmap.createBitmap(croppedBitmap, 0, 0, width, height, matrix, true)
                    croppedBitmap.recycle()
                    b
                } else {
                    croppedBitmap
                }

                val outW = outputBitmap.width
                val outH = outputBitmap.height
                val baos = ByteArrayOutputStream(24 * 1024)
                outputBitmap.compress(Bitmap.CompressFormat.JPEG, 72, baos)
                outputBitmap.recycle()

                val jpegBytes = baos.toByteArray()
                val seq = NativeFrameMemoryStore.setAnalysisFrame(jpegBytes, outW, outH, nowMs)

                val event = JSObject().apply {
                    put("seq", seq)
                    put("frameUrl", "/__cadre_native__/analysis/$seq")
                    put("width", outW)
                    put("height", outH)
                    put("timestampMs", nowMs)
                    put("facingMode", currentFacingMode)
                }
                notifyListeners("analysisFrame", event)
            } finally {
                analysisBusy.set(false)
            }
        } catch (e: Exception) {
            Log.w(tag, "Analysis frame skipped: ${e.message}")
        } finally {
            image.close()
        }
    }

    private fun applyLensModeInternal(lensMode: String): JSObject {
        val cam = camera
        val zoomState = cam?.cameraInfo?.zoomState?.value
        val maxZoom = zoomState?.maxZoomRatio ?: 1.0f
        val minZoom = zoomState?.minZoomRatio ?: 1.0f

        val appliedMode: String
        val zoomFactor: Int
        if (lensMode == "2x" && cam != null && maxZoom >= 2.0f) {
            val target = min(maxZoom, max(minZoom, 2.0f))
            cam.cameraControl.setZoomRatio(target)
            appliedMode = "hardware-zoom"
            zoomFactor = 2
        } else if (lensMode == "2x") {
            cam?.cameraControl?.setZoomRatio(max(minZoom, 1.0f))
            appliedMode = "digital-crop"
            zoomFactor = 2
        } else {
            cam?.cameraControl?.setZoomRatio(max(minZoom, 1.0f))
            appliedMode = "native-1x"
            zoomFactor = 1
        }
        currentZoomMode = appliedMode

        return JSObject().apply {
            put("appliedMode", appliedMode)
            put("zoomFactor", zoomFactor)
        }
    }

    private fun ensurePreviewView(previewRectObj: JSObject?) {
        val webView = bridge?.webView ?: return
        val parent = webView.parent as? ViewGroup ?: return

        if (previewView == null) {
            val pv = PreviewView(context).apply {
                // TextureView implementation guarantees transparent WebView compositing on all Android GPUs
                implementationMode = PreviewView.ImplementationMode.COMPATIBLE
                scaleType = PreviewView.ScaleType.FILL_CENTER
            }
            val webViewIdx = parent.indexOfChild(webView)
            val layoutParams: ViewGroup.LayoutParams = if (parent is CoordinatorLayout) {
                CoordinatorLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
            } else {
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
            }
            parent.addView(pv, max(0, webViewIdx), layoutParams)
            previewView = pv
        }

        if (previewRectObj != null) {
            applyPreviewRect(
                previewRectObj.getInteger("x") ?: 0,
                previewRectObj.getInteger("y") ?: 0,
                previewRectObj.getInteger("width") ?: 0,
                previewRectObj.getInteger("height") ?: 0
            )
        }
    }

    private fun applyPreviewRect(xCss: Int, yCss: Int, widthCss: Int, heightCss: Int) {
        val pv = previewView ?: return
        if (widthCss <= 0 || heightCss <= 0) return
        val density = context.resources.displayMetrics.density
        val params = pv.layoutParams as? ViewGroup.MarginLayoutParams ?: return
        params.width = (widthCss * density).roundToInt()
        params.height = (heightCss * density).roundToInt()
        params.leftMargin = (xCss * density).roundToInt()
        params.topMargin = (yCss * density).roundToInt()
        pv.layoutParams = params
        pv.requestLayout()
    }

    private fun removePreviewView() {
        val pv = previewView ?: return
        (pv.parent as? ViewGroup)?.removeView(pv)
        previewView = null
    }

    private fun makeWebViewTransparent() {
        bridge?.webView?.let { wv ->
            wv.setBackgroundColor(Color.TRANSPARENT)
        }
        activity?.window?.decorView?.setBackgroundColor(Color.BLACK)
    }

    private fun restoreWebViewOpaque() {
        bridge?.webView?.setBackgroundColor(Color.parseColor("#0A0A0A"))
    }

    private fun unbindCameraInternal() {
        try {
            cameraProvider?.unbindAll()
        } catch (e: Exception) {
            Log.w(tag, "unbindAll warning: ${e.message}")
        }
        camera = null
        imageCapture = null
        imageAnalysis = null
    }

    private data class NormalizedJpeg(val bytes: ByteArray, val width: Int, val height: Int)

    private fun normalizeJpegUprightIfNeeded(
        rawBytes: ByteArray,
        proxyRotationDeg: Int,
        jpegQuality: Int
    ): NormalizedJpeg {
        var exifOrientation = ExifInterface.ORIENTATION_NORMAL
        try {
            val exif = ExifInterface(ByteArrayInputStream(rawBytes))
            exifOrientation = exif.getAttributeInt(
                ExifInterface.TAG_ORIENTATION,
                ExifInterface.ORIENTATION_NORMAL
            )
        } catch (_: Exception) {
            exifOrientation = ExifInterface.ORIENTATION_NORMAL
        }

        val matrix = Matrix()
        var needsTransform = false
        when (exifOrientation) {
            ExifInterface.ORIENTATION_ROTATE_90 -> {
                matrix.postRotate(90f); needsTransform = true
            }
            ExifInterface.ORIENTATION_ROTATE_180 -> {
                matrix.postRotate(180f); needsTransform = true
            }
            ExifInterface.ORIENTATION_ROTATE_270 -> {
                matrix.postRotate(270f); needsTransform = true
            }
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> {
                matrix.postScale(-1f, 1f); needsTransform = true
            }
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> {
                matrix.postScale(1f, -1f); needsTransform = true
            }
            ExifInterface.ORIENTATION_TRANSPOSE -> {
                matrix.postRotate(90f)
                matrix.postScale(-1f, 1f)
                needsTransform = true
            }
            ExifInterface.ORIENTATION_TRANSVERSE -> {
                matrix.postRotate(270f)
                matrix.postScale(-1f, 1f)
                needsTransform = true
            }
            else -> {
                if (proxyRotationDeg != 0 && exifOrientation == ExifInterface.ORIENTATION_UNDEFINED) {
                    matrix.postRotate(proxyRotationDeg.toFloat())
                    needsTransform = true
                }
            }
        }

        // Fast zero-copy path when sensor JPEG is already upright
        if (!needsTransform) {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size, bounds)
            return NormalizedJpeg(rawBytes, max(0, bounds.outWidth), max(0, bounds.outHeight))
        }

        val decoded = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size)
            ?: return NormalizedJpeg(rawBytes, 0, 0)
        val rotated = Bitmap.createBitmap(
            decoded,
            0,
            0,
            decoded.width,
            decoded.height,
            matrix,
            true
        )
        if (rotated !== decoded) {
            decoded.recycle()
        }
        val baos = ByteArrayOutputStream(rawBytes.size)
        rotated.compress(Bitmap.CompressFormat.JPEG, jpegQuality, baos)
        val outW = rotated.width
        val outH = rotated.height
        rotated.recycle()
        return NormalizedJpeg(baos.toByteArray(), outW, outH)
    }
}
