import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

// Build a single opaque 1024 px source for actool to scale for iPhone.
let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let icon = root.appendingPathComponent("AppIcon.appiconset", isDirectory: true)
try FileManager.default.createDirectory(at: icon, withIntermediateDirectories: true)
let info = ["author": "xcode", "version": 1] as [String: Any]
let image = ["filename": "AppIcon.png", "idiom": "universal", "platform": "ios", "size": "1024x1024"]
try JSONSerialization.data(withJSONObject: ["info": info]).write(to: root.appendingPathComponent("Contents.json"))
try JSONSerialization.data(withJSONObject: ["info": info, "images": [image]]).write(to: icon.appendingPathComponent("Contents.json"))

let rgb = CGColorSpace(name: CGColorSpace.sRGB)!
let canvas = CGContext(data: nil, width: 1024, height: 1024, bitsPerComponent: 8, bytesPerRow: 0,
                       space: rgb, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
let background = CGGradient(colorSpace: rgb, colorComponents: [0.06,0.20,0.27,1, 0.025,0.035,0.09,1], locations:nil, count:2)!
canvas.drawLinearGradient(background, start:CGPoint(x:0,y:1024), end:CGPoint(x:1024,y:0), options:[])
canvas.setLineCap(.round)
canvas.setLineWidth(116)
canvas.setStrokeColor(red:0.27,green:0.94,blue:0.79,alpha:1)
canvas.move(to:CGPoint(x:700,y:776))
canvas.addLine(to:CGPoint(x:396,y:776))
canvas.addArc(center:CGPoint(x:396,y:644),radius:132,startAngle:.pi/2,endAngle:3 * .pi/2,clockwise:false)
canvas.addLine(to:CGPoint(x:628,y:512))
canvas.addArc(center:CGPoint(x:628,y:380),radius:132,startAngle:.pi/2,endAngle: -.pi/2,clockwise:true)
canvas.addLine(to:CGPoint(x:300,y:248))
canvas.strokePath()
canvas.setFillColor(red:0.92,green:1,blue:0.99,alpha:1)
canvas.move(to:CGPoint(x:635,y:665))
canvas.addLine(to:CGPoint(x:820,y:776))
canvas.addLine(to:CGPoint(x:635,y:887))
canvas.fillPath()
let dest = CGImageDestinationCreateWithURL(icon.appendingPathComponent("AppIcon.png") as CFURL, UTType.png.identifier as CFString, 1, nil)!
CGImageDestinationAddImage(dest, canvas.makeImage()!, nil)
precondition(CGImageDestinationFinalize(dest))
