import AVFoundation
import Capacitor
import CoreImage
import ImageIO
import Photos
import UIKit

@objc(CadreCameraPlugin)
public class CadreCameraPlugin: CAPPlugin, CAPBridgedPlugin, AVCaptureVideoDataOutputSampleBufferDelegate, AVCapturePhotoCaptureDelegate {
    public let identifier = "CadreCameraPlugin"
    public let jsName = "CadreCamera"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "startPreview", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopPreview", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPreviewRect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setLensMode", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setAnalysisMode", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "captureStill", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "purgeFrame", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "purgeAllFrames", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveToPhotos", returnType: CAPPluginReturnPromise),
    ]

    private let sessionQueue = DispatchQueue(label: "com.cadrestudio.camera.session")
    private let analysisQueue = DispatchQueue(label: "com.cadrestudio.camera.analysis")
    private let ciContext = CIContext(options: [.useSoftwareRenderer: false])

    private let captureSession = AVCaptureSession()
    private var videoInput: AVCaptureDeviceInput?
    private var activeDevice: AVCaptureDevice?
    private let photoOutput = AVCapturePhotoOutput()
    private let videoOutput = AVCaptureVideoDataOutput()
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var previewContainer: UIView?

    private var currentFacingMode: String = "environment"
    private var currentLensMode: String = "1x"
    private var currentZoomMode: String = "native-1x"
    private var mainWideZoomFactor: CGFloat = 1.0
    private var maxPhotoWidth: Int = 0
    private var maxPhotoHeight: Int = 0

    private var analysisMode: String = "pose"
    private var analysisMaxWidth: Int = 320
    private var analysisMaxHeight: Int = 480
    private var analysisTargetFps: Int = 15
    private var lastAnalysisEmitMs: Int64 = 0
    private var analysisBusy = false

    private var pendingCaptureCall: CAPPluginCall?
    private var pendingCaptureQuality: CGFloat = 0.94

    override public func load() {
        super.load()
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAppBackground),
            name: UIApplication.didEnterBackgroundNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAppBackground),
            name: UIApplication.willTerminateNotification,
            object: nil
        )
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        NativeFrameMemoryStore.shared.purgeAll()
    }

    @objc private func handleAppBackground() {
        NativeFrameMemoryStore.shared.purgeAll()
    }

    @objc func startPreview(_ call: CAPPluginCall) {
        let facing = call.getString("facingMode") ?? "environment"
        let lens = call.getString("lensMode") ?? "1x"
        let mode = call.getString("analysisMode") ?? "pose"
        let rectObj = call.getObject("previewRect")

        let status = AVCaptureDevice.authorizationStatus(for: .video)
        switch status {
        case .authorized:
            configureAndStart(facingMode: facing, lensMode: lens, analysisMode: mode, previewRect: rectObj, call: call)
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { granted in
                if granted {
                    self.configureAndStart(facingMode: facing, lensMode: lens, analysisMode: mode, previewRect: rectObj, call: call)
                } else {
                    call.reject("Camera permission denied.")
                }
            }
        default:
            call.reject("Camera permission denied.")
        }
    }

    private func configureAndStart(
        facingMode: String,
        lensMode: String,
        analysisMode: String,
        previewRect: JSObject?,
        call: CAPPluginCall
    ) {
        currentFacingMode = facingMode
        currentLensMode = lensMode
        applyAnalysisDefaults(analysisMode)

        DispatchQueue.main.async {
            self.ensurePreviewLayer(previewRect)
            self.makeWebViewTransparent()
        }

        sessionQueue.async {
            do {
                self.captureSession.beginConfiguration()
                self.captureSession.sessionPreset = .photo

                if let existing = self.videoInput {
                    self.captureSession.removeInput(existing)
                    self.videoInput = nil
                }

                guard let device = self.selectPreferredCamera(facingMode: facingMode) else {
                    self.captureSession.commitConfiguration()
                    call.reject("No camera device available.")
                    return
                }

                let input = try AVCaptureDeviceInput(device: device)
                guard self.captureSession.canAddInput(input) else {
                    self.captureSession.commitConfiguration()
                    call.reject("Cannot add camera input.")
                    return
                }
                self.captureSession.addInput(input)
                self.videoInput = input
                self.activeDevice = device
                self.mainWideZoomFactor = self.resolveMainWideZoomFactor(for: device)

                if !self.captureSession.outputs.contains(self.photoOutput),
                   self.captureSession.canAddOutput(self.photoOutput) {
                    self.captureSession.addOutput(self.photoOutput)
                }
                self.photoOutput.maxPhotoQualityPrioritization = .quality

                if #available(iOS 16.0, *) {
                    if let maxDim = self.selectMaxPhotoDimensions(for: device, fastBurst12Mp: false) {
                        self.photoOutput.maxPhotoDimensions = maxDim
                        self.maxPhotoWidth = Int(maxDim.width)
                        self.maxPhotoHeight = Int(maxDim.height)
                    }
                } else {
                    let dims = CMVideoFormatDescriptionGetDimensions(device.activeFormat.formatDescription)
                    self.maxPhotoWidth = Int(dims.width)
                    self.maxPhotoHeight = Int(dims.height)
                }

                if !self.captureSession.outputs.contains(self.videoOutput) {
                    self.videoOutput.videoSettings = [
                        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
                    ]
                    self.videoOutput.alwaysDiscardsLateVideoFrames = true
                    self.videoOutput.setSampleBufferDelegate(self, queue: self.analysisQueue)
                    if self.captureSession.canAddOutput(self.videoOutput) {
                        self.captureSession.addOutput(self.videoOutput)
                    }
                }

                if let conn = self.videoOutput.connection(with: .video), conn.isVideoOrientationSupported {
                    conn.videoOrientation = .portrait
                }

                self.captureSession.commitConfiguration()

                if !self.captureSession.isRunning {
                    self.captureSession.startRunning()
                }

                _ = self.applyLensModeInternal(lensMode)

                let maxZoom = device.activeFormat.videoMaxZoomFactor
                let normalizedMax = self.mainWideZoomFactor > 0 ? maxZoom / self.mainWideZoomFactor : maxZoom
                let hasOptical2x = self.hasOptical2xZoom(device: device) || normalizedMax >= 2.0

                call.resolve([
                    "platform": "ios",
                    "minZoomRatio": 1.0,
                    "maxZoomRatio": Double(normalizedMax),
                    "hasOptical2x": hasOptical2x,
                    "maxPhotoWidth": self.maxPhotoWidth,
                    "maxPhotoHeight": self.maxPhotoHeight,
                    "supportsFastBurst12Mp": true,
                ])
            } catch {
                self.captureSession.commitConfiguration()
                call.reject("Failed to start AVFoundation camera: \(error.localizedDescription)")
            }
        }
    }

    @objc func stopPreview(_ call: CAPPluginCall) {
        NativeFrameMemoryStore.shared.purgeAll()
        sessionQueue.async {
            if self.captureSession.isRunning {
                self.captureSession.stopRunning()
            }
            DispatchQueue.main.async {
                self.removePreviewLayer()
                self.restoreWebViewOpaque()
                call.resolve()
            }
        }
    }

    @objc func setPreviewRect(_ call: CAPPluginCall) {
        let x = CGFloat(call.getDouble("x") ?? 0)
        let y = CGFloat(call.getDouble("y") ?? 0)
        let width = CGFloat(call.getDouble("width") ?? 0)
        let height = CGFloat(call.getDouble("height") ?? 0)
        DispatchQueue.main.async {
            self.applyPreviewRect(CGRect(x: x, y: y, width: width, height: height))
            call.resolve()
        }
    }

    @objc func setLensMode(_ call: CAPPluginCall) {
        let requested = call.getString("lensMode") ?? "1x"
        currentLensMode = requested
        sessionQueue.async {
            let result = self.applyLensModeInternal(requested)
            call.resolve(result)
        }
    }

    @objc func setAnalysisMode(_ call: CAPPluginCall) {
        let mode = call.getString("mode") ?? "pose"
        analysisQueue.async {
            self.applyAnalysisDefaults(mode)
            if let maxW = call.getInt("maxWidth"), maxW > 0 { self.analysisMaxWidth = maxW }
            if let maxH = call.getInt("maxHeight"), maxH > 0 { self.analysisMaxHeight = maxH }
            if let fps = call.getInt("targetFps"), fps > 0 { self.analysisTargetFps = fps }
            call.resolve()
        }
    }

    @objc func captureStill(_ call: CAPPluginCall) {
        let fastBurst12Mp = call.getBool("fastBurst12Mp") ?? false
        let quality = CGFloat(max(0.7, min(1.0, call.getDouble("jpegQuality") ?? 0.94)))

        sessionQueue.async {
            guard self.captureSession.isRunning, let device = self.activeDevice else {
                call.reject("Native camera is not started.")
                return
            }
            if self.pendingCaptureCall != nil {
                call.reject("A native capture is already in progress.")
                return
            }

            let settings = AVCapturePhotoSettings(format: [AVVideoCodecKey: AVVideoCodecType.jpeg])
            if #available(iOS 16.0, *) {
                if let targetDim = self.selectMaxPhotoDimensions(for: device, fastBurst12Mp: fastBurst12Mp) {
                    settings.maxPhotoDimensions = targetDim
                }
            }
            settings.photoQualityPrioritization = fastBurst12Mp ? .balanced : .quality
            settings.isHighResolutionPhotoEnabled = true

            if let conn = self.photoOutput.connection(with: .video), conn.isVideoOrientationSupported {
                conn.videoOrientation = .portrait
            }

            self.pendingCaptureCall = call
            self.pendingCaptureQuality = quality
            self.photoOutput.capturePhoto(with: settings, delegate: self)
        }
    }

    public func photoOutput(
        _ output: AVCapturePhotoOutput,
        didFinishProcessingPhoto photo: AVCapturePhoto,
        error: Error?
    ) {
        let call = pendingCaptureCall
        pendingCaptureCall = nil

        if let error = error {
            call?.reject("Capture failed: \(error.localizedDescription)")
            return
        }

        guard let rawData = photo.fileDataRepresentation() else {
            call?.reject("Failed to read captured JPEG data.")
            return
        }

        let normalized = normalizeJpegUprightAndStripGps(rawData, quality: pendingCaptureQuality)
        let token = NativeFrameMemoryStore.shared.putStill(normalized.data)

        call?.resolve([
            "token": token,
            "frameUrl": "cadre-native://frame/\(token)",
            "width": normalized.width,
            "height": normalized.height,
            "byteSize": normalized.data.count,
            "mimeType": "image/jpeg",
            "zoomMode": currentZoomMode,
            "captureSource": "native-avfoundation",
        ])
    }

    @objc func purgeFrame(_ call: CAPPluginCall) {
        if let token = call.getString("token"), !token.isEmpty {
            NativeFrameMemoryStore.shared.purgeStill(token: token)
        }
        call.resolve()
    }

    @objc func purgeAllFrames(_ call: CAPPluginCall) {
        NativeFrameMemoryStore.shared.purgeAll()
        call.resolve()
    }

    @objc func saveToPhotos(_ call: CAPPluginCall) {
        guard let base64 = call.getString("base64Data"),
              let data = Data(base64Encoded: base64, options: .ignoreUnknownCharacters) else {
            call.reject("Missing or invalid base64Data.")
            return
        }

        let performSave = {
            PHPhotoLibrary.shared().performChanges({
                let request = PHAssetCreationRequest.forAsset()
                request.addResource(with: .photo, data: data, options: nil)
            }) { success, error in
                if success {
                    call.resolve(["saved": true])
                } else {
                    call.reject("Failed to save photo: \(error?.localizedDescription ?? "unknown error")")
                }
            }
        }

        let status = PHPhotoLibrary.authorizationStatus(for: .addOnly)
        switch status {
        case .authorized, .limited:
            performSave()
        case .notDetermined:
            PHPhotoLibrary.requestAuthorization(for: .addOnly) { nextStatus in
                if nextStatus == .authorized || nextStatus == .limited {
                    performSave()
                } else {
                    call.reject("Photo Library add permission denied.")
                }
            }
        default:
            call.reject("Photo Library add permission denied.")
        }
    }

    public func captureOutput(
        _ output: AVCaptureOutput,
        didOutput sampleBuffer: CMSampleBuffer,
        from connection: AVCaptureConnection
    ) {
        guard analysisMode != "paused", analysisTargetFps > 0 else { return }

        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        let minIntervalMs = Int64(1000 / max(1, analysisTargetFps))
        guard nowMs - lastAnalysisEmitMs >= minIntervalMs, !analysisBusy else { return }
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }

        analysisBusy = true
        lastAnalysisEmitMs = nowMs
        defer { analysisBusy = false }

        let ciImage = CIImage(cvPixelBuffer: pixelBuffer)
        let extent = ciImage.extent
        let scale = min(
            1.0,
            min(
                CGFloat(analysisMaxWidth) / max(1.0, extent.width),
                CGFloat(analysisMaxHeight) / max(1.0, extent.height)
            )
        )
        let scaled = scale < 0.999 ? ciImage.transformed(by: CGAffineTransform(scaleX: scale, y: scale)) : ciImage
        guard let cgImage = ciContext.createCGImage(scaled, from: scaled.extent) else { return }
        let uiImage = UIImage(cgImage: cgImage)
        guard let jpegData = uiImage.jpegData(compressionQuality: 0.72) else { return }

        let outW = Int(scaled.extent.width.rounded())
        let outH = Int(scaled.extent.height.rounded())
        let seq = NativeFrameMemoryStore.shared.setAnalysisFrame(
            data: jpegData,
            width: outW,
            height: outH,
            timestampMs: nowMs
        )

        notifyListeners("analysisFrame", [
            "seq": seq,
            "frameUrl": "cadre-native://analysis/\(seq)",
            "width": outW,
            "height": outH,
            "timestampMs": nowMs,
            "facingMode": currentFacingMode,
        ])
    }

    private func applyAnalysisDefaults(_ mode: String) {
        analysisMode = mode
        switch mode {
        case "qr":
            analysisMaxWidth = 640
            analysisMaxHeight = 480
            analysisTargetFps = 8
        case "pose":
            analysisMaxWidth = 320
            analysisMaxHeight = 480
            analysisTargetFps = 15
        default:
            analysisTargetFps = 0
        }
    }

    private func selectPreferredCamera(facingMode: String) -> AVCaptureDevice? {
        if facingMode == "user" {
            return AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .front)
        }
        let discovery = AVCaptureDevice.DiscoverySession(
            deviceTypes: [
                .builtInTripleCamera,
                .builtInDualWideCamera,
                .builtInDualCamera,
                .builtInWideAngleCamera,
            ],
            mediaType: .video,
            position: .back
        )
        return discovery.devices.first
    }

    private func resolveMainWideZoomFactor(for device: AVCaptureDevice) -> CGFloat {
        // On triple / dual-wide virtual devices, switchOver[0] marks the main 1x wide lens (never 0.5x ultrawide).
        if device.deviceType == .builtInTripleCamera || device.deviceType == .builtInDualWideCamera,
           let firstSwitch = device.virtualDeviceSwitchOverVideoFactors.first {
            return CGFloat(firstSwitch.doubleValue)
        }
        return 1.0
    }

    private func hasOptical2xZoom(device: AVCaptureDevice) -> Bool {
        let target = mainWideZoomFactor * 2.0
        return device.activeFormat.videoMaxZoomFactor >= target
    }

    private func applyLensModeInternal(_ lensMode: String) -> [String: Any] {
        guard let device = activeDevice else {
            currentZoomMode = lensMode == "2x" ? "digital-crop" : "native-1x"
            return ["appliedMode": currentZoomMode, "zoomFactor": lensMode == "2x" ? 2 : 1]
        }

        let maxZoom = device.activeFormat.videoMaxZoomFactor
        let minZoom = device.minAvailableVideoZoomFactor
        let target1x = max(minZoom, min(maxZoom, mainWideZoomFactor))
        let target2x = mainWideZoomFactor * 2.0

        var appliedMode = "native-1x"
        var zoomFactor = 1
        var desiredZoom = target1x

        if lensMode == "2x" && maxZoom >= target2x {
            desiredZoom = target2x
            appliedMode = "hardware-zoom"
            zoomFactor = 2
        } else if lensMode == "2x" {
            desiredZoom = target1x
            appliedMode = "digital-crop"
            zoomFactor = 2
        }

        do {
            try device.lockForConfiguration()
            device.videoZoomFactor = desiredZoom
            device.unlockForConfiguration()
        } catch {
            // Keep prior zoom factor on transient lock errors
        }

        currentZoomMode = appliedMode
        return ["appliedMode": appliedMode, "zoomFactor": zoomFactor]
    }

    @available(iOS 16.0, *)
    private func selectMaxPhotoDimensions(for device: AVCaptureDevice, fastBurst12Mp: Bool) -> CMVideoDimensions? {
        let dims = device.activeFormat.supportedMaxPhotoDimensions
        guard !dims.isEmpty else { return nil }

        if fastBurst12Mp {
            let targetPixels = 4032 * 3024
            let withinCap = dims.filter { Int($0.width) * Int($0.height) <= targetPixels + 500_000 }
            if let best = withinCap.max(by: { Int($0.width) * Int($0.height) < Int($1.width) * Int($1.height) }) {
                return best
            }
        }
        // Default: highest sensor resolution preserving Photonic Engine / Deep Fusion (up to 48MP on Pro)
        return dims.max(by: { Int($0.width) * Int($0.height) < Int($1.width) * Int($1.height) })
    }

    private func ensurePreviewLayer(_ rectObj: JSObject?) {
        guard let webView = bridge?.webView, let superview = webView.superview else { return }

        if previewContainer == nil {
            let container = UIView(frame: superview.bounds)
            container.backgroundColor = .black
            container.isUserInteractionEnabled = false
            superview.insertSubview(container, belowSubview: webView)

            let layer = AVCaptureVideoPreviewLayer(session: captureSession)
            layer.videoGravity = .resizeAspectFill
            layer.frame = container.bounds
            container.layer.addSublayer(layer)

            previewContainer = container
            previewLayer = layer
        }

        if let rectObj = rectObj {
            let x = CGFloat(rectObj["x"] as? Double ?? 0)
            let y = CGFloat(rectObj["y"] as? Double ?? 0)
            let width = CGFloat(rectObj["width"] as? Double ?? 0)
            let height = CGFloat(rectObj["height"] as? Double ?? 0)
            if width > 0 && height > 0 {
                applyPreviewRect(CGRect(x: x, y: y, width: width, height: height))
            }
        }
    }

    private func applyPreviewRect(_ rect: CGRect) {
        guard rect.width > 0 && rect.height > 0, let container = previewContainer else { return }
        container.frame = rect
        previewLayer?.frame = container.bounds
    }

    private func removePreviewLayer() {
        previewLayer?.removeFromSuperlayer()
        previewLayer = nil
        previewContainer?.removeFromSuperview()
        previewContainer = nil
    }

    private func makeWebViewTransparent() {
        guard let webView = bridge?.webView else { return }
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
    }

    private func restoreWebViewOpaque() {
        guard let webView = bridge?.webView else { return }
        webView.isOpaque = true
        webView.backgroundColor = UIColor(red: 10/255, green: 10/255, blue: 10/255, alpha: 1)
    }

    private func normalizeJpegUprightAndStripGps(_ rawData: Data, quality: CGFloat) -> (data: Data, width: Int, height: Int) {
        guard let image = UIImage(data: rawData) else {
            return (rawData, 0, 0)
        }

        let targetImage: UIImage
        if image.imageOrientation == .up {
            targetImage = image
        } else {
            let format = UIGraphicsImageRendererFormat.default()
            format.scale = 1.0
            let renderer = UIGraphicsImageRenderer(size: image.size, format: format)
            targetImage = renderer.image { _ in
                image.draw(in: CGRect(origin: .zero, size: image.size))
            }
        }

        // Re-encode only if orientation changed or GPS EXIF metadata was present
        let hasGps = hasGpsMetadata(rawData)
        if image.imageOrientation == .up && !hasGps {
            return (rawData, Int(targetImage.size.width), Int(targetImage.size.height))
        }

        guard let cleanJpeg = targetImage.jpegData(compressionQuality: quality) else {
            return (rawData, Int(targetImage.size.width), Int(targetImage.size.height))
        }
        return (cleanJpeg, Int(targetImage.size.width), Int(targetImage.size.height))
    }

    private func hasGpsMetadata(_ data: Data) -> Bool {
        guard let src = CGImageSourceCreateWithData(data as CFData, nil),
              let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any] else {
            return false
        }
        return props[kCGImagePropertyGPSDictionary] != nil
    }
}
