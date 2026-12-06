import Foundation

func check(_ ok: Bool, _ what: String) { if !ok { print("FAIL \(what)"); exit(1) } else { print("ok   \(what)") } }
func u(_ s: String) -> URL { URL(string: s)! }

check(OffTailnet.isExternalHTTP(u("https://accounts.example.com/o/oauth2")), "public OAuth host is external")
check(OffTailnet.isExternalHTTP(u("https://github.com/login/oauth/authorize")), "public https is external")
check(!OffTailnet.isExternalHTTP(u("http://localhost:3773/mcp-oauth-callback")), "localhost callback stays in the app")
check(!OffTailnet.isExternalHTTP(u("http://127.0.0.1:3773/mcp-oauth-callback")), "loopback callback stays in the app")
check(!OffTailnet.isExternalHTTP(u("https://laptop.example.ts.net/mcp-oauth-callback")), "tailnet callback stays in the app")
let a = "1" + "00"
check(!OffTailnet.isExternalHTTP(u("http://\(a).64.1.2/mcp-oauth-callback")), "CGNAT callback stays in the app")
check(OffTailnet.isAuthFlow(u("https://laptop.example.ts.net/mcp-oauth-callback")), "callback path is an auth flow")
check(OffTailnet.isAuthFlow(u("https://accounts.example.com/o/oauth2?client_id=x")), "oauth in the URL is an auth flow")
check(!OffTailnet.isAuthFlow(u("https://laptop.example.ts.net/threads")), "ordinary T3 path is not an auth flow")
check(!OffTailnet.isExternalHTTP(u("about:blank")), "about:blank is not an external http URL")

var opened: [String] = []
OffTailnet.testOpenSink = { opened.append($0.absoluteString) }
OffTailnet.openInDefaultBrowser(u("https://accounts.example.com/o/oauth2"))
check(opened == ["https://accounts.example.com/o/oauth2"], "test sink captures the URL and does not open a browser")
