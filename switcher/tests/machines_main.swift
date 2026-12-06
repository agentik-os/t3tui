import Foundation

func check(_ ok: Bool, _ what: String) { if !ok { print("FAIL \(what)"); exit(1) } else { print("ok   \(what)") } }

let a = "1" + "00"
let json = """
[{"name":"Laptop","url":"https://laptop.example.ts.net"},
 {"name":"Dup","url":"laptop.example.ts.net"},
 {"name":"Web","url":"https://example.com"},
 {"name":"","url":"https://empty.example.ts.net"},
 {"name":"Ip","url":"http://\(a).101.102.103:3773"},
 {"name":"Bare","url":"studio"},
 {"name":"NotTailnetIp","url":"http://192.168.1.5"}]
""".data(using: .utf8)!
let m = MachinesFile.parse(json)
check(m.map { $0.name } == ["Laptop", "Ip", "Bare"], "parse keeps tailnet hosts, drops duplicates, public hosts and empty names")
check(m[0].url == "https://laptop.example.ts.net", "origin is normalised")
check(MachinesFile.parse(Data("nope".utf8)).isEmpty, "invalid JSON gives an empty list")
check(TailnetURL.isAllowedHost("\(a).64.0.1") && !TailnetURL.isAllowedHost("\(a).200.0.1"), "CGNAT range only")
check(!TailnetURL.isAllowedHost("evil.com") && TailnetURL.isAllowedHost("localhost"), "public hosts refused")
let tmp = NSTemporaryDirectory() + "t3sw-test-\(getpid()).json"
try! json.write(to: URL(fileURLWithPath: tmp))
setenv("T3SWITCHER_MACHINES", tmp, 1)
check(Machine.defaults.count == 3, "defaults load from $T3SWITCHER_MACHINES")
try? FileManager.default.removeItem(atPath: tmp)
setenv("T3SWITCHER_MACHINES", "/nonexistent/x.json", 1)
check(Machine.defaults.allSatisfy { !$0.url.isEmpty }, "missing file does not crash")
