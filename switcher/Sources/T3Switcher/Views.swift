import SwiftUI
import WebKit
import AppKit

/// All machine webviews stay in the tree; only the selected one is visible, so switching is instant.
struct WebHost: NSViewRepresentable {
    @ObservedObject var store: Store

    func makeNSView(context: Context) -> NSView { NSView() }

    func updateNSView(_ container: NSView, context: Context) {
        let wanted = Set(store.pages.map { ObjectIdentifier($0.webView) })
        for sub in container.subviews where !wanted.contains(ObjectIdentifier(sub)) {
            sub.removeFromSuperview()
        }
        for page in store.pages {
            let wv = page.webView
            if wv.superview !== container {
                wv.autoresizingMask = [.width, .height]
                container.addSubview(wv)
            }
            wv.frame = container.bounds
            wv.isHidden = page.machineID != store.selectedMachineID
        }
    }
}

struct StatusDot: View {
    let state: Presence
    var body: some View {
        Circle()
            .fill(color)
            .frame(width: 7, height: 7)
            .overlay(Circle().stroke(Color.primary.opacity(0.12), lineWidth: 0.5))
            .help(state == .online ? "Online" : state == .offline ? "Offline" : "Checking…")
    }
    var color: Color {
        switch state {
        case .online: return Color(red: 0.22, green: 0.78, blue: 0.45)
        case .offline: return Color(red: 0.90, green: 0.28, blue: 0.28)
        case .unknown: return Color.secondary.opacity(0.45)
        }
    }
}

struct ContentView: View {
    @EnvironmentObject var store: Store
    var body: some View {
        VStack(spacing: 0) {
            ChromeBar()
            WebHost(store: store)
                .background(VisualEffect(material: .contentBackground))
        }
        .background(VisualEffect(material: .headerView))
        .frame(minWidth: 960, minHeight: 620)
        .ignoresSafeArea(.container, edges: .top)
        .onAppear { if store.machines.isEmpty { store.showAddMachine = true } }
        .sheet(isPresented: $store.showAddMachine) { AddMachineSheet() }
        .sheet(isPresented: $store.showPairing) { PairingSheet() }
        .sheet(item: $store.renaming) { m in RenameSheet(machine: m) }
    }
}

/// Unified bar (Termius / Safari style). AppKit places the traffic lights; the tabs share their centre line,
/// start 18 pt after the green button, are 28 pt tall and evenly spaced by 8 pt, with the + on the same line.
struct ChromeBar: View {
    @EnvironmentObject var store: Store
    @ObservedObject private var chrome = ChromeState.shared
    var body: some View {
        let pill = WindowChrome.pillHeight
        let top = max(0, chrome.lightCenterFromTop - pill / 2)
        HStack(alignment: .center, spacing: 8) {
            ForEach(Array(store.machines.enumerated()), id: \.element.id) { idx, m in
                MachineTab(machine: m, index: idx)
            }
            IconBtn(systemImage: "plus", help: "Add a machine (⌘⇧N)") {
                store.showAddMachine = true
            }
            Spacer(minLength: 0)
        }
        .frame(height: pill)
        .padding(.top, top)
        .padding(.leading, chrome.tabLeading)
        .padding(.trailing, 12)
        .frame(height: chrome.barHeight, alignment: .top)
        .background(WindowChrome())
        .overlay(alignment: .bottom) { Hairline() }
    }
}

/// 1 physical pixel, system separatorColor (follows light/dark). Sits on the bottom edge of the bar.
struct Hairline: View {
    var body: some View {
        Rectangle()
            .fill(Color(nsColor: .separatorColor))
            .frame(height: 1 / (NSScreen.main?.backingScaleFactor ?? NSScreen.screens.first?.backingScaleFactor ?? 2))
            .frame(maxWidth: .infinity)
            .allowsHitTesting(false)
    }
}


