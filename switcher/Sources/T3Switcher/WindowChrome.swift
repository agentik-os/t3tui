import SwiftUI
import AppKit

/// Live metrics: tab leading inset and the traffic-lights’ vertical centre, measured in the chrome view.
final class ChromeState: ObservableObject {
    static let shared = ChromeState()
    @Published var tabLeading: CGFloat = 80
    /// Vertical centre of the close button, in points from the top of the 40 pt chrome.
    @Published var lightCenterFromTop: CGFloat = 26
    /// Height of the unified bar (titlebar + toolbar) in points; the SwiftUI chrome fills exactly this.
    @Published var barHeight: CGFloat = 52
}

/// Overlay title bar. Traffic lights stay in the system titlebar (so they remain visible and clickable).
/// Their frames are measured each layout; the SwiftUI tabs are padded so they share that vertical centre.
struct WindowChrome: NSViewRepresentable {
    func makeNSView(context: Context) -> HookView {
        let v = HookView()
        DispatchQueue.main.async { Self.apply(v.window, anchor: v) }
        return v
    }

    func updateNSView(_ v: HookView, context: Context) {
        DispatchQueue.main.async { Self.apply(v.window, anchor: v) }
    }

    static let chromeHeight: CGFloat = 52
    static let pillHeight: CGFloat = 28
    /// Gap between the green button and the first tab (Termius/Safari: ~16-20 pt).
    static let afterLights: CGFloat = 18
    static var trafficInset: CGFloat { ChromeState.shared.tabLeading }

    static func snap(_ v: CGFloat, scale: CGFloat) -> CGFloat {
        guard scale > 0 else { return v.rounded() }
        return (v * scale).rounded() / scale
    }

    static func apply(_ window: NSWindow?, anchor: HookView? = nil) {
        guard let w = window else { return }
        w.titleVisibility = .hidden
        w.titlebarAppearsTransparent = true
        w.styleMask.insert(.fullSizeContentView)
        // An (empty) unified toolbar makes AppKit build the tall Safari/Termius-style bar and place the
        // traffic lights itself: vertically centred, with the standard leading inset.
        if w.toolbar == nil {
            let tb = NSToolbar(identifier: "T3SwitcherChrome")
            tb.showsBaselineSeparator = false
            tb.allowsUserCustomization = false
            tb.displayMode = .iconOnly
            w.toolbar = tb
        }
        if #available(macOS 11.0, *) {
            w.toolbarStyle = .unified
            w.titlebarSeparatorStyle = .none
        }
        w.isMovableByWindowBackground = false
        w.tabbingMode = .disallowed
        w.backgroundColor = .clear
        watch(w)
        measure(in: w, anchor: anchor ?? findAnchor(in: w.contentView))
    }

    static func findAnchor(in view: NSView?) -> HookView? {
        guard let view else { return nil }
        if let h = view as? HookView { return h }
        for s in view.subviews {
            if let h = findAnchor(in: s) { return h }
        }
        return nil
    }

    /// Do not reparent or move the titlebar container (both previously hid or threw the buttons off-screen).
    /// Only publish the lights’ mid-line and the first-tab inset so SwiftUI can line up with them.
    static func measure(in window: NSWindow, anchor: HookView?) {
        guard let close = window.standardWindowButton(.closeButton),
              let zoom = window.standardWindowButton(.zoomButton),
              let anchor, anchor.bounds.height > 1 else { return }

        let scale = window.backingScaleFactor
        let mid = close.convert(NSPoint(x: close.bounds.midX, y: close.bounds.midY), to: anchor)
        let fromTop = anchor.isFlipped ? mid.y : (anchor.bounds.height - mid.y)
        let zoomInBar = zoom.convert(zoom.bounds, to: anchor)
        let inset = snap(zoomInBar.maxX + afterLights, scale: scale)
        let center = snap(fromTop, scale: scale)

        if inset > 40, abs(ChromeState.shared.tabLeading - inset) > 0.25 {
            ChromeState.shared.tabLeading = inset
        }
        let bar = snap(window.frame.height - window.contentLayoutRect.height, scale: scale)
        if !window.styleMask.contains(.fullScreen), bar >= 40, bar <= 80,
           abs(ChromeState.shared.barHeight - bar) > 0.25 {
            ChromeState.shared.barHeight = bar
        }
        if center > 2, center < 80, abs(ChromeState.shared.lightCenterFromTop - center) > 0.25 {
            ChromeState.shared.lightCenterFromTop = center
        }
    }

    private static var watched = Set<ObjectIdentifier>()

    static func watch(_ window: NSWindow) {
        let id = ObjectIdentifier(window)
        guard !watched.contains(id) else { return }
        watched.insert(id)
        let names: [Notification.Name] = [
            NSWindow.didResizeNotification,
            NSWindow.didEndLiveResizeNotification,
            NSWindow.didBecomeKeyNotification,
            NSWindow.didResignKeyNotification,
            NSWindow.didEnterFullScreenNotification,
            NSWindow.didExitFullScreenNotification,
            NSWindow.didChangeBackingPropertiesNotification,
        ]
        for name in names {
            NotificationCenter.default.addObserver(forName: name, object: window, queue: .main) { note in
                guard let w = note.object as? NSWindow else { return }
                WindowChrome.apply(w)
            }
        }
    }

    final class HookView: NSView {
        override var mouseDownCanMoveWindow: Bool { true }
        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            WindowChrome.apply(window, anchor: self)
        }

        override func layout() {
            super.layout()
            WindowChrome.apply(window, anchor: self)
        }

        override func viewDidChangeBackingProperties() {
            super.viewDidChangeBackingProperties()
            WindowChrome.apply(window, anchor: self)
        }
    }
}

struct VisualEffect: NSViewRepresentable {
    var material: NSVisualEffectView.Material = .headerView
    var blending: NSVisualEffectView.BlendingMode = .behindWindow

    func makeNSView(context: Context) -> NSVisualEffectView {
        let v = NSVisualEffectView()
        v.material = material
        v.blendingMode = blending
        v.state = .followsWindowActiveState
        return v
    }

    func updateNSView(_ v: NSVisualEffectView, context: Context) {
        v.material = material
        v.blendingMode = blending
    }
}
