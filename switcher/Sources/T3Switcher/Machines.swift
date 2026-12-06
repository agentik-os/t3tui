import Foundation

// Foundation only, so scripts/test-machines.sh can compile and test it without AppKit.

struct Machine: Identifiable, Codable, Equatable {
    var id: UUID = UUID()
    var name: String
    var url: String

    /// Seed list for a first launch. Never compiled in: it comes from a machines file (see `MachinesFile`).
    static var defaults: [Machine] { MachinesFile.load() }
}

/// Optional seed list: a JSON array of {"name": "...", "url": "https://host.tailnet.ts.net"}.
/// Looked up in $T3SWITCHER_MACHINES, then ~/Library/Application Support/T3 Switcher/machines.json,
/// then ~/.config/t3switcher/machines.json. Only used while the app has no saved machines.
enum MachinesFile {
    struct Entry: Codable { var name: String; var url: String }

    static var candidates: [String] {
        var out: [String] = []
        if let p = ProcessInfo.processInfo.environment["T3SWITCHER_MACHINES"], !p.isEmpty { out.append(p) }
        let home = NSHomeDirectory()
        out.append(home + "/Library/Application Support/T3 Switcher/machines.json")
        out.append(home + "/.config/t3switcher/machines.json")
        return out
    }

    static func parse(_ data: Data) -> [Machine] {
        guard let entries = try? JSONDecoder().decode([Entry].self, from: data) else { return [] }
        var seen = Set<String>()
        var out: [Machine] = []
        for e in entries {
            let name = e.name.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !name.isEmpty, let u = TailnetURL.normalize(e.url) else { continue }
            let origin = TailnetURL.origin(of: u)
            guard seen.insert(origin).inserted else { continue }
            out.append(Machine(name: name, url: origin))
        }
        return out
    }

    static func load() -> [Machine] {
        for path in candidates {
            if let d = FileManager.default.contents(atPath: path) {
                let m = parse(d)
                if !m.isEmpty { return m }
            }
        }
        return []
    }
}

enum TailnetURL {
    /// Tailnet-only guard: *.ts.net, Tailscale CGNAT IPs (100.64/10), localhost, or bare MagicDNS names.
    static func isAllowedHost(_ host: String) -> Bool {
        let h = host.lowercased()
        if h.hasSuffix(".ts.net") || h == "localhost" || h == "127.0.0.1" { return true }
        let parts = h.split(separator: ".").compactMap { Int($0) }
        if parts.count == 4, h.split(separator: ".").count == 4 {
            return parts[0] == 100 && (64...127).contains(parts[1])
        }
        return !h.contains(".") && !h.isEmpty
    }

    static func normalize(_ raw: String) -> URL? {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return nil }
        if !s.contains("://") { s = "https://" + s }
        guard let u = URL(string: s), let host = u.host, isAllowedHost(host) else { return nil }
        return u
    }

    static func origin(of u: URL) -> String {
        var c = URLComponents()
        c.scheme = u.scheme; c.host = u.host; c.port = u.port
        return c.string ?? u.absoluteString
    }
}