struct MachineTab: View {
    @EnvironmentObject var store: Store
    let machine: Machine
    let index: Int
    @State private var hover = false
    var selected: Bool { store.selectedMachineID == machine.id }
    var body: some View {
        HStack(spacing: 6) {
            StatusDot(state: store.presence[machine.id] ?? .unknown)
            Text(machine.name)
                .font(.system(size: 12.5, weight: selected ? .semibold : .regular))
                .lineLimit(1)
            if store.page(for: machine.id)?.isLoading == true {
                ProgressView().controlSize(.mini)
            }
        }
        .padding(.horizontal, 12)
        .frame(height: WindowChrome.pillHeight)
        .background(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .fill(selected ? Color.primary.opacity(0.11) : (hover ? Color.primary.opacity(0.055) : Color.clear))
        )
        .onHover { hover = $0 }
        .contentShape(Rectangle())
        .onTapGesture { store.select(machine: machine) }
        .contextMenu {
            Button("Pair…") {
                store.pairingMachine = machine
                store.showPairing = true
            }
            Button("Reload") { store.page(for: machine.id)?.reload() }
            Button("Rename…") { store.renaming = machine }
            Divider()
            Button("Remove", role: .destructive) { store.remove(machine) }
        }
        .help(index < 9 ? "\(machine.name)  ⌘\(index + 1)" : machine.name)
    }
}

struct IconBtn: View {
    let systemImage: String
    let help: String
    let action: () -> Void
    @State private var hover = false
    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(.primary.opacity(0.7))
                .frame(width: WindowChrome.pillHeight, height: WindowChrome.pillHeight)
                .background(
                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .fill(hover ? Color.primary.opacity(0.08) : .clear)
                )
        }
        .buttonStyle(.plain)
        .help(help)
        .onHover { hover = $0 }
    }
}

struct AddMachineSheet: View {
    @EnvironmentObject var store: Store
    @State private var name = ""
    @State private var url = "https://"
    @State private var error: String?
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Add a T3 machine").font(.system(size: 13, weight: .semibold))
            TextField("Name (e.g. Studio Mac)", text: $name)
            TextField("Tailscale URL (https://…ts.net)", text: $url)
            if let error { Text(error).foregroundStyle(.red).font(.system(size: 11)) }
            HStack {
                Spacer()
                Button("Cancel") { store.showAddMachine = false }.keyboardShortcut(.cancelAction)
                Button("Add") {
                    if let e = store.addMachine(name: name, urlString: url) { error = e } else { store.showAddMachine = false }
                }.keyboardShortcut(.defaultAction)
            }
        }.padding(18).frame(width: 420)
    }
}

struct RenameSheet: View {
    @EnvironmentObject var store: Store
    let machine: Machine
    @State private var name = ""
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Rename machine").font(.system(size: 13, weight: .semibold))
            TextField("Name", text: $name).onAppear { name = machine.name }
            HStack {
                Spacer()
                Button("Cancel") { store.renaming = nil }.keyboardShortcut(.cancelAction)
                Button("OK") { store.rename(machine, to: name); store.renaming = nil }.keyboardShortcut(.defaultAction)
            }
        }.padding(18).frame(width: 360)
    }
}

struct PairingSheet: View {
    @EnvironmentObject var store: Store
    @State private var text = ""
    @State private var error: String?
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Pair a T3 server").font(.system(size: 13, weight: .semibold))
            Text("Paste the pairing link. It opens in the matching machine tab. Sessions stay in T3.")
                .font(.system(size: 11)).foregroundStyle(.secondary)
            TextField("Pairing link", text: $text).onAppear {
                if let s = NSPasteboard.general.string(forType: .string), s.contains("://") {
                    text = s.trimmingCharacters(in: .whitespacesAndNewlines)
                }
            }
            if let error { Text(error).foregroundStyle(.red).font(.system(size: 11)) }
            HStack {
                Spacer()
                Button("Cancel") { store.showPairing = false; store.pairingMachine = nil }.keyboardShortcut(.cancelAction)
                Button("Open") {
                    if let e = store.openPairing(text) { error = e } else { store.showPairing = false; store.pairingMachine = nil }
                }.keyboardShortcut(.defaultAction)
            }
        }.padding(18).frame(width: 480)
    }
}
