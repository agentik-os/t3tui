import AppKit
let size = 1024
let img = NSImage(size: NSSize(width: size, height: size))
img.lockFocus()
let r = NSRect(x: 60, y: 60, width: 904, height: 904)
let path = NSBezierPath(roundedRect: r, xRadius: 200, yRadius: 200)
NSGradient(colors: [NSColor(red: 0.10, green: 0.12, blue: 0.22, alpha: 1), NSColor(red: 0.25, green: 0.20, blue: 0.55, alpha: 1)])!.draw(in: path, angle: -60)
let attrs: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 430, weight: .heavy), .foregroundColor: NSColor.white]
let s = NSAttributedString(string: "T3", attributes: attrs)
let sz = s.size()
s.draw(at: NSPoint(x: (CGFloat(size) - sz.width) / 2, y: 330))
// tab bar hint
NSColor.white.withAlphaComponent(0.85).setFill()
for i in 0..<4 { NSBezierPath(roundedRect: NSRect(x: 230 + CGFloat(i) * 150, y: 230, width: 130, height: 36), xRadius: 14, yRadius: 14).fill() }
img.unlockFocus()
let rep = NSBitmapImageRep(data: img.tiffRepresentation!)!
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
