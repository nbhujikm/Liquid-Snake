import Foundation

@main
struct GuestChecks {
    static func main() throws {
        let data = try Data(contentsOf:URL(fileURLWithPath:"ios/app/Playback.plist"))
        var info = try PropertyListSerialization.propertyList(from:data,format:nil) as! [String:Any]
        let base = info["OAuthBundleID"] as! String
        let additional = info["OAuthAdditionalClients"] as! [String:String]
        precondition(OAuthRegistration.client(base,info:info) == info["GIDClientID"] as? String)
        precondition(OAuthRegistration.client(base + ".other",info:info) == nil)
        for (id, client) in additional { precondition(OAuthRegistration.client(id,info:info) == client) }
        info["CFBundleURLTypes"] = []
        precondition(OAuthRegistration.client(base,info:info) == nil)
        for target in ["https://www.youtube.com/youtubei/v1/visitor_id?prettyPrint=false",
                       "https://youtubei.googleapis.com/youtubei/v1/player?id=test"] {
            let endpoint = URL(string:target)!
            precondition(GuestPolicy.publicMediaRequest(endpoint))
            let guest = GuestPolicy.mediaPost(endpoint,headers:["aUtHoRiZaTiOn":"stale","Cookie":"SID=fixture",
                "Content-Type":"application/json"],body:"{}")
            precondition(guest.value(forHTTPHeaderField:"Authorization") == nil)
            precondition(!guest.httpShouldHandleCookies && guest.value(forHTTPHeaderField:"Cookie") == nil)
            if endpoint.path.hasSuffix("/player") {
                let signed = try AccountRequests.player(guest,bearer:"fixture")
                precondition(signed.value(forHTTPHeaderField:"Authorization") == "Bearer fixture")
                precondition(signed.httpBody == guest.httpBody && signed.url == guest.url)
                precondition(guest.value(forHTTPHeaderField:"Authorization") == nil)
            } else {
                precondition((try? AccountRequests.player(guest,bearer:"fixture")) == nil)
            }
        }
        for (operation,value,path) in [("NET.RATE_VIDEO","like","videos/rate"),
                                       ("NET.RATE_VIDEO","dislike","videos/rate"),
                                       ("NET.COMMENT","test","commentThreads"),
                                       ("NET.SUBSCRIBE","","subscriptions"),
                                       ("NET.SAVE_VIDEO","PLtest","playlistItems")] {
            let action = AccountRequests.Write(operation:operation,video:"test",channel:"channel",value:value) { true }
            let signed = try AccountRequests.write(action,before:nil,bearer:"fixture")!
            precondition(signed.value(forHTTPHeaderField:"Authorization") == "Bearer fixture")
            precondition(signed.httpMethod == "POST" && signed.url!.path.hasSuffix("/" + path))
            if operation == "NET.COMMENT" { precondition(signed.httpBody != nil) }
        }
        for target in ["https://youtubei.googleapis.com/youtubei/v1/browse",
                       "https://youtubei.googleapis.com.invalid/youtubei/v1/player",
                       "https://user@youtubei.googleapis.com/youtubei/v1/player",
                       "http://youtubei.googleapis.com/youtubei/v1/player"] {
            precondition(!GuestPolicy.publicMediaRequest(URL(string:target)!))
        }
        let home = URL(string:"https://www.youtube.com/")!
        let browse = URL(string:"https://www.youtube.com/youtubei/v1/browse")!
        let next = browse.deletingLastPathComponent().appendingPathComponent("next")
        for body in [#"{"playlistId":"WL","index":1,"videoId":"AAAAAAAAAAA"}"#,
                     #"{"videoId":"AAAAAAAAAAA"}"#, #"{"playlistId":"WL","continuation":"abc"}"#] {
            let request = GuestPolicy.mediaPost(next,headers:[:],body:body)
            let allowed = body.contains("index")
            precondition(GuestPolicy.playlistRequest(request) == allowed)
            let signed = try? AccountRequests.player(request,bearer:"fixture")
            precondition((signed?.value(forHTTPHeaderField:"Authorization") == "Bearer fixture") == allowed)
            precondition(request.value(forHTTPHeaderField:"Authorization") == nil)
        }
        precondition(WebFeedPolicy.allows(next,method:"POST") && !WebFeedPolicy.allows(next,method:"GET"))
        precondition(WebFeedPolicy.allows(home,method:"GET"))
        precondition(WebFeedPolicy.allows(browse,method:"POST"))
        precondition(!WebFeedPolicy.allows(browse,method:"GET"))
        for path in ["navigation/resolve_url","reel/reel_item_watch","reel/reel_watch_sequence",
                     "notification/get_notification_menu"] {
            precondition(WebFeedPolicy.allows(URL(string:"https://www.youtube.com/youtubei/v1/"+path)!,method:"POST"))
        }
        for target in ["https://www.youtube.com/youtubei/v1/player","https://www.youtube.com/youtubei/v1/search",
                       "https://www.youtube.com/youtubei/v1/notification/record_interactions",
                       "https://www.youtube.com.invalid/youtubei/v1/browse","http://www.youtube.com/youtubei/v1/browse"] {
            precondition(!WebFeedPolicy.allows(URL(string:target)!,method:"POST"))
        }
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
        precondition(GuestPolicy.responseCookies(response(home,200)).map(\.name) == ["YSC"])
        precondition(GuestPolicy.responseCookies(response(home,403)).isEmpty)
        precondition(GuestPolicy.responseCookies(response(browse,200)).map(\.name) == ["YSC"])
        precondition(GuestPolicy.responseCookies(response(URL(string:"https://example.org/")!,200)).isEmpty)
        let combined = HTTPURLResponse(url:home,statusCode:200,httpVersion:nil,headerFields:[
            "Set-Cookie":"YSC=fixture; Path=/; Secure, VISITOR_INFO1_LIVE=visitor; Domain=.youtube.com; Path=/; Expires=Wed, 09 Jun 2038 10:18:14 GMT; Secure; HttpOnly, SID=ignored; Path=/; Secure"
        ])!
        let cookies = GuestPolicy.responseCookies(combined)
        precondition(cookies.map(\.name) == ["YSC","VISITOR_INFO1_LIVE"])
        let roundTrip = GuestPolicy.restore(try! GuestPolicy.archive(cookies))
        precondition(roundTrip.map(\.name) == ["VISITOR_INFO1_LIVE"])
        let headers = HTTPCookie.requestHeaderFields(with:GuestPolicy.select(roundTrip,for:browse))
        precondition(headers["Cookie"] == "VISITOR_INFO1_LIVE=visitor")
        func lasting(_ name:String, _ ttl:Double) -> HTTPCookie {
            HTTPCookie(properties:[.name:name,.domain:".youtube.com",.path:"/",.value:"fixture",
                                   .expires:Date().addingTimeInterval(ttl),.secure:"TRUE"])!
        }
        let saved = try! GuestPolicy.archive(mixed + [lasting("VISITOR_INFO1_LIVE",3600),
            lasting("SID",3600),lasting("__Secure-YNID",-60)])
        let restored = GuestPolicy.restore(saved)
        precondition(restored.map(\.name) == ["VISITOR_INFO1_LIVE"])
        precondition(restored.first?.isSecure == true && restored.first?.expiresDate != nil)
        precondition(GuestPolicy.restore(Data([1,2,3])).isEmpty)
        print("Guest cookie checks passed")
    }
}
