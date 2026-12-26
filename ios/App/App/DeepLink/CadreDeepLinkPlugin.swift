import Capacitor
import Foundation

/**
 * Inline Capacitor 7 plugin delivering `cadre://`, silent legacy `bc2://`,
 * and verified `https://cadre.clarovi.io/{connect,pair}` Universal Links with
 * one-time launch consumption so bearer tokens in `#fragment` are never replayed.
 */
@objc(CadreDeepLinkPlugin)
public class CadreDeepLinkPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "CadreDeepLinkPlugin"
    public let jsName = "CadreDeepLink"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "consumeLaunchUrl", returnType: CAPPluginReturnPromise)
    ]

    private let lock = NSLock()
    private var pendingLaunchUrl: String?
    private var lastConsumedUrl: String?
    private var observers: [NSObjectProtocol] = []

    override public func load() {
        let center = NotificationCenter.default
        let urlObserver = center.addObserver(
            forName: Notification.Name.capacitorOpenURL,
            object: nil,
            queue: .main
        ) { [weak self] notification in
            guard let self = self,
                  let dict = notification.object as? [String: Any],
                  let url = dict["url"] as? URL else {
                return
            }
            self.handleIncoming(url: url, notify: true)
        }

        let universalObserver = center.addObserver(
            forName: Notification.Name.capacitorOpenUniversalLink,
            object: nil,
            queue: .main
        ) { [weak self] notification in
            guard let self = self,
                  let dict = notification.object as? [String: Any],
                  let url = dict["url"] as? URL else {
                return
            }
            self.handleIncoming(url: url, notify: true)
        }

        observers = [urlObserver, universalObserver]

        if let launchUrl = ApplicationDelegateProxy.shared.lastURL {
            handleIncoming(url: launchUrl, notify: false)
        }
    }

    deinit {
        for observer in observers {
            NotificationCenter.default.removeObserver(observer)
        }
    }

    private func handleIncoming(url: URL, notify: Bool) {
        guard Self.isSupportedDeepLinkUrl(url) else { return }
        let raw = url.absoluteString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !raw.isEmpty else { return }

        lock.lock()
        pendingLaunchUrl = raw
        if notify {
            lastConsumedUrl = nil
        }
        lock.unlock()

        if notify {
            notifyListeners("appUrlOpen", data: ["url": raw], retainUntilConsumed: true)
        }
    }

    @objc func consumeLaunchUrl(_ call: CAPPluginCall) {
        lock.lock()
        let captured = pendingLaunchUrl
        pendingLaunchUrl = nil
        let shouldReturn: String?
        if let value = captured, value != lastConsumedUrl {
            lastConsumedUrl = value
            shouldReturn = value
        } else {
            shouldReturn = nil
        }
        lock.unlock()

        if let url = shouldReturn {
            call.resolve(["url": url])
        } else {
            call.resolve(["url": NSNull()])
        }
    }

    static func isSupportedDeepLinkUrl(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased() else { return false }
        if scheme == "cadre" || scheme == "bc2" {
            return true
        }
        if scheme == "https" {
            let host = url.host?.lowercased() ?? ""
            let path = url.path
            let supportedPath =
                path == "/connect" ||
                path.hasPrefix("/connect/") ||
                path == "/pair" ||
                path.hasPrefix("/pair/")
            return host == "cadre.clarovi.io" && supportedPath
        }
        return false
    }
}
