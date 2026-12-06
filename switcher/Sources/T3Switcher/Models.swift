import Foundation
import SwiftUI
import WebKit
import AppKit

/// One persistent webview per machine. Switching machines only shows or hides it.
@MainActor
final class Page: NSObject, ObservableObject, Identifiable, WKNavigationDelegate, WKUIDelegate {
    let id: UUID
    let machineID: UUID
    @Published var title: String = "Loading…"
    @Published var isLoading = false
    @Published var currentURL: URL?
    let webView: WKWebView
    weak var store: Store?
    private var observers: [NSKeyValueObservation] = []

    init(machineID: UUID, url: URL, store: Store) {
        self.id = machineID
        self.machineID = machineID
        self.store = store
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = WKWebsiteDataStore.default()
        cfg.preferences.javaScriptCanOpenWindowsAutomatically = true
        self.webView = WKWebView(frame: .zero, configuration: cfg)
        super.init()
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.setValue(false, forKey: "drawsBackground")
        observers.append(webView.observe(\.title, options: [.new]) { [weak self] wv, _ in
            Task { @MainActor in
                guard let self, let t = wv.title, !t.isEmpty else { return }
                self.title = t
            }
        })
        observers.append(webView.observe(\.isLoading, options: [.new]) { [weak self] wv, _ in
            Task { @MainActor in self?.isLoading = wv.isLoading }
        })
        observers.append(webView.observe(\.url, options: [.new]) { [weak self] wv, _ in
            Task { @MainActor in self?.currentURL = wv.url }
        })
        webView.load(URLRequest(url: url))
    }

    func load(_ url: URL) { webView.load(URLRequest(url: url)) }
    func reload() { webView.reload() }

    fileprivate var popups: [PopupBridge] = []
    fileprivate func retainPopup(_ p: PopupBridge) { popups.append(p) }
    fileprivate func releasePopup(_ p: PopupBridge) { popups.removeAll { $0 === p } }

    nonisolated func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url
        Task { @MainActor in
            guard let url, let scheme = url.scheme else { decisionHandler(.allow); return }
            if ["about", "blob", "data"].contains(scheme) { decisionHandler(.allow); return }
            // MCP Sign in and other OAuth buttons often navigate with type `.other`, not a link click.
            // Previously those were cancelled silently, so the button appeared to do nothing.
            if OffTailnet.isExternalHTTP(url) {
                OffTailnet.openInDefaultBrowser(url)
                decisionHandler(.cancel)
                return
            }
            if let host = url.host, TailnetURL.isAllowedHost(host) { decisionHandler(.allow); return }
            decisionHandler(.cancel)
        }
    }

    /// window.open / target=_blank: keep tailnet T3 pages in this machine's webview,
    /// but never swallow OAuth popups. about:blank popups are bridged until the real
    /// URL appears, then off-tailnet URLs go to the default browser.
    nonisolated func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        let url = navigationAction.request.url
        if let url, OffTailnet.isExternalHTTP(url) {
            Task { @MainActor in OffTailnet.openInDefaultBrowser(url) }
            return nil
        }
        if let url, let host = url.host, TailnetURL.isAllowedHost(host), !OffTailnet.isAuthFlow(url) {
            Task { @MainActor in
                if let m = self.store?.machines.first(where: { URL(string: $0.url)?.host?.lowercased() == host.lowercased() }),
                   m.id != self.machineID {
                    self.store?.select(machine: m)
                    self.store?.page(for: m.id)?.load(url)
                } else {
                    self.load(url)
                }
            }
            return nil
        }
        // about:blank, missing URL, or a tailnet OAuth start: keep a hidden webview
        // so the scripted navigation can fire, then hand the external URL to the browser.
        let bridge = PopupBridge(configuration: configuration, owner: self)
        Task { @MainActor in
            self.retainPopup(bridge)
            if let url, url.scheme?.lowercased() != "about" {
                if OffTailnet.isExternalHTTP(url) {
                    OffTailnet.openInDefaultBrowser(url)
                    self.releasePopup(bridge)
                } else {
                    bridge.webView.load(URLRequest(url: url))
                }
            }
        }
        return bridge.webView
    }

    nonisolated func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable () -> Void) {
        Task { @MainActor in
            let a = NSAlert(); a.messageText = message; a.addButton(withTitle: "OK"); a.runModal(); completionHandler()
        }
    }
    nonisolated func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable (Bool) -> Void) {
        Task { @MainActor in
            let a = NSAlert(); a.messageText = message
            a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
            completionHandler(a.runModal() == .alertFirstButtonReturn)
        }
    }
}


