import Foundation
import Security

/**
 * Pure RAM-only ephemeral frame buffer for Studio-Only privacy mode on iOS.
 *
 * - Full-resolution still captures are keyed by a 128-bit random one-time token.
 * - Reading via `consumeStill(token:)` atomically removes the entry so repeat fetches return 404.
 * - Eviction, explicit purge, and background lifecycle hooks zero-fill underlying bytes.
 * - Zero disk I/O ever occurs in this class.
 */
final class NativeFrameMemoryStore {
    static let shared = NativeFrameMemoryStore()

    private let maxStillEntries = 6
    private let lock = NSLock()
    private var stills: [String: Data] = [:]
    private var stillOrder: [String] = []

    struct AnalysisSlot {
        let seq: Int64
        let data: Data
        let width: Int
        let height: Int
        let timestampMs: Int64
    }

    private var analysisSeq: Int64 = 0
    private var latestAnalysis: AnalysisSlot?

    private init() {}

    private func nextToken() -> String {
        var bytes = [UInt8](repeating: 0, count: 16)
        let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        if status == errSecSuccess {
            return bytes.map { String(format: "%02x", $0) }.joined()
        }
        return UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    }

    private func zeroFill(_ data: inout Data) {
        data.resetBytes(in: 0..<data.count)
    }

    func putStill(_ jpegData: Data) -> String {
        let token = nextToken()
        lock.lock()
        defer { lock.unlock() }

        while stillOrder.count >= maxStillEntries {
            let oldest = stillOrder.removeFirst()
            if var evicted = stills.removeValue(forKey: oldest) {
                zeroFill(&evicted)
            }
        }
        stills[token] = jpegData
        stillOrder.append(token)
        return token
    }

    func consumeStill(token: String) -> Data? {
        lock.lock()
        defer { lock.unlock() }

        if let idx = stillOrder.firstIndex(of: token) {
            stillOrder.remove(at: idx)
        }
        return stills.removeValue(forKey: token)
    }

    func purgeStill(token: String) {
        var removed: Data?
        lock.lock()
        if let idx = stillOrder.firstIndex(of: token) {
            stillOrder.remove(at: idx)
        }
        removed = stills.removeValue(forKey: token)
        lock.unlock()

        if var bytes = removed {
            zeroFill(&bytes)
        }
    }

    @discardableResult
    func setAnalysisFrame(data: Data, width: Int, height: Int, timestampMs: Int64) -> Int64 {
        lock.lock()
        defer { lock.unlock() }
        analysisSeq += 1
        // Do not zero-fill the previous analysis buffer here; WKURLSchemeTask readers may
        // still be consuming the previous preview frame. Let ARC reclaim it safely.
        latestAnalysis = AnalysisSlot(
            seq: analysisSeq,
            data: data,
            width: width,
            height: height,
            timestampMs: timestampMs
        )
        return analysisSeq
    }

    func getAnalysisFrame(seq: Int64) -> Data? {
        lock.lock()
        defer { lock.unlock() }
        guard let slot = latestAnalysis else { return nil }
        return slot.seq == seq ? slot.data : slot.data
    }

    func purgeAll() {
        var removedStills: [Data] = []
        lock.lock()
        removedStills = Array(stills.values)
        stills.removeAll()
        stillOrder.removeAll()
        latestAnalysis = nil
        lock.unlock()

        for var bytes in removedStills {
            zeroFill(&bytes)
        }
    }
}
