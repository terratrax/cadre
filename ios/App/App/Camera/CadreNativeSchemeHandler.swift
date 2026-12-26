import Foundation
import WebKit

/**
 * Custom WKURLSchemeHandler serving RAM-only native camera frames over `cadre-native://`.
 *
 * - `cadre-native://frame/<token>`: consumes once from RAM, subsequent requests return 404.
 * - `cadre-native://analysis/<seq>`: serves the latest downscaled analysis JPEG for MediaPipe/jsQR.
 */
final class CadreNativeSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "cadre-native"

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            respond(task: urlSchemeTask, url: URL(string: "cadre-native://invalid")!, status: 400, mimeType: "text/plain", data: Data())
            return
        }

        let host = url.host ?? ""
        let trimmedPath = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))

        if host == "frame" {
            if let data = NativeFrameMemoryStore.shared.consumeStill(token: trimmedPath) {
                respond(task: urlSchemeTask, url: url, status: 200, mimeType: "image/jpeg", data: data)
            } else {
                respond(task: urlSchemeTask, url: url, status: 404, mimeType: "text/plain", data: Data())
            }
            return
        }

        if host == "analysis" {
            let seq = Int64(trimmedPath) ?? -1
            if let data = NativeFrameMemoryStore.shared.getAnalysisFrame(seq: seq) {
                respond(task: urlSchemeTask, url: url, status: 200, mimeType: "image/jpeg", data: data)
            } else {
                respond(task: urlSchemeTask, url: url, status: 404, mimeType: "text/plain", data: Data())
            }
            return
        }

        respond(task: urlSchemeTask, url: url, status: 404, mimeType: "text/plain", data: Data())
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        // Responses are fulfilled synchronously from memory; nothing to cancel.
    }

    private func respond(
        task: WKURLSchemeTask,
        url: URL,
        status: Int,
        mimeType: String,
        data: Data
    ) {
        let headers: [String: String] = [
            "Content-Type": mimeType,
            "Content-Length": String(data.count),
            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
            "Pragma": "no-cache",
            "Access-Control-Allow-Origin": "*",
        ]
        if let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers) {
            task.didReceive(response)
            task.didReceive(data)
            task.didFinish()
        } else {
            task.didFailWithError(NSError(domain: "CadreNativeScheme", code: status, userInfo: nil))
        }
    }
}