/// Resolves window.open(about:blank) and tailnet OAuth start pages, then opens the
/// real provider URL in the default browser so the callback can return to T3.
final class PopupBridge: NSObject, WKNavigationDelegate, WKUIDelegate {
    let webView: WKWebView
    weak var owner: Page?

    init(configuration: WKWebViewConfiguration, owner: Page) {
        self.webView = WKWebView(frame: .zero, configuration: configuration)
        self.owner = owner
        super.init()
        webView.navigationDelegate = self
        webView.uiDelegate = self
    }

    nonisolated func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url
        Task { @MainActor in
            guard let url else { decisionHandler(.allow); return }
            if OffTailnet.isExternalHTTP(url) {
                OffTailnet.openInDefaultBrowser(url)
                decisionHandler(.cancel)
                if let owner { owner.releasePopup(self) }
                return
            }
            decisionHandler(.allow)
        }
    }

    nonisolated func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        let url = navigationAction.request.url
        if let url, OffTailnet.isExternalHTTP(url) {
            Task { @MainActor in
                OffTailnet.openInDefaultBrowser(url)
                if let owner { owner.releasePopup(self) }
            }
            return nil
        }
        return nil
    }
}


enum Presence { case unknown, online, offline }

@MainActor
final class Store: ObservableObject {
    @Published var machines: [Machine] = []
    @Published var pages: [Page] = []
    @Published var selectedMachineID: UUID?
    @Published var presence: [UUID: Presence] = [:]
    @Published var showAddMachine = false
    @Published var showPairing = false
    @Published var pairingMachine: Machine?
    @Published var renaming: Machine?

