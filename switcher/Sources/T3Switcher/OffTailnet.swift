import Foundation
import AppKit

enum OffTailnet {
    static func isExternalHTTP(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return false }
        if let host = url.host { return !TailnetURL.isAllowedHost(host) }
        return true
    }

    static func isAuthFlow(_ url: URL) -> Bool {
        let s = (url.path + " " + (url.query ?? "") + " " + url.absoluteString).lowercased()
        return s.contains("oauth") || s.contains("sign-in") || s.contains("signin") || s.contains("mcp-oauth")
    }

    /// Tests can set this to capture OAuth URLs without opening the default browser.
    static var testOpenSink: ((URL) -> Void)?

    static func openInDefaultBrowser(_ url: URL) {
        if let testOpenSink {
            testOpenSink(url)
            return
        }
        NSWorkspace.shared.open(url)
    }
}
