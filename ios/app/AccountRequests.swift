import Foundation

// Request construction belongs to the OAuth adapter. A signed player request is
// never fed back into the visitor session or used for CDN delivery.
enum AccountRequests {
    static var service: URLComponents { URLComponents(string:"https://youtube.googleapis.com/youtube/v3/")! }

    static func player(_ original:URLRequest, bearer:String) throws -> URLRequest {
        guard let url = original.url, GuestPolicy.playerRequest(url) || GuestPolicy.playlistRequest(original),
              original.httpMethod == "POST", original.httpBody != nil, !bearer.isEmpty else {
            throw URLError(.badURL)
        }
        var request = original
        request.httpShouldHandleCookies = false
        request.setValue(nil,forHTTPHeaderField:"Cookie")
        request.setValue("Bearer "+bearer,forHTTPHeaderField:"Authorization")
        return request
    }

    struct Write {
        let operation: String
        let video: String
        let channel: String
        let value: String
        let valid: () -> Bool
    }
    struct Failure: Error {
        let outcome: String
        var status = 0
        var tokenEndpoint = false
    }

    static func write(_ action:Write, before:String?, bearer:String) throws -> URLRequest? {
        var endpoint = service
        var snippet: [String:Any]?
        var method = "POST"
        switch action.operation {
        case "NET.RATE_VIDEO":
            if before == action.value { return nil }
            endpoint.path += "videos/rate"
            endpoint.queryItems = [URLQueryItem(name:"id",value:action.video),URLQueryItem(name:"rating",value:action.value)]
        case "NET.SUBSCRIBE":
            if before != nil { return nil }
            endpoint.path += "subscriptions"
            snippet = ["resourceId":["kind":"youtube#channel","channelId":action.channel]]
        case "NET.UNSUBSCRIBE":
            guard let id = before else { return nil }
            endpoint.path += "subscriptions"
            endpoint.queryItems = [URLQueryItem(name:"id",value:id)]
            method = "DELETE"
        case "NET.SAVE_VIDEO":
            if before != nil { return nil }
            endpoint.path += "playlistItems"
            snippet = ["playlistId":action.value,"resourceId":["kind":"youtube#video","videoId":action.video]]
        case "NET.CHAT_MESSAGE":
            endpoint.path += "liveChat/messages"
            snippet = ["liveChatId":action.channel,"type":"textMessageEvent",
                       "textMessageDetails":["messageText":action.value]]
        case "NET.COMMENT":
            endpoint.path += "commentThreads"
            snippet = ["videoId":action.video,"topLevelComment":["snippet":["textOriginal":action.value]]]
        default: throw Failure(outcome:"DENIED")
        }
        if snippet != nil { endpoint.queryItems = [URLQueryItem(name:"part",value:"snippet")] }
        guard let url = endpoint.url else { throw Failure(outcome:"FAILED") }
        var request = URLRequest(url:url)
        request.httpMethod = method
        request.setValue("Bearer "+bearer,forHTTPHeaderField:"Authorization")
        if let snippet {
            request.setValue("application/json",forHTTPHeaderField:"Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject:["snippet":snippet])
        }
        return request
    }
}