    private let machinesKey = "machines.v1"
    private let selectedKey = "selectedMachine.v1"
    private var timer: Timer?
    private var keyMonitor: Any?
    private let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 4
        c.waitsForConnectivity = false
        return URLSession(configuration: c)
    }()

    init() {
        if let d = UserDefaults.standard.data(forKey: machinesKey),
           let m = try? JSONDecoder().decode([Machine].self, from: d), !m.isEmpty {
            machines = m
        } else {
            machines = Machine.defaults
            if !machines.isEmpty { saveMachines() }
        }
        // Drop the old multi-tab list; one webview per machine, kept alive.
        UserDefaults.standard.removeObject(forKey: "tabs.v1")
        for m in machines { _ = ensurePage(m) }
        if let s = UserDefaults.standard.string(forKey: selectedKey),
           let u = UUID(uuidString: s), machines.contains(where: { $0.id == u }) {
            selectedMachineID = u
        } else {
            selectedMachineID = machines.first?.id
        }
        refreshPresence()
        timer = Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.refreshPresence() }
        }
        installKeyMonitor()
    }

    /// ⌘1–⌘9 switch machines even when the webview is first responder (T3 would otherwise swallow them).
    /// Leaves the shortcut alone when a text field in one of our sheets is focused.
    private func installKeyMonitor() {
        // Use hardware key codes so ⌘1–⌘9 work on AZERTY as well as ANSI.
        let machineKeys: [UInt16: Int] = [18: 1, 19: 2, 20: 3, 21: 4, 23: 5, 22: 6, 26: 7, 28: 8, 25: 9]
        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard let self else { return event }
            let flags = event.modifierFlags
            guard flags.contains(.command),
                  !flags.contains(.shift), !flags.contains(.option), !flags.contains(.control),
                  let n = machineKeys[event.keyCode] else { return event }
            if let fr = NSApp.keyWindow?.firstResponder, fr is NSTextView || fr is NSTextField { return event }
            Task { @MainActor in self.selectMachine(at: n - 1) }
            return nil
        }
    }

    var selectedMachine: Machine? { machines.first { $0.id == selectedMachineID } }
    var selectedPage: Page? { pages.first { $0.machineID == selectedMachineID } }
    /// Alias used by the CLI harness.
    var selectedTab: Page? { selectedPage }
    func machine(_ id: UUID) -> Machine? { machines.first { $0.id == id } }
    func page(for id: UUID) -> Page? { pages.first { $0.machineID == id } }

    @discardableResult
    func ensurePage(_ m: Machine, url: URL? = nil) -> Page? {
        if let existing = page(for: m.id) {
            if let url { existing.load(url) }
            return existing
        }
        guard let target = url ?? URL(string: m.url) else { return nil }
        let p = Page(machineID: m.id, url: target, store: self)
        pages.append(p)
        return p
    }

    func select(machine: Machine) {
        _ = ensurePage(machine)
        selectedMachineID = machine.id
        UserDefaults.standard.set(machine.id.uuidString, forKey: selectedKey)
    }

    func selectMachine(at index: Int) {
        guard machines.indices.contains(index) else { return }
        select(machine: machines[index])
    }

    /// Kept for CLI / pairing: load a URL in that machine's single webview and select it.
    @discardableResult
    func openTab(machineID: UUID, url: URL? = nil) -> Page? {
        guard let m = machine(machineID) else { return nil }
        let p = ensurePage(m, url: url)
        selectedMachineID = m.id
        UserDefaults.standard.set(m.id.uuidString, forKey: selectedKey)
        return p
    }

    func addMachine(name: String, urlString: String) -> String? {
        guard let u = TailnetURL.normalize(urlString) else {
            return "URL refused: only Tailscale addresses (*.ts.net, 100.x, MagicDNS name) are accepted."
        }
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let m = Machine(name: n.isEmpty ? (u.host ?? "T3") : n, url: TailnetURL.origin(of: u))
        machines.append(m)
        saveMachines()
        select(machine: m)
        refreshPresence()
        return nil
    }

    func rename(_ m: Machine, to name: String) {
        guard let i = machines.firstIndex(of: m) else { return }
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if !n.isEmpty { machines[i].name = n; saveMachines() }
    }

    func remove(_ m: Machine) {
        pages.removeAll { $0.machineID == m.id }
        machines.removeAll { $0.id == m.id }
        presence[m.id] = nil
        saveMachines()
        if selectedMachineID == m.id { selectedMachineID = machines.first?.id }
        if let id = selectedMachineID { UserDefaults.standard.set(id.uuidString, forKey: selectedKey) }
    }

    func move(from: IndexSet, to: Int) {
        machines.move(fromOffsets: from, toOffset: to); saveMachines()
    }

    /// Accepts a pairing link, loads it in the matching machine's existing webview.
    func openPairing(_ text: String) -> String? {
        let candidate = text.split(whereSeparator: { $0.isWhitespace }).map(String.init).first { $0.contains("://") } ?? text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = TailnetURL.normalize(candidate), let host = url.host else {
            return "Invalid link, or not a Tailscale address."
        }
        if let m = machines.first(where: { URL(string: $0.url)?.host?.lowercased() == host.lowercased() }) {
            _ = openTab(machineID: m.id, url: url)
            return nil
        }
        let m = Machine(name: host.split(separator: ".").first.map(String.init) ?? host, url: TailnetURL.origin(of: url))
        machines.append(m); saveMachines()
        _ = openTab(machineID: m.id, url: url)
        refreshPresence()
        return nil
    }

    func pairFromFile(_ path: String) -> String? {
        guard let raw = try? String(contentsOfFile: path, encoding: .utf8) else {
            return "unreadable file"
        }
        var candidate: String?
        for line in raw.components(separatedBy: .newlines) {
            let t = line.trimmingCharacters(in: .whitespaces)
            if t.lowercased().hasPrefix("pairing url:") {
                candidate = String(t.split(separator: ":", maxSplits: 1).last ?? "").trimmingCharacters(in: .whitespaces)
                break
            }
        }
        if candidate == nil {
            for word in raw.split(whereSeparator: { $0.isWhitespace }) {
                let w = String(word)
                if w.contains("://"), TailnetURL.normalize(w) != nil { candidate = w; break }
            }
        }
        guard let candidate else { return "no URL in the file" }
        return openPairing(candidate)
    }

    func refreshPresence() {
        for m in machines {
            guard let u = URL(string: m.url) else { continue }
            let id = m.id
            var req = URLRequest(url: u); req.httpMethod = "GET"; req.timeoutInterval = 4
            session.dataTask(with: req) { [weak self] _, resp, _ in
                let state: Presence = (resp as? HTTPURLResponse) != nil ? .online : .offline
                Task { @MainActor in self?.presence[id] = state }
            }.resume()
        }
    }

    func dot(_ id: UUID) -> String {
        switch presence[id] ?? .unknown { case .online: return "🟢"; case .offline: return "🔴"; case .unknown: return "⚪️" }
    }

    func presenceLabel(_ id: UUID) -> String {
        switch presence[id] ?? .unknown {
        case .online: return "online"
        case .offline: return "offline"
        case .unknown: return "unknown"
        }
    }

    func classify(_ page: Page) async -> (state: String, title: String, host: String, path: String) {
        let href = page.webView.url
        let host = href?.host ?? ""
        let path = href?.path ?? ""
        let title = page.webView.title ?? ""
        var text = ""
        if let s = try? await page.webView.evaluateJavaScript("document.body ? document.body.innerText.slice(0,400) : ''") as? String {
            text = s
        }
        let low = (text + " " + path + " " + title).lowercased()
        let state: String
        // "failed to start" is too broad: the T3 shell often shows "MCP server X failed to start"
        // on an already-paired home screen, which used to abort pairing checks.
        if low.contains("invalid pairing token") { state = "invalid-token" }
        else if path.hasPrefix("/pair") || low.contains("pair with this environment") || low.contains("this pairing link") {
            if low.contains("expired") || low.contains("invalid pairing") { state = "invalid-token" }
            else { state = "pairing-screen" }
        }
        else if page.webView.isLoading && text.isEmpty { state = "loading" }
        else if !host.isEmpty { state = "paired" }
        else { state = "loading" }
        return (state, title, host, path)
    }

    func statusPayload() async -> [[String: String]] {
        var rows: [[String: String]] = []
        for m in machines {
            if let page = page(for: m.id) {
                let c = await classify(page)
                rows.append(["machine": m.name, "state": c.state, "title": c.title, "host": c.host, "path": c.path, "presence": presenceLabel(m.id)])
            } else {
                rows.append(["machine": m.name, "state": "no-tab", "title": "", "host": "", "path": "", "presence": presenceLabel(m.id)])
            }
        }
        if let sel = selectedMachine { rows.append(["_selected": sel.name]) }
        return rows
    }

    func writeStatus(to path: String) async {
        let rows = await statusPayload()
        if let d = try? JSONSerialization.data(withJSONObject: rows, options: [.prettyPrinted, .sortedKeys]),
           let s = String(data: d, encoding: .utf8) {
            try? s.write(to: URL(fileURLWithPath: path), atomically: true, encoding: .utf8)
        }
    }

    private func saveMachines() {
        if let d = try? JSONEncoder().encode(machines) { UserDefaults.standard.set(d, forKey: machinesKey) }
    }
}
