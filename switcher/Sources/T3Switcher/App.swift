import SwiftUI
import WebKit
import AppKit

final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool { true }
    func applicationDidFinishLaunching(_ notification: Notification) {
        // Re-apply chrome once the window exists (SwiftUI creates it after launch).
        DispatchQueue.main.async {
            NSApp.windows.forEach { WindowChrome.apply($0) }
        }
    }
    func applicationDidBecomeActive(_ notification: Notification) {
        NSApp.windows.forEach { WindowChrome.apply($0) }
    }
}

enum Cli {
    static var pairFiles: [String] = []
    static var statusFile: String?
    static var reportState = false
    static var uiTest = false
    static var quitAfter = false
    static var selftest = false

    static func parse() {
        var i = 1
        let a = CommandLine.arguments
        while i < a.count {
            switch a[i] {
            case "--open-pairing-file", "--pair-file":
                i += 1
                if i < a.count { pairFiles.append(a[i]) }
            case "--status-file":
                i += 1
                if i < a.count { statusFile = a[i] }
            case "--report-state": reportState = true
            case "--ui-test": uiTest = true
            case "--quit-after": quitAfter = true
            case "--selftest": selftest = true; reportState = true; quitAfter = true
            default: break
            }
            i += 1
        }
    }

    @MainActor
    static func run(store: Store) {
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 800_000_000)
            var ui: [String: String] = [:]

            for path in pairFiles {
                let err = store.pairFromFile(path)
                let name = URL(fileURLWithPath: path).deletingPathExtension().lastPathComponent
                if let err {
                    ui["pair:\(name)"] = "error:\(err)"
                    continue
                }
                // Wait for the selected tab to leave the pairing screen (or report failure).
                guard let tab = store.selectedTab else { ui["pair:\(name)"] = "no-tab"; continue }
                var state = "loading"
                for _ in 0..<24 {
                    try? await Task.sleep(nanoseconds: 1_000_000_000)
                    state = await store.classify(tab).state
                    if state == "paired" || state == "invalid-token" || state == "failed" { break }
                }
                ui["pair:\(name)"] = state
            }

            if uiTest {
                let before = store.machines.count
                let addErr = store.addMachine(name: "TMP-UI-TEST", urlString: "https://selftest-host.example.ts.net")
                let added = store.machines.contains(where: { $0.name == "TMP-UI-TEST" })
                if let m = store.machines.first(where: { $0.name == "TMP-UI-TEST" }) {
                    store.rename(m, to: "TMP-UI-RENAMED")
                }
                let renamed = store.machines.contains(where: { $0.name == "TMP-UI-RENAMED" })
                if let m = store.machines.first(where: { $0.name == "TMP-UI-RENAMED" }) {
                    store.remove(m)
                }
                let removed = !store.machines.contains(where: { $0.name.hasPrefix("TMP-UI-") }) && store.machines.count == before
                // Exercise ⌘1–⌘4 equivalents.
                var selected: [String] = []
                for i in 0..<min(4, store.machines.count) {
                    store.selectMachine(at: i)
                    selected.append(store.selectedMachine?.name ?? "?")
                }
                ui["add"] = addErr ?? (added ? "ok" : "failed")
                ui["rename"] = renamed ? "ok" : "failed"
                ui["remove"] = removed ? "ok" : "failed"
                ui["select1to4"] = selected.joined(separator: ",")
            }

            if reportState || !pairFiles.isEmpty || uiTest, let path = statusFile ?? (quitAfter ? "/tmp/t3switcher-status.json" : nil) {
                var rows = await store.statusPayload()
                if !ui.isEmpty { rows.append(ui) }
                if let d = try? JSONSerialization.data(withJSONObject: rows, options: [.prettyPrinted, .sortedKeys]),
                   let s = String(data: d, encoding: .utf8) {
                    try? s.write(to: URL(fileURLWithPath: path), atomically: true, encoding: .utf8)
                    if quitAfter { print("status-file:\(path)") }
                }
            } else if let path = statusFile {
                await store.writeStatus(to: path)
            }

            if quitAfter {
                fflush(stdout)
                exit(0)
            }

            // Keep writing status when the selection changes, if a file was given.
            if let path = statusFile {
                Timer.scheduledTimer(withTimeInterval: 0.6, repeats: true) { _ in
                    Task { @MainActor in await store.writeStatus(to: path) }
                }
            }
        }
    }
}

@main
struct T3SwitcherApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) var delegate
    @StateObject private var store = Store()
    @Environment(\.openWindow) private var openWindow

    init() { Cli.parse() }

    var body: some Scene {
        Window("T3 Switcher", id: "main") {
            ContentView()
                .environmentObject(store)
                .background(WindowChrome())
                .onAppear { Cli.run(store: store) }
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1280, height: 820)
        .windowResizability(.contentMinSize)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("Add a machine…") { store.showAddMachine = true }
                    .keyboardShortcut("n", modifiers: [.command, .shift])
                Button("Reload") { store.selectedPage?.reload() }
                    .keyboardShortcut("r", modifiers: .command)
            }
            CommandMenu("Machines") {
                ForEach(Array(store.machines.enumerated()), id: \.element.id) { idx, m in
                    if idx < 9 {
                        Button("\(store.dot(m.id)) \(m.name)") { store.selectMachine(at: idx) }
                            .keyboardShortcut(KeyEquivalent(Character("\(idx + 1)")), modifiers: .command)
                    } else {
                        Button("\(store.dot(m.id)) \(m.name)") { store.select(machine: m) }
                    }
                }
                Divider()
                Button("Open a pairing link…") { store.showPairing = true }
                    .keyboardShortcut("p", modifiers: [.command, .shift])
                Button("Refresh online status") { store.refreshPresence() }
            }
        }

        MenuBarExtra("T3 Switcher", systemImage: "rectangle.3.group") {
            ForEach(store.machines) { m in
                Button("\(store.dot(m.id)) \(m.name)") {
                    store.select(machine: m)
                    show()
                }
            }
            Divider()
            Button("Show window") { show() }
            Button("Open a pairing link…") { store.showPairing = true; show() }
            Divider()
            Button("Quit T3 Switcher") { NSApp.terminate(nil) }.keyboardShortcut("q")
        }
    }

    private func show() {
        openWindow(id: "main")
        NSApp.activate(ignoringOtherApps: true)
        NSApp.windows.forEach { WindowChrome.apply($0) }
    }
}
