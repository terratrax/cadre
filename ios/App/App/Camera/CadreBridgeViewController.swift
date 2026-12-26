import Capacitor
import Foundation
import UIKit
import WebKit

/**
 * Custom Capacitor bridge controller that:
 * 1. Registers the inline `CadreCameraPlugin` for full-sensor AVFoundation capture.
 * 2. Registers `CadreNativeSchemeHandler` for zero-disk RAM-only `cadre-native://` frame reads.
 * 3. Excludes app-private storage directories from iCloud Backup (`NSURLIsExcludedFromBackupKey`).
 */
class CadreBridgeViewController: CAPBridgeViewController {
    override func viewDidLoad() {
        excludeAppStorageFromICloudBackup()
        super.viewDidLoad()
    }

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(CadreCameraPlugin())
        bridge?.registerPluginInstance(CadreDeepLinkPlugin())
    }

    override func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
        let config = super.webViewConfiguration(for: instanceConfiguration)
        config.setURLSchemeHandler(CadreNativeSchemeHandler(), forURLScheme: CadreNativeSchemeHandler.scheme)
        return config
    }

    private func excludeAppStorageFromICloudBackup() {
        let fm = FileManager.default
        let directories: [FileManager.SearchPathDirectory] = [
            .applicationSupportDirectory,
            .cachesDirectory,
            .documentDirectory,
        ]
        for dir in directories {
            guard var url = fm.urls(for: dir, in: .userDomainMask).first else { continue }
            if !fm.fileExists(atPath: url.path) {
                try? fm.createDirectory(at: url, withIntermediateDirectories: true, attributes: nil)
            }
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? url.setResourceValues(values)
        }
    }
}
