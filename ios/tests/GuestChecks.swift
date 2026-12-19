import Foundation

@main
struct GuestChecks {
    static func main() {
        let home = URL(string:"https://www.youtube.com/")!
        let browse = URL(string:"https://www.youtube.com/youtubei/v1/browse")!
        func cookie(_ name:String, _ domain:String = ".youtube.com", _ path:String = "/") -> HTTPCookie {
            HTTPCookie(properties:[.name:name,.domain:domain,.path:path,.value:"fixture",.secure:"TRUE"])!
        }
        let mixed = [cookie("YSC"),cookie("SID"),cookie("SAPISID"),cookie("__Secure-3PSID"),
                     cookie("VISITOR_INFO1_LIVE","other.youtube.com"),cookie("GPS",".youtube.com","/watch"),
                     cookie("VISITOR_PRIVACY_METADATA","www.youtube.com")]
        precondition(GuestPolicy.select(mixed,for:browse).map(\.name) == ["YSC","VISITOR_PRIVACY_METADATA"])
        for target in ["http://www.youtube.com","https://www.youtube.com.invalid","https://www.youtube.com:8443","https://other.youtube.com"] {
            precondition(GuestPolicy.select(mixed,for:URL(string:target)!).isEmpty)
        }
        func response(_ url:URL, _ code:Int) -> HTTPURLResponse {
            HTTPURLResponse(url:url,statusCode:code,httpVersion:nil,
                headerFields:["Set-Cookie":"YSC=fixture; Domain=.youtube.com; Path=/; Secure"])!
        }
        precondition(GuestPolicy.initialCookies(response(home,200)).map(\.name) == ["YSC"])
        precondition(GuestPolicy.initialCookies(response(home,403)).isEmpty)
        precondition(GuestPolicy.initialCookies(response(browse,200)).isEmpty)
        print("Guest cookie checks passed")
    }
}
