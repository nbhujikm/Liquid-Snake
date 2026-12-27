#if SABR_UI_TEST && targetEnvironment(simulator)
import Foundation
import LiquidSnakeCore

/// Only linked into the isolated UI test target. No network requests or playback.
func simulatorResponse(_ host:AppleHost, ticket:Int32, url:String, body:String?) {
    if url.contains("/v1/search?") {
        host.failed(ticket:ticket,domain:NSURLErrorDomain,code:Int32(NSURLErrorNotConnectedToInternet),cause:nil)
        return
    }
    // Test that the bar can open and fold while waiting for the Shorts page.
    // The real bridge cancels the pending ticket when the application closes.
    if url.contains("/navigation/resolve_url?") { return }
    if ProcessInfo.processInfo.arguments.contains("-home-pages"), url.contains("/v1/browse?") || url.contains("/v1/next?") {
        let more = body?.contains("page21") == true
        let fresh = url.contains("/v1/next?")
        let first = fresh ? 41 : (more ? 21 : 1)
        let rows = (first..<(first+20)).map { n in
            #"{"videoRenderer":{"videoId":"\#(String(format:"clip%07d",n))","title":{"simpleText":"Home card \#(n)"}}}"#
        }.joined(separator:",")
        let text = fresh
            ? #"{"contents":{"twoColumnWatchNextResults":{"secondaryResults":{"secondaryResults":{"results":[\#(rows)]}}}}}"#
            : more
            ? #"{"onResponseReceivedActions":[{"appendContinuationItemsAction":{"continuationItems":[\#(rows)]}}]}"#
            : #"{"contents":{"richGridRenderer":{"contents":[\#(rows),{"continuationItemRenderer":{"continuationEndpoint":{"continuationCommand":{"token":"page21"}}}}]}}}"#
        host.response(ticket:ticket,status:200,text:text,declared:-1,received:Int64(text.utf8.count))
        return
    }
    let text = body == nil
        ? #"{"INNERTUBE_API_KEY":"fixture","INNERTUBE_CLIENT_VERSION":"1"}"#
        : #"{"contents":{"richGridRenderer":{"contents":[]}}}"#
    host.response(ticket:ticket,status:200,text:text,declared:-1,received:Int64(text.utf8.count))
}
#endif
