import Foundation

let url = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let data = try Data(contentsOf: url.appendingPathComponent("Info.plist"))
let info = try PropertyListSerialization.propertyList(from: data, format: nil) as! [String: Any]
let bundle = Bundle(url: url)!
precondition(bundle.bundleIdentifier == "com.nbhujikm.liquidsnake")
precondition(info["CFBundleVersion"] as? String == CommandLine.arguments[2])
precondition(info["CFBundleDisplayName"] as? String == "Liquid Snake")
precondition(bundle.url(forResource: "Player", withExtension: "html") == nil)
precondition(bundle.url(forResource: "GoogleVideo-LICENSE", withExtension: "txt") != nil)
precondition(FileManager.default.isExecutableFile(atPath: url.appendingPathComponent("LiquidSnake").path))
print("Foundation read-back OK")
