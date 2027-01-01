package liquidsnake.ios

import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.*
import kotlin.test.*
import liquidsnake.*

@OptIn(ExperimentalCoroutinesApi::class)
class AppleBrowseTest {
    private open class Device(val anonymous: Boolean = false) : AppleServices, AppleDisplay, NativeSurface, Mount, AppleLogServices, AppleLogDisplay, AppleAccountServices, AppleWriteServices, AppleLibraryServices, AppleVideoIdProvider, AppleSourceSettings {
        var firstPage = "1"
        var channels = 0
        var inactive = 0
        var discover = false
        var noSubscriptions = false
        var disk = mutableMapOf<String,String>()
        var failMore = false
        var connected = false
        var holdBrowse = false
        var browseMore = 0
        val browseHolds = Channel<Int>(Channel.UNLIMITED)
        var expired = false
        var logins = 0
        var idList:List<String>? = null
        var shortList = listOf("SSSSSSSSSSS")
        val idCalls = mutableListOf<Pair<Boolean,String>>()
        val batches = mutableListOf<List<String>>()
        var config = ""
        override var sharedWebSession = false
        var noGuestCookies = false
        override fun sourceConfiguration(shorts:Boolean) = config
        override fun editSource(ticket:Int,shorts:Boolean,operation:String,draft:String) {
            if (operation == "login") {
                if (sharedWebSession) check(draft == "https://youtube.com")
                logins++; expired = false
            }
            if (operation == "clear") config += "-session-cleared" else config = draft
            if (operation == "clear" && sharedWebSession) {
                host.sourceLoggedOut(ticket,noGuestCookies)
                return
            }
            host.videoIdsReply(ticket,emptyList(),"","")
        }
        override fun requestVideoIds(ticket:Int,shorts:Boolean,pageToken:String) {
            check(connected || sharedWebSession)
            idCalls.add(shorts to pageToken)
            if (expired) {
                // The public Shorts resolver can start with an empty guest jar.
                host.sourceLoggedOut(ticket, !shorts && noGuestCookies)
                return
            }
            when {
                shorts -> {
                    reelSeeds++
                    host.videoIdsReply(ticket,shortList,"","")
                }
                pageToken.isNotEmpty() -> {
                    assertEquals("homePage2",pageToken)
                    browseMore++
                    host.videoIdsReply(ticket,listOf("${profile}2000000002","${profile}2000000001"),"",
                        if (failMore) "Page unavailable" else "")
                }
                holdBrowse -> browseHolds.trySend(ticket)
                else -> firstBrowse(ticket)
            }
        }
        override fun cancelVideoIds(ticket:Int) { cancelled.add(ticket) }
        fun firstBrowse(ticket:Int) {
            val ids = idList ?: if (discover) listOf("PPPPPPPPPPP","RRRRRRRRRRR")
                else listOf("${profile}1000000002","${profile}1000000001")
            host.videoIdsReply(ticket,ids,if (discover || idList != null) "" else "homePage2","")
        }
        var reelSeeds = 0
        var clipPages = 0
        var profile = "A"
        var pausedReads = false
        var restored = false
        val holds = Channel<Int>(Channel.UNLIMITED)
        val reads = mutableListOf<String>()
        val cancelled = mutableSetOf<Int>()
        override fun cancelLibrary(ticket: Int) { cancelled += ticket }
        override fun libraryRequest(ticket: Int, operation: String, ids: String, token: String) {
            reads += "$profile/$operation/$token"
            if (operation == "videos") batches.add(ids.split(","))
            if (pausedReads && operation == "subscriptions") { holds.trySend(ticket); return }
            val creator = "UC" + profile.repeat(22)
            if (channels > 0 && operation in setOf("subscriptions","channels","uploads","videos")) {
                val entries = when (operation) {
                    "subscriptions" -> ((if (token.isEmpty()) 1 else 51)..(if (token.isEmpty()) minOf(50,channels) else channels)).map { n ->
                        """{"snippet":{"resourceId":{"channelId":"UC${n.toString().padStart(22,'0')}"}}}"""
                    }
                    "channels" -> ids.split(",").map { id ->
                        """{"id":"$id","contentDetails":{"relatedPlaylists":{"uploads":"UU${id.drop(2)}"}}}"""
                    }
                    "uploads" -> if (ids.drop(2).toInt() <= inactive) emptyList()
                        else listOf("""{"contentDetails":{"videoId":"V${ids.takeLast(10)}"}}""")
                    else -> ids.split(",").map { id ->
                        val day = (id.drop(1).toIntOrNull() ?: 1).coerceAtMost(28).toString().padStart(2,'0')
                        """{"id":"$id","snippet":{"title":"$id","channelId":"UC${id.drop(1).padStart(22,'0')}","publishedAt":"2026-12-${day}T12:00:00Z"}}"""
                    }
                }
                val next = if (operation == "subscriptions" && channels > 50 && token.isEmpty())
                    """"nextPageToken":"page-two",""" else ""
                host.libraryReply(ticket,200,"""{$next"items":[${entries.joinToString()}]}""")
                return
            }
            val reply = when (operation) {
                "live" -> """{"items":[{"id":"$ids","liveStreamingDetails":{"activeLiveChatId":"room"}}]}"""
                "chat" -> """{"nextPageToken":"page2","pollingIntervalMillis":9000,"items":[
                    {"id":"m","authorDetails":{"displayName":"User"},"snippet":{"displayMessage":"Hello"}},
                    {"id":"m","snippet":{"displayMessage":"Duplicate"}}]}"""
                "subscriptions" -> if (noSubscriptions) """{"items":[]}""" else """{"items":[{"snippet":{"resourceId":{"channelId":"$creator"}}}]}"""
                "channels" -> {
                    assertEquals(creator,ids)
                    """{"items":[{"contentDetails":{"relatedPlaylists":{"uploads":"UU$profile"}}}]}"""
                }
                "uploads" -> {
                    assertEquals("UU$profile",ids)
                    if (failMore && token.isNotEmpty()) { host.libraryReply(ticket,503,""); return }
                    val page = if (token.isEmpty()) firstPage else "2"
                    val next = if (token.isEmpty()) ""","nextPageToken":"more$profile" """ else ""
                    """{"items":[{"contentDetails":{"videoId":"$profile${page}000000001"}},
                        {"contentDetails":{"videoId":"$profile${page}000000002"}}]$next}"""
                }
                "videos" -> """{"items":[""" + ids.split(",").mapIndexed { index,id ->
                    """{"id":"$id","contentDetails":{"duration":"${when(id) { "SSSSSSSSSSS", "PPPPPPPPPPP" -> "PT22S"; "TTTTTTTTTTT" -> "PT3M"; else -> "PT1H8M3S" }}"},"snippet":{"channelId":"$creator","title":"$id","categoryId":"$index","liveBroadcastContent":"${if (id=="PPPPPPPPPPP") "live" else "none"}",
                         "publishedAt":"2026-12-0${5-index}T12:00:00Z"}}"""
                }.joinToString() + "]}"
                "ratings" -> """{"items":[]}"""
                "likes" -> """{"items":[{"id":"LLLLLLLLLLL","snippet":{"channelId":"$creator","title":"Like","categoryId":"1"}}]}"""
                else -> error(operation)
            }
            host.libraryReply(ticket,200,reply)
        }
        val writes = mutableListOf<String>()
        override fun accountWrite(ticket: Int, operation: String, video: String, channel: String, value: String) {
            check(host.currentWrite(ticket))
            writes += operation
            host.accountReply(ticket,"CHANNEL",200,false)
        }
        override var configured = false
        var signInResult = AccountResult.CHANNEL
        override fun accountRequest(ticket: Int, operation: String) {
            val result = if (operation == "SIGN_IN" || operation == "RESTORE" && restored) signInResult else AccountResult.GUEST
            if (result != AccountResult.CANCELLED) connected = result == AccountResult.CHANNEL
            host.accountReply(ticket,result.name,if (result == AccountResult.CHANNEL) 200 else 0,false)
        }
        override fun cancelAccount(ticket: Int) {}
        override val diagnosticDisk = MemoryDisk()
        override val traceEnvironment = TraceEnvironment("","1","Windows","Local")
        val logs = Channel<TraceState>(Channel.UNLIMITED)
        override fun diagnostics(state: TraceState) { logs.trySend(state) }
        suspend fun traceUntil(predicate: (TraceState) -> Boolean): TraceState {
            for (state in logs) if (predicate(state)) return state
            error("No diagnostic state")
        }
        val updates = Channel<ApplePage>(Channel.UNLIMITED)
        val presented = Channel<Pair<Int,String>>(Channel.UNLIMITED)
        val positions = Channel<Double>(Channel.UNLIMITED)
        override fun sessionReady(token:Int,generation:Long,shortClip:Boolean,streams:AppleStreams) {}
        var subscriptions: Int? = null
        var pendingHome: Int? = null
        var loads = 0
        var homes = 0
        var homeNudge = false
        val host = AppleHost(this, this, this, this)
        override fun display(page: ApplePage) { updates.trySend(page) }
        override fun progress(seconds: Double) { positions.trySend(seconds) }
        val reports = mutableListOf<String>()
        var failSearch: Stage? = null
        override fun report(message: String) { reports.add(message) }
        override fun attach(container: Any) {}
        override fun detach(container: Any) {}
        override fun present(token: Int, video: String, listId: String, index: Int, seconds: Double, paused: Boolean) {
            loads++
            presented.trySend(token to video)
        }
        override fun read(key: String): String? = disk["$profile/$key"]
        override fun save(key: String, value: String) { disk["$profile/$key"] = value }
        override fun clear() {}
        override fun cancel(ticket: Int) {}
        override fun send(operation: String, seconds: Double) {}
        override fun fetch(ticket: Int, url: String, headers: Map<String, String>, body: String?) {
            if ("/v1/search?" in url) when (failSearch) {
                Stage.POLICY -> return host.blocked(ticket)
                Stage.UTF8 -> return host.response(ticket,200,null,3,3)
                Stage.TRANSPORT -> return host.failed(ticket,"NSURLErrorDomain",-1009,-1)
                Stage.POST -> return host.response(ticket,503,"",0,0)
                else -> Unit
            }
            val creator = "UC1234567890123456789012"
            if ("/reel/reel_item_watch?" in url) reelSeeds++
            if (body != null && "/v1/browse?" in url && creator in body && "clips" in body) clipPages++
            val reply = when {
                "/oembed?" in url -> {
                    check(sharedWebSession && !connected && body == null)
                    val id = url.substringAfter("%3D").substringBefore("&")
                    """{"type":"video","title":"Public $id","author_name":"Channel",
                       "thumbnail_url":"https://i.ytimg.com/vi/$id/hqdefault.jpg"}"""
                }
                body == null -> """{"INNERTUBE_API_KEY":"fixture","INNERTUBE_CLIENT_VERSION":"1"}"""
                "/navigation/resolve_url?" in url -> """{"endpoint":{"reelWatchEndpoint":{"params":"seed"}}}"""
                "/reel/reel_item_watch?" in url -> """{"replacementEndpoint":{"reelWatchEndpoint":{"videoId":"SSSSSSSSSSS"}},
                    "sequenceContinuation":"nextReel","playerResponse":{"videoDetails":{"videoId":"SSSSSSSSSSS"}}}"""
                "/reel/reel_watch_sequence?" in url -> """{"entries":[{"command":{"reelWatchEndpoint":{"videoId":"TTTTTTTTTTT"}}}]}"""
                "/v1/browse?" in url && creator in body && "clips" in body ->
                    """{"contents":{"richGridRenderer":{"contents":[{"reelItemRenderer":{"videoId":"VVVVVVVVVVV"}}]}}}"""
                "/v1/browse?" in url && creator in body -> """{"metadata":{"channelMetadataRenderer":{
                    "externalId":"$creator","title":"Author"}},"contents":{"twoColumnBrowseResultsRenderer":{"tabs":[
                    {"tabRenderer":{"title":"Home","selected":true,"endpoint":{"browseEndpoint":{"browseId":"$creator"}},
                        "content":{"richGridRenderer":{"contents":[]}}}},
                    {"tabRenderer":{"title":"Shorts","endpoint":{"browseEndpoint":{"browseId":"$creator","params":"clips"},
                        "commandMetadata":{"webCommandMetadata":{"url":"/@author/shorts"}}}}}
                ]}}}"""
                "/v1/next?" in url && "SSSSSSSSSSS" in body -> """{"currentVideoEndpoint":{"watchEndpoint":{"videoId":"SSSSSSSSSSS"}},
                    "contents":{"twoColumnWatchNextResults":{"results":{"results":{"contents":[
                        {"videoSecondaryInfoRenderer":{"owner":{"videoOwnerRenderer":{"navigationEndpoint":{
                            "browseEndpoint":{"browseId":"$creator"}},"title":{"simpleText":"Author"}}}}}
                    ]}},"secondaryResults":{"secondaryResults":{"results":[]}}}}}"""
                restored && "/v1/next?" in url && ("A100000000" in body || "B100000000" in body ||
                    "A200000000" in body || "B200000000" in body || "V00000" in body) ->
                    """{"contents":{"twoColumnWatchNextResults":{"secondaryResults":{"secondaryResults":{"results":[]}}}}}"""
                "/v1/next?" in url && ("VVVVVVVVVVV" in body || "LLLLLLLLLLL" in body) ->
                    """{"contents":{"twoColumnWatchNextResults":{"secondaryResults":{"secondaryResults":{"results":[]}}}}}"""
                "FEsubscriptions" in body -> { subscriptions = ticket; return }
                "/v1/search?" in url -> """{"contents":{"twoColumnSearchResultsRenderer":{"primaryContents":{"sectionListRenderer":{"contents":[
                    {"videoRenderer":{"videoId":"AAAAAAAAAAA","title":{"simpleText":"First"}}},
                    {"videoRenderer":{"videoId":"BBBBBBBBBBB","title":{"simpleText":"Second"}}}
                ]}}}}}"""
                "/v1/next?" in url && "commentPage" in body -> """{"continuationContents":{"itemSectionContinuation":{
                    "contents":[{"commentRenderer":{"commentId":"first","authorText":{"simpleText":"Reader"},
                    "contentText":{"simpleText":"A real comment"}}}]}}}"""
                "/v1/next?" in url -> {
                    check("AAAAAAAAAAA" in body)
                    """{"contents":{"twoColumnWatchNextResults":{
                        "results":{"results":{"contents":[
                          {"itemSectionRenderer":{"sectionIdentifier":"comment-item-section","contents":[
                            {"continuationItemRenderer":{"continuationEndpoint":{"continuationCommand":{"token":"commentPage"}}}}]}},
                          {"videoSecondaryInfoRenderer":{"attributedDescription":{"content":"Description only"},
                            "owner":{"videoOwnerRenderer":{"title":{"simpleText":"Creator"}}}}}
                        ]}},
                        "secondaryResults":{"secondaryResults":{"results":[
                        {"compactVideoRenderer":{"videoId":"CCCCCCCCCCC","title":{"simpleText":"Watch only"}}},
                        {"compactVideoRenderer":{"videoId":"EEEEEEEEEEE","title":{"simpleText":"More"}}}
                    ]}}}}}"""
                }
                connected && "FEwhat_to_watch" in body -> error("Unexpected guest fallback")
                "FEwhat_to_watch" in body && ++homes > 1 && anonymous -> { pendingHome = ticket; return }
                "FEwhat_to_watch" in body && homeNudge -> """{"contents":{"feedNudgeRenderer":{}}}"""
                "FEwhat_to_watch" in body && (homes > 1 || restored) -> """{"contents":{"richGridRenderer":{"contents":[
                    {"videoRenderer":{"videoId":"DDDDDDDDDDD","title":{"simpleText":"Home only"}}}
                ]}}}"""
                else -> """{"contents":{"richGridRenderer":{"contents":[]}}}"""
            }
            host.reply(ticket, 200, reply)
        }
        suspend fun shutdown() {
            // Closing the bridge also cancels requests and state collectors on Main.
            // A single yield may leave their callbacks targeting the next test.
            try {
                host.close()
                withTimeout(10000) { host.awaitClosed() }
                assertTrue(reports.isEmpty(), "Unexpected UI failures in this scenario: $reports")
            } finally {
                Dispatchers.resetMain()
            }
        }
        suspend fun until(check: (ApplePage) -> Boolean): ApplePage {
            for (page in updates) if (check(page)) return page
            error("No screen")
        }
        fun click(page: ApplePage, action: String, target: String = "", text: String = "") {
            val item = page.items.single { it.action == action && it.target == target }
            host.screen.activate(item, text, 0.0)
        }
    }

    private class HistoryDevice:Device(),AppleHistoryServices {
        val deletes = mutableListOf<String?>()
        var requests = 0
        override fun fetch(ticket:Int,url:String,headers:Map<String,String>,body:String?) {
            requests++
            super.fetch(ticket,url,headers,body)
        }
        override fun eraseHistory(ticket:Int,videoId:String?) {
            deletes += videoId
            host.erasedHistory(ticket,true)
        }
    }

    @Test fun libraryUsesLocalRowsAndRealCommands() = runBlocking<Unit> {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = HistoryDevice()
        val video = "AAAAAAAAAAA"
        val clip = "SSSSSSSSSSS"
        try {
            withTimeout(10000) {
                d.host.loadHistory(listOf(HistoryRow(clip,"Short","Creator",null,true,1.0),
                    HistoryRow(video,"Film","Author",null,false,0.4)))
                d.host.start()
                val home = d.until { it.lookup("SELECT_ROOT","LIBRARY") != null && !it.loading }
                d.click(home,"SELECT_ROOT","SEARCH")
                d.click(d.until { it.context == "SEARCH" && it.lookup("QUERY",null) != null },"QUERY",text="test")
                val results = d.until { it.context == "SEARCH" && it.rows.any { row -> row.key == video } }
                assertEquals(0.4,results.rows.single { it.key == video }.progress)
                val reads = d.reads.toList()
                val requests = d.requests
                d.click(results,"SELECT_ROOT","LIBRARY")
                val list = d.until { it.context == "LIBRARY" && it.lookup("PLAY",video) != null }
                assertEquals(listOf(clip,video),list.rows.map { it.key })
                assertEquals(0.4,list.rows.last().progress)
                assertEquals("SHORT",list.rows.first().kind)
                assertNull(list.lookup("REFRESH",null))
                assertNull(list.lookup("LOAD_MORE",null))
                assertEquals(reads,d.reads)
                d.click(list,"FEED.REMOVE_HISTORY",clip)
                val remaining = d.until { it.context == "LIBRARY" && it.rows.size == 1 && it.lookup("PLAY",clip) == null }
                assertEquals(video,remaining.rows.single().key)
                d.click(remaining,"FEED.CLEAR_HISTORY")
                d.until { it.context == "LIBRARY" && it.rows.isEmpty() && it.lookup("FEED.CLEAR_HISTORY",null) == null }
                assertEquals(listOf(clip,null),d.deletes)
                d.host.recordedHistory(HistoryRow(video,"Film","Author",null,false,0.7))
                val updated = d.until { it.rows.singleOrNull()?.progress == 0.7 && it.lookup("PLAY",video) != null }
                assertEquals(requests,d.requests)
                assertEquals(reads,d.reads)
                assertTrue(d.writes.isEmpty())
                d.click(updated,"PLAY",video)
                val (ticket,id) = d.presented.receive()
                assertEquals(video,id)
                assertFalse(d.host.historyStarted(ticket,id))
                d.host.receive(ticket,id,1,40.0,60.0,0)
                d.until { it.context == "WATCH" && it.activeKey == video && it.playing }
                assertTrue(d.host.historyStarted(ticket,id))
                assertFalse(d.host.historyStarted(ticket-1,id))
                assertFalse(d.host.historyStarted(ticket,clip))
            }
        } finally { d.shutdown() }
    }

    private open class WebDevice : Device(), AppleWebFeedServices {
        var webLogin = true
        var refreshes = 0
        var guestWatchRequests = 0
        val webReels = mutableListOf<String>()
        var noticeCalls = 0
        var holdNotices = false
        var failNotices = false
        val pendingNotices = Channel<Int>(Channel.UNLIMITED)
        init { sharedWebSession = true }
        override fun fetch(ticket:Int,url:String,headers:Map<String,String>,body:String?) {
            check("topic-token" !in body.orEmpty() && "/notification/" !in url)
            if (!webLogin && "/v1/next?" in url && "AAAAAAAAAAA" in body.orEmpty() && ++guestWatchRequests > 1) {
                host.reply(ticket,200,"""{"contents":{"twoColumnWatchNextResults":{"secondaryResults":{"secondaryResults":{
                    "results":[{"compactVideoRenderer":{"videoId":"DDDDDDDDDDD","title":{"simpleText":"New"}}}]}}}}}""")
            } else super.fetch(ticket,url,headers,body)
        }
        override fun requestWebProfile(ticket:Int) = host.webProfileReply(ticket,webLogin,read("liquid-snake.FEED") != null,"")
        override fun cancelWebProfile(ticket:Int) = cancelVideoIds(ticket)
        override fun fetchWebFeed(ticket:Int,url:String,headers:Map<String,String>,body:String?) {
            check(webLogin && "Authorization" !in headers && "Cookie" !in headers)
            if ("/notification/get_notification_menu?" in url) {
                check("NOTIFICATIONS_MENU_REQUEST_TYPE_INBOX" in body.orEmpty())
                noticeCalls++
                if (failNotices) return host.reply(ticket,503,"")
                if (holdNotices) pendingNotices.trySend(ticket)
                else host.reply(ticket,200,"""{"actions":[{"openPopupAction":{"popup":{"multiPageMenuRenderer":{
                    "sections":[{"multiPageMenuNotificationSectionRenderer":{"items":[
                    {"notificationRenderer":{"notificationId":"reply","shortMessage":{"runs":[{"text":"Автор "},
                        {"text":"ответил на ваш комментарий"}]},"sentTimeText":{"simpleText":"$noticeCalls min"}}},
                    {"notificationRenderer":{"notificationId":"heart","shortMessage":{"simpleText":"Heart"},
                        "navigationEndpoint":{"commandMetadata":{"webCommandMetadata":{"url":"/watch?v=AAAAAAAAAAA&lc=xyz"}}}}},
                    {"notificationRenderer":{"notificationId":"mention","shortMessage":{"simpleText":"Author mentioned you"}}},
                    {"notificationRenderer":{"notificationId":"mention","shortMessage":{"simpleText":"Author mentioned you"}}},
                    {"notificationRenderer":{"notificationId":"video","shortMessage":{"simpleText":"New upload: comments"}}}
                ]}}]}}}}]}""")
                return
            }
            if ("/reel/" in url || "/navigation/" in url) webReels += url.substringAfterLast('/').substringBefore('?')
            if (!url.contains("/v1/browse?")) return super.fetch(ticket,url,headers,body)
            check(body != null && "FEshorts" !in body)
            if ("topic-token" in body) {
                host.reply(ticket,200,"""{"onResponseReceivedActions":[{"reloadContinuationItemsCommand":{
                    "continuationItems":[{"videoRenderer":{"videoId":"ZZZZZZZZZZZ","title":{"simpleText":"Topic"}}}]}}]}""")
                return
            }
            check("FEwhat_to_watch" in body)
            val id = if (++refreshes == 1) "AAAAAAAAAAA" else "BBBBBBBBBBB"
            val shorts = (1..5).joinToString { n ->
                val reel = """{"reelWatchEndpoint":{"videoId":"short00000$n"}}"""
                val card = when (n) {
                    1 -> """{"videoRenderer":{"videoId":"short00000$n","navigationEndpoint":$reel}}"""
                    2 -> """{"lockupViewModel":{"contentId":"short00000$n","rendererContext":{
                        "commandContext":{"onTap":{"innertubeCommand":$reel}}}}}"""
                    3 -> """{"shortsLockupViewModelV2":{"rendererContext":{"commandContext":{"onTap":{"innertubeCommand":$reel}}}}}"""
                    else -> """{"shortsLockupViewModel":{"onTap":{"innertubeCommand":$reel}}}"""
                }
                """{"richItemRenderer":{"content":$card}}"""
            }
            host.reply(ticket,200,"""{"contents":{"richGridRenderer":{
                "header":{"feedFilterChipBarRenderer":{"contents":[{"chipViewModel":{
                    "title":"Topic","tapCommand":{"innertubeCommand":{"commandExecutorCommand":{
                    "commands":[{"continuationCommand":{"token":"topic-token"}}]}}}}}]}},
                "contents":[{"videoRenderer":{"videoId":"$id","title":{"simpleText":"Home"}}},$shorts]}}}""")
        }
    }

    private class PlaylistDevice : WebDevice(),PlaybackSurface {
        val signedRequests = mutableListOf<JsonObject>()
        val guestRequests = mutableListOf<JsonObject>()
        var emptyGuest = false
        val videos = listOf("AAAAAAAAAAA","BBBBBBBBBBB","AAAAAAAAAAA")
        var onlyListId = false
        var panelIndex: (Int) -> Int? = { it }
        var emptyPanel = false
        override fun sessionReady(token:Int,generation:Long,shortClip:Boolean,streams:AppleStreams) {}
        override fun configureMode(mode:String) {}
        override fun supportsPip() = false
        override fun pipActive() = false
        override fun startPip() = false
        override fun tune(option:String,value:String) = false
        override fun fetchWebFeed(ticket:Int,url:String,headers:Map<String,String>,body:String?) {
            if ("/v1/next?" in url) {
                signedRequests += Json.parseToJsonElement(requireNotNull(body)).jsonObject
                return panel(ticket,body)
            }
            if ("/v1/browse?" !in url) return super.fetchWebFeed(ticket,url,headers,body)
            val play = if (onlyListId) "" else
                ""","playNavigationEndpoint":{"watchEndpoint":{"playlistId":"PLtest","videoId":"AAAAAAAAAAA","index":0,"params":"seed"}}"""
            host.reply(ticket,200,"""{"contents":{"richGridRenderer":{"contents":[{"playlistRenderer":{
                "playlistId":"PLtest","title":{"simpleText":"Example"},"navigationEndpoint":{"browseEndpoint":{}}$play
            }}]}}}""")
        }
        override fun fetch(ticket:Int,url:String,headers:Map<String,String>,body:String?) {
            if ("/v1/next?" !in url || "PLtest" !in body.orEmpty()) return super.fetch(ticket,url,headers,body)
            guestRequests += Json.parseToJsonElement(requireNotNull(body)).jsonObject
            if (emptyGuest) {
                host.reply(ticket,200,"""{"contents":{"twoColumnWatchNextResults":{"playlist":{"playlist":{"contents":[]}}}}}""")
                return
            }
            panel(ticket,body)
        }
        private fun panel(ticket:Int,body:String) {
            val seed = onlyListId && "videoId" !in body.orEmpty()
            val index = if (seed) 1 else videos.indices.single { """"index":$it""" in body.orEmpty() }
            check(seed || videos[index] in body.orEmpty())
            val position = panelIndex(index)?.let { """"currentIndex":$it,""" }.orEmpty()
            val entries = if (emptyPanel) "" else videos.mapIndexed { n,id ->
                """{"playlistPanelVideoRenderer":{"videoId":"$id","selected":${n==index},"title":{"simpleText":"Item $n"},
                    "navigationEndpoint":{"watchEndpoint":{"playlistId":"PLtest","index":$n,"videoId":"$id","params":"entry-$n"}}}}"""
            }.joinToString()
            host.reply(ticket,200,"""{"contents":{"twoColumnWatchNextResults":{
                "playlist":{"playlist":{"title":"Example","playlistId":"PLtest","totalVideos":3,${position}"contents":[$entries]}},
                "secondaryResults":{"secondaryResults":{"results":[{"compactVideoRenderer":{"videoId":"CCCCCCCCCCC"}}]}}
            }}}""")
        }
    }

    @Test fun listOnlyCardUsesProviderSeedAndRejectsWrongPosition() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = PlaylistDevice().apply { onlyListId = true }
        try {
            withTimeout(10000) {
                d.host.start()
                d.click(d.until { it.lookup("PLAY_PLAYLIST","PLtest") != null },"PLAY_PLAYLIST","PLtest")
                val (ticket,video) = d.presented.receive()
                assertEquals(d.videos[1],video)
                d.host.receive(ticket,video,1,0.5,60.0,1)
                val first = d.until { it.playlistPage != null && it.lookup("NEXT",null) != null }
                d.panelIndex = { 8 }
                d.click(first,"NEXT")
                val kept = d.until { it.context == "WATCH" && it.message.isNotEmpty() }
                assertEquals(1,kept.playlistPage?.position?.index)
                assertEquals(1,d.loads)
                while (d.reports.isEmpty()) yield()
                assertEquals("Плеер не подтвердил переход",d.reports.removeAt(0))
            }
        } finally { d.shutdown() }
    }

    @Test fun playlistCardAcceptsZeroFromSelectedEndpointWhenPanelOmitsIndex() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = PlaylistDevice().apply { panelIndex = { null } }
        try {
            withTimeout(10000) {
                d.host.start()
                d.click(d.until { it.lookup("PLAY_PLAYLIST","PLtest") != null },"PLAY_PLAYLIST","PLtest")
                val (ticket,video) = d.presented.receive()
                assertEquals(d.videos.first(),video)
                d.host.receive(ticket,video,1,0.1,60.0,0)
                val page = d.until { it.context == "WATCH" && it.playing && it.activeKey == video }
                assertEquals(0,assertNotNull(page.playlistPage).position.index)
                assertNotNull(page.lookup("MEDIA.PLAYLIST_ITEM","1"))
                assertNull(page.lookup("PREVIOUS",null))
            }
        } finally { d.shutdown() }
    }

    @Test fun playlistCardRejectsInvalidPositionsAndEmptyPanelsBeforeStartingPlayer() = runBlocking {
        suspend fun reject(reason:Int, configure:PlaylistDevice.() -> Unit) {
            Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
            val d = PlaylistDevice().apply(configure)
            try {
                withTimeout(10000) {
                    d.host.start()
                    val home = d.until { it.lookup("PLAY_PLAYLIST","PLtest") != null }
                    d.click(home,"PLAY_PLAYLIST","PLtest")
                    val state = d.traceUntil { it.alert != null && it.current.events.any { event ->
                        event.action == "PLAY_PLAYLIST" && event.stage == Stage.ACTIVATE && event.result == ResultKind.REJECTED
                    } }
                    val failure = assertNotNull(state.alert)
                    assertEquals(FailureDomain.PLAYLIST_POSITION,failure.data.domain)
                    assertEquals(reason,failure.data.code)
                    assertNotNull(failure.generation)
                    assertTrue(state.current.events.any { it.trace == failure.trace && it.action == "PLAY_PLAYLIST" &&
                        it.stage == Stage.ACTIVATE && it.result == ResultKind.REJECTED })
                    val failed = d.until { it.message.isNotEmpty() && it.pendingKey.isEmpty() }
                    assertEquals("WATCH",failed.context)
                    assertNull(failed.playlistPage)
                    assertTrue(failed.sessionKey.isEmpty())
                    assertNull(failed.lookup("MEDIA.PLAYLIST_ITEM",null))
                    assertNotNull(failed.lookup("BACK",null))
                    d.click(failed,"BACK")
                    d.until { it.context == "HOME" && it.message.isEmpty() }
                    assertEquals(0,d.loads)
                    while (d.reports.isEmpty()) yield()
                    assertEquals("YouTube не подтвердил позицию в плейлисте",d.reports.removeAt(0))
                }
            } finally { d.shutdown() }
        }
        reject(4) { panelIndex = { -1 } }
        reject(4) { panelIndex = { videos.size } }
        reject(1) { emptyPanel = true }
    }

    @Test fun playlistTransitionFailureKeepsThePanelAndPersistsOneCorrelatedAlert() = runBlocking {
        for (automatic in listOf(false,true)) for (beforePlayer in listOf(false,true)) {
            Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
            val d = PlaylistDevice()
            val failure = try {
                withTimeout(10000) {
                    d.host.start()
                    d.click(d.until { it.lookup("PLAY_PLAYLIST","PLtest") != null },"PLAY_PLAYLIST","PLtest")
                    val (token,video) = d.presented.receive()
                    d.host.receive(token,video,1,2.0,60.0,0)
                    val page = d.until { it.playing && it.lookup("NEXT",null) != null }
                    val launch = d.traceUntil { it.current.events.any { e -> e.stage == Stage.CONFIRM } }
                        .current.events.first { it.stage == Stage.CONFIRM }
                    d.emptyPanel = beforePlayer
                    if (automatic) d.host.receive(token,video,0,60.0,60.0,0)
                    else d.click(page,"NEXT")
                    if (!beforePlayer) {
                        val (next,second) = d.presented.receive()
                        assertEquals(d.videos[1],second)
                        d.host.playbackFailure(next,"Поток недоступен")
                        val (restore,restored) = d.presented.receive()
                        assertEquals(video,restored)
                        d.host.receive(restore,video,if (automatic) 2 else 1,2.0,60.0,0)
                    }
                    d.until {
                        assertEquals("WATCH",it.context)
                        assertEquals(0,it.playlistPage?.position?.index)
                        assertEquals(page.sessionKey,it.sessionKey)
                        it.message.isNotEmpty() && it.lookup("NEXT",null) != null
                    }
                    val state = d.traceUntil { it.alert != null && (automatic || it.current.events.any { row ->
                        row.stage == Stage.ACTIVATE && row.action == "NEXT" && row.result == ResultKind.REJECTED
                    }) }
                    val error = assertNotNull(state.alert)
                    assertEquals(Stage.LOAD,error.stage)
                    assertNotEquals(launch.trace,error.trace)
                    assertEquals(listOf(error),state.alerts)
                    if (beforePlayer) assertEquals(FailureDomain.PLAYLIST_POSITION,error.data.domain)
                    if (!automatic) {
                        assertTrue(state.current.events.any { it.trace == error.trace && it.action == "NEXT" &&
                            it.stage == Stage.ACTIVATE && it.result == ResultKind.REJECTED })
                        while (d.reports.isEmpty()) yield()
                        assertEquals("Плеер не подтвердил переход",d.reports.removeAt(0))
                    }
                    assertNotNull(error.errorId)
                }
            } finally { d.shutdown() }
            assertContains(d.diagnosticDisk.files.values.joinToString(""),failure)
        }
    }

    @Test fun playlistAuthenticationIsScopedAndBounded() = runBlocking {
        val next = PlaylistNext()
        suspend fun routes(body:String,active:Boolean=true,reply:HttpsReply=HttpsReply(200,"{}")):List<Boolean> {
            val calls = mutableListOf<Boolean>()
            next.request("$YOUTUBE/youtubei/v1/${Endpoint.NEXT.path}",body,active) { sent,signed ->
                assertEquals(body,sent)
                calls += signed
                reply
            }
            return calls
        }
        for (id in listOf("WL","LL")) {
            val seed = """{"playlistId":"$id"}"""
            assertEquals(listOf(true),routes(seed))
            assertEquals(listOf(false),routes(seed,false))
        }
        val privateList = """{"playlistId":"PLtest","index":1,"videoId":"BBBBBBBBBBB","params":"opaque"}"""
        assertEquals(listOf(false,true),routes(privateList))
        assertEquals(listOf(false),routes(privateList,false))
        assertEquals(listOf(false),routes("""{"videoId":"AAAAAAAAAAA"}"""))
        assertEquals(listOf(false),routes("""{"playlistId":"WL","continuation":"abc"}"""))
        for (error in listOf(HttpsReply(403,""),HttpsReply(200,"{"),HttpsReply(200,"""{"error":{}}""")))
            assertEquals(listOf(false),routes(privateList,reply=error))
        var calls = 0
        assertFailsWith<ProviderFailure> {
            next.request("$YOUTUBE/youtubei/v1/${Endpoint.NEXT.path}",privateList,true) { _,_ ->
                calls++
                next.reset()
                HttpsReply(200,"{}")
            }
        }
        assertEquals(1,calls)
    }

    @Test fun emptyGuestPlaylistRetriesWithSignedProfileAndPreservesOccurrence() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = PlaylistDevice().apply { emptyGuest = true }
        try {
            withTimeout(10000) {
                d.host.start()
                d.click(d.until { it.lookup("PLAY_PLAYLIST","PLtest") != null },"PLAY_PLAYLIST","PLtest")
                for (index in listOf(0,2)) {
                    val (ticket,video) = d.presented.receive()
                    assertEquals(d.videos[index],video)
                    val sent = d.signedRequests.single { it["index"] == JsonPrimitive(index) && "racyCheckOk" !in it }
                    assertTrue(sent in d.guestRequests)
                    assertEquals("PLtest",sent["playlistId"].string())
                    assertEquals(video,sent["videoId"].string())
                    assertEquals(if (index == 0) "seed" else "entry-2",sent["params"].string())
                    d.host.receive(ticket,video,1,0.5,60.0,index)
                    val page = d.until { it.playlistPage?.position?.index == index && it.playing }
                    assertEquals(3,page.playlistPage!!.position.length)
                    assertEquals(d.videos,page.playlistPage!!.entries.map { it.video })
                    if (index == 0) d.click(page,"MEDIA.PLAYLIST_ITEM","2")
                }
            }
        } finally { d.shutdown() }
    }

    @Test fun nativePlaylistPreservesWatchRecommendationsAndSelectsDuplicateByIndex() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = PlaylistDevice()
        try {
            withTimeout(10000) {
                suspend fun confirm(index:Int):Pair<Int,ApplePage> {
                    val (ticket,video) = d.presented.receive()
                    assertEquals(d.videos[index],video)
                    d.host.receive(ticket,video,1,0.1,60.0,index)
                    val page = d.until { it.playlistPage?.position?.index == index && it.playing &&
                        it.rows.singleOrNull()?.key == "CCCCCCCCCCC" && it.lookup("MEDIA.PLAYLIST_ITEM",null) != null }
                    assertEquals(d.videos,page.playlistPage!!.entries.map { it.video })
                    return ticket to page
                }
                d.host.start()
                val home = d.until { it.lookup("PLAY_PLAYLIST","PLtest") != null }
                d.click(home,"PLAY_PLAYLIST","PLtest")
                val (old,first) = confirm(0)
                assertTrue(d.signedRequests.isEmpty())
                assertNull(first.lookup("PREVIOUS",null))
                d.click(first,"MEDIA.PLAYLIST_ITEM","2")
                val (_,last) = confirm(2)
                assertNull(last.lookup("NEXT",null))
                d.host.receive(old,d.videos[0],0,60.0,60.0,0)
                d.click(last,"PREVIOUS")
                val (second,_) = confirm(1)
                d.host.receive(second,d.videos[1],0,60.0,60.0,1)
                confirm(2)
                assertEquals(4,d.loads)
            }
        } finally { d.shutdown() }
    }

    @Test fun webNotificationsStaySeparateFromUploadsAndDoNotSurviveBackOrLogout() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = WebDevice()
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.upNext != null }
                assertEquals(0,d.noticeCalls)
                d.click(home,"OPEN_NOTIFICATIONS")
                val first = d.until { it.notices.available && !it.notices.loading }
                assertTrue(!first.signedIn && first.rows.isEmpty())
                assertEquals(listOf("reply","heart"),first.notices.rows.filter { it.comment }.map { it.key })
                assertEquals(listOf("mention"),first.notices.rows.filter { it.mention }.map { it.key })
                d.click(first,"REFRESH")
                val next = d.until { it.notices.rows.firstOrNull()?.time == "2 min" }
                d.holdNotices = true
                d.click(next,"REFRESH")
                val late = d.pendingNotices.receive()
                d.click(d.until { it.notices.loading },"BACK")
                val back = d.until { it.context == "HOME" && it.notices.rows.isEmpty() }
                d.host.reply(late,200,"""{"actions":[]}""")
                d.webLogin = false
                d.click(back,"OPEN_NOTIFICATIONS")
                val guest = d.until { it.context == "NOTIFICATIONS" && !it.loading }
                assertTrue(!guest.notices.available && guest.notices.rows.isEmpty())
                assertEquals(3,d.noticeCalls)
                assertNull(guest.lookup("REFRESH",null))
            }
        } finally { d.shutdown() }
    }

    @Test fun notificationFailureKeepsGoogleUploadsAndRetryRestoresPersonalMessages() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = WebDevice().apply { configured = true; restored = true; failNotices = true }
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.signedIn && !it.loading && it.rows.isNotEmpty() }
                d.click(home,"OPEN_NOTIFICATIONS")
                val uploads = d.until { it.notices.failed && !it.loading && it.rows.isNotEmpty() }
                assertTrue(uploads.rows.all { it.key.startsWith("A1") })
                d.failNotices = false
                d.click(uploads,"REFRESH")
                val both = d.until { it.notices.available && !it.loading && it.rows.isNotEmpty() }
                assertEquals(3,both.notices.rows.size)
                assertEquals(2,d.noticeCalls)
                assertTrue(d.writes.isEmpty())
            }
        } finally { d.shutdown() }
    }

    @Test fun webShortsTabOpensAndAdvancesWithoutUsingHomeOrChannelCards() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = WebDevice()
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.upNext != null }
                d.click(home,"SELECT_ROOT","SHORTS")
                val (token,first) = d.presented.receive()
                assertEquals("SSSSSSSSSSS",first)
                d.host.receive(token,first,1,0.5,20.0,-1)
                val playing = d.until { it.context == "SHORTS" && it.playingShort && it.items.any { i -> i.action == "NEXT" } }
                assertEquals(listOf("resolve_url","reel_item_watch","reel_watch_sequence"),d.webReels)
                d.click(playing,"NEXT")
                assertEquals("TTTTTTTTTTT",d.presented.receive().second)
                assertTrue(d.idCalls.isEmpty())
            }
        } finally { d.shutdown() }
    }

    @Test fun guestRefreshReplacesWatchRowsWhenYouTubeHomeStillAsksForHistory() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = WebDevice().apply {
            webLogin = false
            disk["A/liquid-snake.FEED"] = "AAAAAAAAAAA"
            homeNudge = true
        }
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.fromLastVideo && !it.loading }
                assertEquals(listOf("CCCCCCCCCCC","EEEEEEEEEEE"),home.rows.map { it.key })
                assertEquals(listOf("all"),home.sections.map { it.key })
                d.click(home,"REFRESH")
                val fresh = d.until { !it.loading && it.rows.singleOrNull()?.key == "DDDDDDDDDDD" }
                assertTrue(fresh.fromLastVideo && !fresh.suggestSearch)
                assertEquals(2,d.guestWatchRequests)
                assertEquals(2,d.homes)
                assertTrue(d.webReels.isEmpty() && d.idCalls.isEmpty())
            }
        } finally { d.shutdown() }
    }

    @Test fun webHomePreservesShortsAndLoadsRealTopicsAndRefreshes() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = WebDevice()
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && !it.loading && it.rows.firstOrNull()?.key == "AAAAAAAAAAA" && it.upNext != null }
                assertEquals(listOf("all","topic:Topic"),home.sections.map { it.key })
                assertEquals((1..5).map { "short00000$it" },home.rows.filter { it.kind == "SHORT" }.map { it.key })
                assertEquals("SSSSSSSSSSS",home.upNext?.key)
                d.click(home,"SELECT_SECTION","topic:Topic")
                val topic = d.until { it.rows.singleOrNull()?.key == "ZZZZZZZZZZZ" }
                d.click(topic,"SELECT_SECTION","all")
                val back = d.until { it.rows.firstOrNull()?.key == "AAAAAAAAAAA" }
                d.click(back,"REFRESH")
                val fresh = d.until { !it.loading && it.rows.firstOrNull()?.key == "BBBBBBBBBBB" }
                assertTrue(fresh.rows.none { it.key == "AAAAAAAAAAA" })
                assertTrue(d.idCalls.isEmpty() && d.reads.isEmpty())
                assertEquals(2,d.refreshes)
            }
        } finally { d.shutdown() }
    }

    @Test fun coldGuestCanSearchAndOneWebLoginUpdatesBothFeedsWithoutOAuth() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device().apply {
            sharedWebSession = true
            config = "https://youtube.com"
            expired = true
            noGuestCookies = true
            idList = listOf("AAAAAAAAAAA","AAAAAAAAAAA")
            shortList = listOf("WWWWWWWWWWW")
        }
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && !it.loading && it.suggestSearch }
                assertTrue(home.rows.isEmpty() && home.message.isEmpty() && !home.signedIn)
                assertEquals(0,d.homes)
                assertTrue(home.items.none { it.action == "NET.SOURCE_LOGIN" })
                d.click(home,"SELECT_ROOT","SEARCH")
                val search = d.until { it.context == "SEARCH" && it.items.any { i -> i.action == "QUERY" } }
                d.click(search,"SELECT_ROOT","SETTINGS")
                val settings = d.until { it.context == "SETTINGS" && it.lookup("NET.HOME_SOURCE",null) != null }
                assertNull(settings.lookup("NET.SHORTS_SOURCE",null))
                val source = settings.items.single { it.action == "NET.HOME_SOURCE" }
                assertEquals("https://youtube.com",source.sourceValue)
                d.click(settings,source.action,text="login\n"+source.sourceValue)
                val ready = d.until { it.context == "SETTINGS" && it.upNext?.key == "WWWWWWWWWWW" }
                assertEquals(1,d.logins)
                d.click(ready,"SELECT_ROOT","HOME")
                val updated = d.until { it.context == "HOME" && !it.loading && it.rows.isNotEmpty() }
                assertEquals(listOf("Public AAAAAAAAAAA"),updated.rows.map { it.title })
                assertFalse(updated.suggestSearch)
                assertTrue(d.reads.isEmpty() && d.writes.isEmpty() && !updated.signedIn)
                assertEquals(0,d.loads)
                d.click(updated,"SELECT_ROOT","SETTINGS")
                val again = d.until { it.context == "SETTINGS" && it.upNext != null }
                val before = d.idCalls.size
                d.click(again,source.action,text="clear\n")
                val cleared = d.until { it.context == "SETTINGS" && it.upNext == null &&
                    it.lookup(source.action,null)?.sourceValue?.endsWith("-session-cleared") == true }
                d.click(cleared,"SELECT_ROOT","HOME")
                val empty = d.until { it.context == "HOME" && !it.loading }
                assertTrue(empty.rows.isEmpty() && empty.suggestSearch)
                assertEquals(before,d.idCalls.size)
            }
        } finally { d.shutdown() }
    }

    @Test fun guestCanOpenPublicShortsWhileHomeStillSuggestsSearch() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = WebDevice().apply { webLogin = false }
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.suggestSearch && it.upNext?.key == "SSSSSSSSSSS" }
                assertTrue(home.rows.isEmpty() && home.message.isEmpty() && !home.signedIn)
                assertEquals(0,d.homes)
                assertEquals(0,d.loads)
                d.click(home,"SELECT_ROOT","SHORTS")
                val (_,video) = d.presented.receive()
                assertEquals("SSSSSSSSSSS", video)
                d.until { it.shorts && it.upNext?.key == "TTTTTTTTTTT" && it.pendingKey == video }
                assertEquals(1,d.reelSeeds)
                assertTrue(d.reads.isEmpty() && d.logins == 0 && d.webReels.isEmpty())
            }
        } finally { d.shutdown() }
    }

    @Test fun firstConfirmedGuestVideoReplacesSearchPromptWithYouTubeRecommendations() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = WebDevice().apply {
            webLogin = false
            homeNudge = true
        }
        try {
            withTimeout(10000) {
                d.host.start()
                val cold = d.until { it.context == "HOME" && it.suggestSearch }
                d.click(cold,"SELECT_ROOT","SEARCH")
                val search = d.until { it.context == "SEARCH" && it.lookup("QUERY",null) != null }
                d.click(search,"QUERY",text="nature")
                val results = d.until { it.context == "SEARCH" && it.rows.size == 2 }
                d.click(results,"PLAY",results.rows.first().key)
                val (token,video) = d.presented.receive()
                val watch = d.until { it.context == "WATCH" && it.pendingKey == video && it.rows.size == 2 }
                assertEquals(0,d.homes)
                assertNull(d.read("liquid-snake.FEED"))
                d.host.receive(token,video,1,0.5,60.0,-1)
                val playing = d.until { it.context == "WATCH" && it.activeKey == video && it.playing }
                d.click(playing,"BACK")
                val back = d.until { it.context == "SEARCH" && it.activeKey == video }
                d.click(back,"SELECT_ROOT","HOME")
                val home = d.until { it.context == "HOME" && !it.loading && it.activeKey == video }
                assertEquals(video,d.read("liquid-snake.FEED"))
                assertEquals(1,d.homes)
                assertEquals(watch.rows.map { it.key },home.rows.map { it.key })
                assertTrue(home.fromLastVideo && !home.suggestSearch && home.message.isEmpty())
                assertEquals(1,d.loads)
            }
        } finally { d.shutdown() }
    }

    @Test fun guestWithHistoryKeepsBrowseWhenWebSourceHasNoIds() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device().apply {
            sharedWebSession = true
            expired = true
            disk["A/liquid-snake.FEED"] = "AAAAAAAAAAA"
        }
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && !it.loading && it.upNext != null }
                assertFalse(home.suggestSearch)
                assertTrue(home.fromLastVideo)
                assertEquals(listOf("CCCCCCCCCCC","EEEEEEEEEEE"),home.rows.map { it.key })
                assertEquals(1,d.homes)
                assertTrue(d.idCalls.any { !it.first } && d.idCalls.any { it.first })
                assertTrue(d.reads.isEmpty() && !home.signedIn)
            }
        } finally { d.shutdown() }
    }

    @Test fun webLoginReplacesOutstandingGuestRequestAndDiscardsLateIds() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device().apply {
            sharedWebSession = true
            config = "https://youtube.com"
            holdBrowse = true
        }
        try {
            withTimeout(10000) {
                d.host.start()
                val old = d.browseHolds.receive()
                val home = d.until { it.context == "HOME" && it.loading && it.lookup("SELECT_ROOT","SETTINGS") != null }
                d.click(home,"SELECT_ROOT","SETTINGS")
                val settings = d.until { it.context == "SETTINGS" && it.lookup("NET.HOME_SOURCE",null) != null }
                d.idList = listOf("AAAAAAAAAAA")
                d.holdBrowse = false
                d.click(settings,"NET.HOME_SOURCE",text="login\n"+d.config)
                val ready = d.until { it.context == "SETTINGS" && it.upNext?.key == "SSSSSSSSSSS" }
                assertTrue(old in d.cancelled)
                d.host.videoIdsReply(old,listOf("BBBBBBBBBBB"),"","")
                d.click(ready,"SELECT_ROOT","HOME")
                val fresh = d.until { it.context == "HOME" && !it.loading && it.rows.isNotEmpty() }
                assertEquals(listOf("AAAAAAAAAAA"),fresh.rows.map { it.key })
                assertEquals(1,d.logins)
                assertEquals(0,d.loads)
            }
        } finally { d.shutdown() }
    }

    @Test fun accountLibraryRetainsTheProviderCursorAndDistinguishesReadErrors() = runBlocking {
        var status = 200
        var body = """{"nextPageToken":"next-subscriptions","items":[]}"""
        val tokens = mutableListOf<String>()
        val api = object : AccountReader,AccountAdapter {
            override suspend fun perform(action: AccountAction) = AccountReply(AccountResult.CHANNEL)
            override suspend fun library(operation: String, ids: String, token: String): HttpsReply {
                if (operation == "likes") return HttpsReply(403,"")
                assertEquals("subscriptions",operation)
                tokens.add(token)
                return HttpsReply(status,body)
            }
        }
        val user = Account(api) {}
        user.run(AccountAction.RESTORE,null)
        val source = AccountFeed(api,Dispatchers.Default)
        val root = RequestContext(ContextKind.SUBSCRIPTIONS)
        val start = source.page(root,null,user) { true }
        val more = assertNotNull(start.continuation)
        assertEquals("next-subscriptions",more.value)
        for ((http,reason,expected) in listOf(Triple(401,"","отозван"),
            Triple(403,"quotaExceeded","квота"),Triple(403,"forbidden","запретил"),
            Triple(429,"","квота"),Triple(0,"","соединения"))) {
            status = http
            body = """{"error":{"errors":[{"reason":"$reason"}]}}"""
            val error = assertFailsWith<ProviderFailure> { source.page(root,more,user) { true } }
            assertTrue(expected in error.message.orEmpty())
        }
        status = 200
        body = """{"nextPageToken":"next-subscriptions","items":[]}"""
        val last = source.page(root,more,user) { true }
        assertNull(last.continuation)
        assertTrue(last.rows.isEmpty())
        assertEquals(listOf("")+List(6) { "next-subscriptions" },tokens)
        assertTrue(user.snapshots.value.connected)
    }

    @Test fun previewAndPreciseSeekRejectInvalidCoordinates() {
        val menu = PlayerMenu()
        assertTrue(menu.accepts(previewAction,"0.0,0"))
        assertTrue(menu.accepts(previewAction,"15.5,1"))
        assertTrue(menu.accepts(previewAction,"off"))
        assertTrue(menu.accepts(frameSeek,"5.41666666667"))
        for (bad in listOf("NaN","Infinity","-1","")) {
            assertFalse(menu.accepts(frameSeek,bad))
            assertFalse(menu.accepts(previewAction,"$bad,1"))
        }
        assertFalse(menu.accepts(previewAction,"0.5,2"))
    }

    @Test fun topicsUseRealSectionsAndKeepPostsSeparateFromPlaylists() {
        val root = RequestContext(ContextKind.HOME)
        val live = Section("source-live","Live",RequestContext(ContextKind.HOME_TAB,section="live"))
        val menu = homeMenu(root,listOf(live))
        assertEquals(listOf("Главная","Сейчас в эфире","Подкасты","Записи","Джемы"),menu.map { it.label })
        assertEquals(live.request,menu[1].request)
        val rows = listOf(ContentRow("p",ContentKind.POST,"Post"),ContentRow("a",ContentKind.PLAYLIST,"Mix"),
            ContentRow("b",ContentKind.PLAYLIST,"Show",podcast=true), ContentRow("c",ContentKind.VIDEO,"Now",live=true))
        assertEquals("p",rows.topic("ls-posts").single().id)
        assertEquals("a",rows.topic("ls-mixes").single().id)
        assertEquals("b",rows.topic("ls-podcasts").single().id)
        assertEquals("c",rows.topic("ls-live").single().id)
        val opts = FeedOptions(true,setOf("UC1234567890123456789012"))
        assertEquals(opts,FeedOptions.parse(opts.encoded()))
        assertTrue(FeedOptions.parse("false|invalid").blocked.isEmpty())
    }

    @Test fun subscriptionsExposeOtherHomeTopicsAndTitleSettingUsesSettings() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device().apply { configured = true; restored = true }
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.signedIn && it.rows.isNotEmpty() && !it.loading }
                d.click(home,"SELECT_ROOT","SUBSCRIPTIONS")
                val subs = d.until { it.context == "SUBSCRIPTIONS" && it.sections.any { s -> s.key == "all" } }
                assertTrue(subs.sections.none { it.selected })
                assertTrue(subs.sections.any { it.key == "ls-posts" })
                d.click(subs,"CONTROL.HOME_SECTION","all")
                val again = d.until { it.root == "HOME" && it.sections.any { s -> s.selected && s.key == "all" } }
                d.click(again,"SELECT_ROOT","SETTINGS")
                val settings = d.until { it.context == "SETTINGS" && it.items.any { i -> i.action == "FEED.ORIGINAL_TITLES" } }
                d.click(settings,"FEED.ORIGINAL_TITLES")
                d.until { it.items.any { i -> i.action == "FEED.ORIGINAL_TITLES" && i.checked } }
                assertTrue(d.writes.isEmpty())
            }
        } finally { d.shutdown(); Dispatchers.resetMain() }
    }

    @Test fun broadcastRequiresExplicitSendAndRevokesRoomOnDismiss() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device().apply { configured = true; restored = true }
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.signedIn && it.rows.isNotEmpty() && !it.loading }
                d.click(home,"SELECT_ROOT","SEARCH")
                d.click(d.until { it.context == "SEARCH" && it.items.any { i -> i.action == "QUERY" } },"QUERY",text="test")
                val results = d.until { it.context == "SEARCH" && it.rows.size == 2 }
                d.click(results,"PLAY","AAAAAAAAAAA")
                val (token,id) = d.presented.receive()
                d.host.receive(token,id,1,0.5,60.0,-1)
                val watch = d.until { it.playing && it.items.any { i -> i.action == "FEED.OPEN_CHAT" } }
                assertFalse(watch.chatOpen)
                assertFalse(watch.items.any { it.action == "NET.CHAT_MESSAGE" })
                d.click(watch,"FEED.OPEN_CHAT")
                val chat = d.until { it.chatOpen && it.items.any { i -> i.action == "NET.CHAT_MESSAGE" } }
                assertEquals("Hello",chat.chatLines.single().text)
                val send = chat.items.single { it.action == "NET.CHAT_MESSAGE" }
                assertEquals("room",send.target)
                assertTrue(d.writes.isEmpty())
                d.host.screen.activate(send,"Approved message",0.0)
                val sent = d.until { it.chatSent > chat.chatSent }
                d.click(sent,"FEED.CLOSE_CHAT")
                d.until { !it.chatOpen && it.context == "WATCH" }
                d.host.screen.activate(send,"Expired",0.0)
                while (d.reports.isEmpty()) yield()
                assertEquals("Команда недоступна",d.reports.removeAt(0))
                assertEquals(listOf("NET.CHAT_MESSAGE"),d.writes)
                assertEquals(1,d.reads.count { "/chat/" in it })
            }
        } finally { d.shutdown(); Dispatchers.resetMain() }
    }

    @Test fun refreshFromSubscriptionsUpdatesHomeAndIdleShortsWithoutPlaying() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device().apply { configured = true; restored = true }
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.signedIn && it.upNext != null && !it.loading }
                val requests = d.reelSeeds
                d.click(home,"SELECT_ROOT","SUBSCRIPTIONS")
                val subs = d.until { it.context == "SUBSCRIPTIONS" && !it.loading && it.rows.isNotEmpty() }
                d.click(subs,"REFRESH")
                d.until { it.context == "SUBSCRIPTIONS" && it.loading }
                val ready = d.until { it.context == "SUBSCRIPTIONS" && !it.loading }
                d.click(ready,"SELECT_ROOT","HOME")
                d.until { it.context == "HOME" && !it.loading && it.rows.firstOrNull()?.key?.startsWith("A2") == true }
                while (d.reelSeeds <= requests) yield()
                assertEquals(0,d.loads)
                assertTrue(d.writes.isEmpty())
            }
        } finally { d.shutdown(); Dispatchers.resetMain() }
    }

    @Test fun expiredOnLaunchUsesSubscriptionsAfterLaterAndResetsOnNextLaunch() = runBlocking {
        repeat(2) { round ->
            Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
            val d = Device().apply { configured = true; restored = true; expired = true; discover = true }
            try {
                withTimeout(10000) {
                    d.host.start()
                    val prompt = d.until { p -> p.homeExpired && p.shortsExpired && !p.loading &&
                        p.items.any { it.action == "NET.SOURCE_LATER" } }
                    assertTrue(prompt.rows.isEmpty())
                    if (round == 0) {
                        d.click(prompt,"NET.SOURCE_LATER",prompt.items.single { it.action == "NET.SOURCE_LATER" }.target)
                        val fallback = d.until { it.usingSubscriptions && it.context == "HOME" && !it.loading && it.rows.isNotEmpty() }
                        assertTrue(fallback.rows.all { it.key.startsWith("A") })
                        assertTrue(fallback.items.none { it.action == "NET.SOURCE_LOGIN" })
                        d.click(fallback,"REFRESH")
                        d.until { it.loading }
                        val again = d.until { !it.loading && it.usingSubscriptions }
                        assertTrue(again.items.none { it.action == "NET.SOURCE_LATER" })
                        d.click(again,"SELECT_ROOT","SHORTS")
                        val clips = d.until { it.context == "SHORTS" && !it.loading }
                        assertTrue(clips.rows.isEmpty())
                        assertEquals(0,d.logins)
                    } else {
                        d.click(prompt,"NET.SOURCE_LOGIN",prompt.items.single { it.action == "NET.SOURCE_LOGIN" }.target)
                        val active = d.until { !it.homeExpired && !it.loading && it.rows.firstOrNull()?.key == "PPPPPPPPPPP" }
                        assertFalse(active.usingSubscriptions)
                        assertEquals(1,d.logins)
                    }
                    assertTrue(d.writes.isEmpty())
                }
            } finally { d.shutdown() }
        }
    }

    @Test fun refreshDetectsExpiredSourceAndNeverReplacesItWithTrends() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device().apply { configured = true; restored = true; discover = true }
        try {
            withTimeout(10000) {
                d.host.start()
                val list = d.until { it.context == "HOME" && it.signedIn && it.rows.size == 2 && !it.loading }
                d.expired = true
                d.click(list,"REFRESH")
                val warning = d.until { p -> p.homeExpired && !p.loading && p.items.any { it.action == "NET.SOURCE_LOGIN" } }
                assertEquals(list.rows.map { it.key },warning.rows.map { it.key })
                d.click(warning,"NET.SOURCE_LATER",warning.items.single { it.action == "NET.SOURCE_LATER" }.target)
                d.until { it.usingSubscriptions && it.rows.firstOrNull()?.key == "A1000000001" }
                assertTrue(d.writes.isEmpty())
            }
        } finally { d.shutdown() }
    }

    @Test fun orderedIdsAreBatchedWithoutFallbackAndSettingsRespectControl() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val ids = (1..101).map { "V"+it.toString().padStart(10,'0') }.reversed()
        val d = Device().apply {
            configured = true; restored = true
            idList = listOf(ids.first(),"bad") + ids
            shortList = listOf("SSSSSSSSSSS","PPPPPPPPPPP","TTTTTTTTTTT","SSSSSSSSSSS","LLLLLLLLLLL")
        }
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.signedIn && it.rows.size == 101 && !it.loading }
                assertEquals(ids,home.rows.map { it.key })
                assertEquals(ids.chunked(50),d.batches.filter { it.first().startsWith("V") })
                assertTrue(home.items.none { it.action == "NET.HOME_SOURCE" })
                d.idList = emptyList()
                d.click(home,"REFRESH")
                d.until { it.loading }
                val kept = d.until { it.signedIn && !it.loading }
                assertEquals(ids,kept.rows.map { it.key })
                d.click(kept,"SELECT_ROOT","SHORTS")
                val shorts = d.until { it.context == "SHORTS" && !it.loading && it.rows.isNotEmpty() }
                assertEquals(listOf("SSSSSSSSSSS","TTTTTTTTTTT"),shorts.rows.map { it.key })
                assertTrue(shorts.rows.all { it.kind == "SHORT" })
                d.click(shorts,"SELECT_ROOT","SETTINGS")
                val settings = d.until { it.items.any { i -> i.action == "NET.HOME_SOURCE" } }
                assertTrue(settings.items.any { it.action == "NET.SHORTS_SOURCE" })
                d.click(settings,"NET.HOME_SOURCE",text="save\nconfig")
                val saved = d.until { it.items.any { i -> i.action == "NET.HOME_SOURCE" && i.sourceValue == "config" } }
                val calls = d.idCalls.size
                d.click(saved,"NET.HOME_SOURCE",text="clear\n")
                val cleared = d.until { it.items.any { i -> i.action == "NET.HOME_SOURCE" && i.sourceValue == "config-session-cleared" } }
                assertEquals(calls,d.idCalls.size)
                d.click(cleared,"SELECT_ROOT","HOME")
                val empty = d.until { it.context == "HOME" && !it.loading && it.rows.isEmpty() }
                d.click(empty,"SELECT_ROOT","SUBSCRIPTIONS")
                d.until { it.context == "SUBSCRIPTIONS" && !it.loading && it.rows.isNotEmpty() }
                assertTrue(d.writes.isEmpty())
            }
        } finally { d.shutdown() }
    }

    @Test fun homeAndShortsUseOnlyProviderRowsWithoutPollutingSubscriptionScreens() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device().apply { configured = true; restored = true; discover = true }
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.signedIn && !it.loading && it.rows.isNotEmpty() }
                val ids = home.rows.map { it.key }
                assertEquals(listOf("PPPPPPPPPPP","RRRRRRRRRRR"),ids)
                assertEquals(ids.distinct(),ids)
                d.click(home,"SELECT_SECTION","ls-live")
                val live = d.until { it.sections.any { s -> s.key == "ls-live" && s.selected } }
                assertTrue(live.rows.any { it.key == "PPPPPPPPPPP" })
                d.click(live,"SELECT_SECTION","all")
                d.click(d.until { it.sections.any { s -> s.key == "all" && s.selected } },"OPEN_NOTIFICATIONS")
                val inbox = d.until { it.context == "NOTIFICATIONS" && !it.loading && it.rows.isNotEmpty() }
                assertTrue(inbox.rows.all { it.key.startsWith("A") })
                d.click(inbox,"BACK")
                d.click(d.until { it.context == "HOME" },"SELECT_ROOT","SUBSCRIPTIONS")
                val subs = d.until { it.context == "SUBSCRIPTIONS" && !it.loading && it.rows.isNotEmpty() }
                assertTrue(subs.rows.all { it.key.startsWith("A") })
                d.click(subs,"SELECT_ROOT","SHORTS")
                val clips = d.until { it.context == "SHORTS" && !it.loading && it.rows.isNotEmpty() }
                assertEquals("SSSSSSSSSSS",clips.rows.first().key)
                assertTrue(clips.rows.none { it.key == "XXXXXXXXXXX" })
                assertTrue(d.reads.none { "/likes/" in it })
                assertTrue(d.writes.isEmpty())
            }
        } finally { d.shutdown() }
    }

    @Test fun emptySubscriptionsStillGetHomeSuggestions() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device().apply { configured = true; restored = true; discover = true; noSubscriptions = true }
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.signedIn && !it.loading && it.items.any { i -> i.action == "REFRESH" } }
                assertTrue(home.rows.any { it.key == "PPPPPPPPPPP" })
                assertTrue(d.writes.isEmpty())
            }
        } finally { d.shutdown() }
    }

    @Test fun relaunchedHomeKeepsProviderOrderWithoutLocalHistory() = runBlocking {
        val disk = mutableMapOf("A/liquid-snake.NET.options" to "2,PPPPPPPPPPP")
        repeat(2) {
            Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
            val d = Device().apply { configured = true; restored = true; discover = true; this.disk = disk }
            try {
                d.host.start()
                val home = withTimeout(10000) {
                    d.until { it.context == "HOME" && it.signedIn && !it.loading && it.rows.isNotEmpty() }
                }
                assertEquals(listOf("PPPPPPPPPPP","RRRRRRRRRRR"),home.rows.map { it.key })
                assertEquals("2,PPPPPPPPPPP",disk["A/liquid-snake.NET.options"])
            } finally { d.shutdown() }
        }
    }

    @Test fun preparedRowsAppearBeforeRefreshResponse() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device().apply { configured = true; restored = true }
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.signedIn && it.rows.isNotEmpty() && !it.loading }
                while (d.browseMore == 0) yield()
                kotlinx.coroutines.delay(150)
                d.holdBrowse = true
                d.click(home,"REFRESH")
                val ticket = d.browseHolds.receive()
                d.until { it.loading && it.rows.firstOrNull()?.key == "A2000000002" }
                d.holdBrowse = false
                d.firstBrowse(ticket)
                d.until { !it.loading && it.rows.firstOrNull()?.key == "A2000000002" }
                assertTrue(d.writes.isEmpty())
            }
        } finally { d.shutdown(); Dispatchers.resetMain() }
    }

    @Test fun inboxWalksCreatorsBeyondFirstSubscriptionPage() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device().apply { configured = true; restored = true; channels = 54 }
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.signedIn && !it.loading && it.rows.isNotEmpty() }
                d.click(home,"OPEN_NOTIFICATIONS")
                val news = d.until { it.context == "NOTIFICATIONS" && it.rows.size == 54 && !it.loading }
                assertEquals((1..54).toSet(),news.rows.map { it.key.drop(1).toInt() }.toSet())
                assertTrue(news.rows.zipWithNext().all { (a,b) -> a.published >= b.published })
                val pages = d.reads.count { it == "A/subscriptions/page-two" }
                assertTrue(pages > 0)
                d.channels = 55
                d.click(news,"REFRESH")
                val updated = d.until { it.context == "NOTIFICATIONS" && it.rows.size == 55 && !it.loading }
                assertEquals(pages + 1,d.reads.count { it == "A/subscriptions/page-two" })
                assertEquals(55,updated.rows.distinctBy { it.key }.size)
                assertTrue(d.writes.isEmpty())
            }
        } finally { d.shutdown() }
    }

    @Test fun inboxSkipsInactiveCreatorsAndStopsAfterLastChannel() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device().apply { configured = true; restored = true; channels = 54; inactive = 52 }
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.signedIn && !it.loading && it.rows.isNotEmpty() }
                d.click(home,"OPEN_NOTIFICATIONS")
                val news = d.until { it.context == "NOTIFICATIONS" && it.rows.size == 2 && !it.loading }
                assertEquals(setOf("V0000000053","V0000000054"),news.rows.map { it.key }.toSet())
                assertTrue(news.items.none { it.action == "LOAD_MORE" })
            }
        } finally { d.shutdown(); Dispatchers.resetMain() }
    }

    @Test fun notificationsRefreshOnEntryAndResume() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device().apply { configured = true; restored = true }
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.signedIn && it.rows.isNotEmpty() && !it.loading }
                // HOME and subscriptions load independently. Wait for the shared
                // subscription collection without triggering an inbox refresh.
                d.click(home,"SELECT_ROOT","SUBSCRIPTIONS")
                val initial = d.until { it.context == "SUBSCRIPTIONS" && !it.loading &&
                    it.rows.firstOrNull()?.key == "A1000000001" }
                d.click(initial,"SELECT_ROOT","HOME")
                val returned = d.until { it.context == "HOME" && it.lookup("OPEN_NOTIFICATIONS",null) != null }
                d.firstPage = "3"
                d.click(returned,"OPEN_NOTIFICATIONS")
                d.until { it.context == "NOTIFICATIONS" && !it.loading && it.rows.firstOrNull()?.key == "A3000000001" }
                d.host.foreground(false)
                d.firstPage = "4"
                d.host.foreground(true)
                d.until { it.context == "NOTIFICATIONS" && !it.loading && it.rows.firstOrNull()?.key == "A4000000001" }
                assertTrue(d.writes.isEmpty())
            }
        } finally { d.shutdown(); Dispatchers.resetMain() }
    }

    @Test fun refreshWithRepeatedFirstPageKeepsRowsOnFailureAndRetriesContinuation() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device().apply { configured = true; restored = true }
        try {
            withTimeout(10000) {
                d.failMore = true
                d.host.start()
                val home = d.until { it.context == "HOME" && it.signedIn && it.rows.isNotEmpty() && !it.loading }
                val before = home.rows.filter { it.kind == "VIDEO" }.map { it.key }
                d.click(home,"REFRESH")
                val failed = d.until { p -> p.items.any { it.action == "RETRY" } }
                assertEquals(before,failed.rows.filter { it.kind == "VIDEO" }.map { it.key })
                d.failMore = false
                d.reports.clear()
                d.click(failed,"RETRY")
                val updated = d.until { !it.loading && it.rows.firstOrNull()?.key?.startsWith("A2") == true }
                assertEquals(listOf("A2000000002","A2000000001"),updated.rows.map { it.key })
                assertEquals(3,d.browseMore)
                assertTrue(d.writes.isEmpty())
            }
        } finally { d.shutdown(); Dispatchers.resetMain() }
    }

    @Test fun homeWritesTargetOneCardAndExpireOnDeparture() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device().apply { configured = true; restored = true }
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.signedIn && it.rows.size >= 2 && !it.loading }
                val row = home.rows.last { it.kind == "VIDEO" }
                assertEquals("1:08:03",row.durationText)
                val stale = home.items.single { it.action == "NET.SAVE_VIDEO" && it.target == row.key }
                d.click(home,"NET.RATE_VIDEO",row.key,"like")
                val liked = d.until { it.rows.any { card -> card.key == row.key && card.rating == "like" } }
                assertTrue(liked.rows.none { it.key != row.key && it.rating == "like" })
                d.click(liked,"NET.SAVE_VIDEO",row.key,"PL12345678901234")
                val saved = d.until { it.rows.any { card -> card.key == row.key && card.saved } }
                d.click(saved,"SELECT_ROOT","SETTINGS")
                d.until { it.context == "SETTINGS" }
                d.host.screen.activate(stale,"PL12345678901234",0.0)
                while (d.reports.isEmpty()) yield()
                assertEquals("Команда недоступна",d.reports.removeAt(0))
                assertEquals(listOf("NET.RATE_VIDEO","NET.SAVE_VIDEO"),d.writes)
            }
        } finally { d.shutdown(); Dispatchers.resetMain() }
    }

    @Test fun personalizedPagesSwitchAccountsAndRejectLateResponses() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device().apply { configured = true; restored = true }
        try {
            withTimeout(10000) {
                d.host.start()
                suspend fun pages(profile: String): ApplePage {
                    val home = d.until { it.context == "HOME" && it.signedIn &&
                        it.rows.firstOrNull()?.key == profile + "1000000002" && !it.loading }
                    d.click(home,"LOAD_MORE")
                    val next = d.until { it.context == "HOME" && it.rows.count { row -> row.kind == "VIDEO" } == 4 }
                    assertEquals(listOf("1000000002","1000000001","2000000002","2000000001").map { profile + it },
                        next.rows.filter { it.kind == "VIDEO" }.map { it.key })
                    assertEquals(0,d.reads.count { it == "$profile/uploads/more$profile" })
                    d.click(next,"OPEN_NOTIFICATIONS")
                    val news = d.until { it.context == "NOTIFICATIONS" && it.rows.firstOrNull()?.key == profile + "1000000001" }
                    assertTrue(news.items.any { it.action == "PLAY" })
                    d.click(news,"BACK")
                    d.click(d.until { it.context == "HOME" },"SELECT_ROOT","SUBSCRIPTIONS")
                    val sub = d.until { it.context == "SUBSCRIPTIONS" && !it.loading && it.rows.firstOrNull()?.key == profile + "1000000001" }
                    d.click(sub,"LOAD_MORE")
                    val more = d.until { it.context == "SUBSCRIPTIONS" && it.rows.size == 4 }
                    assertTrue(more.rows.all { it.key.startsWith(profile) })
                    assertEquals(1,d.reads.count { it == "$profile/uploads/more$profile" })
                    d.click(more,"SELECT_ROOT","SETTINGS")
                    return d.until { it.context == "SETTINGS" && it.items.any { i -> i.action == "NET.SIGN_IN" } }
                }
                val a = pages("A")
                d.pausedReads = true
                d.click(a,"NET.SIGN_IN")
                val pending = d.holds.receive()
                val again = d.until { it.accountEpoch > a.accountEpoch && it.items.any { i -> i.action == "NET.SIGN_IN" } }
                d.pausedReads = false
                d.profile = "B"
                d.click(again,"NET.SIGN_IN")
                val b = d.until { it.accountEpoch > again.accountEpoch && it.items.any { i -> i.action == "NET.SIGN_OUT" } }
                d.click(b,"SELECT_ROOT","HOME")
                val settings = pages("B")
                assertTrue(pending in d.cancelled)
                d.host.libraryReply(pending,200,"""{"items":[]}""")
                d.signInResult = AccountResult.CANCELLED
                d.click(settings,"NET.SIGN_IN")
                val old = settings.items.single { it.action == "NET.SIGN_IN" }
                val kept = d.until { it.accountState == "CHANNEL" &&
                    it.items.any { i -> i.action == "NET.SIGN_IN" && !i.sameCommand(old) } }
                assertEquals(b.accountEpoch,kept.accountEpoch)
                d.click(kept,"NET.SIGN_OUT")
                val gone = d.until { !it.signedIn && it.accountEpoch > b.accountEpoch }
                d.click(gone,"SELECT_ROOT","HOME")
                val guest = d.until { it.context == "HOME" && it.rows.any { row -> row.title == "Home only" } }
                assertTrue(guest.rows.none { it.key.startsWith("B1") || it.key.startsWith("B2") })
                assertTrue(d.writes.isEmpty())
                assertEquals(0,d.loads)
            }
        } finally { d.shutdown() }
    }

    @Test fun accountWritesRequirePublishedTargetsAndConfirmedReplies() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device()
        d.configured = true
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.upNext != null }
                d.click(home,"SELECT_ROOT","SETTINGS")
                d.click(d.until { it.items.any { i -> i.action == "NET.SIGN_IN" } },"NET.SIGN_IN")
                val user = d.until { it.signedIn && it.items.any { i -> i.action == "NET.SIGN_OUT" } }
                d.click(user,"SELECT_ROOT","SEARCH")
                d.click(d.until { it.context == "SEARCH" && it.items.any { i -> i.action == "QUERY" } },"QUERY",text="test")
                val results = d.until { it.context == "SEARCH" && it.rows.size == 2 }
                d.click(results,"PLAY","AAAAAAAAAAA")
                val (token,id) = d.presented.receive()
                d.host.receive(token,id,1,0.5,60.0,-1)
                val page = d.until { it.playing && it.items.any { i -> i.action == "NET.RATE_VIDEO" } }
                val rating = page.items.single { it.action == "NET.RATE_VIDEO" }
                d.host.screen.activate(rating,"like",0.0)
                val rated = d.until { it.rating == "like" }
                d.host.screen.activate(rated.items.single { it.action == "NET.SAVE_VIDEO" },"PL12345678901234",0.0)
                val saved = d.until { it.savedVideo }
                d.click(saved,"BACK")
                d.until { it.context == "SEARCH" }
                d.host.screen.activate(rating,"dislike",0.0)
                while (d.reports.isEmpty()) yield()
                assertEquals("Команда недоступна",d.reports.removeAt(0))
                assertEquals(listOf("NET.RATE_VIDEO","NET.SAVE_VIDEO"),d.writes)
            }
        } finally { d.shutdown() }
    }

    @Test fun accountActionsRevokeOldCommandsAndLeavePublicPlayerIdle() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device()
        d.configured = true
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.upNext != null }
                assertFalse(home.items.any { it.action == "NET.SIGN_IN" })
                d.click(home,"SELECT_ROOT","SETTINGS")
                val guest = d.until { it.items.any { i -> i.action == "NET.SIGN_IN" } }
                d.click(guest,"NET.SIGN_IN")
                val user = d.until { it.signedIn && it.items.any { i -> i.action == "NET.SIGN_OUT" } }
                val login = user.items.single { it.action == "NET.SIGN_IN" }
                assertFalse(login.sameCommand(guest.items.single { it.action == "NET.SIGN_IN" }))
                d.signInResult = AccountResult.CANCELLED
                d.click(user,"NET.SIGN_IN")
                val retained = d.until { it.signedIn && it.items.any { i -> i.action == "NET.SIGN_IN" && !i.sameCommand(login) } }
                d.click(retained,"NET.SIGN_OUT")
                d.until { !it.signedIn && it.accountState == "GUEST" && it.items.none { i -> i.action == "NET.SIGN_OUT" } }
                assertEquals(0,d.loads)
            }
        } finally { d.shutdown() }
    }

    @Test fun forbiddenSearchRecordsCacheDecisionAndResponseSizesWithoutBody() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val refusal = """{"error":{"message":"PRIVATE-RESPONSE-MARKER"}}"""
        val bytes = refusal.encodeToByteArray().size.toLong()
        val d = object : Device() {
            var cleared = true
            override fun fetch(ticket: Int, url: String, headers: Map<String,String>, body: String?) {
                if ("/v1/search?" in url) host.sessionResponse(ticket,403,refusal,-1,bytes,cleared)
                else super.fetch(ticket,url,headers,body)
            }
        }
        try {
            withTimeout(15000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.upNext != null }
                d.click(home,"SELECT_ROOT","SEARCH")
                val search = d.until { it.items.any { i -> i.action == "QUERY" } }
                var previous = 0L
                for (result in listOf(ResultKind.OK,ResultKind.SKIPPED)) {
                    d.cleared = result == ResultKind.OK
                    d.click(search,"QUERY",text="PRIVATE-QUERY-MARKER")
                    val state = d.traceUntil { (it.alert?.number ?: 0) > previous }
                    val failure = assertNotNull(state.alert)
                    previous = failure.number
                    assertEquals(Stage.POST,failure.stage)
                    assertEquals(403,failure.data.status)
                    assertNull(failure.data.declared)
                    assertEquals(bytes,failure.data.received)
                    val clear = state.current.events.single {
                        it.trace == failure.trace && it.module == "NET" && it.stage == Stage.CLEAR
                    }
                    assertEquals(result,clear.result)
                    assertEquals(failure.data,clear.data)
                    d.click(search,"SUPERVISOR.EXPORT",text=failure.errorId!!)
                    val files = d.traceUntil { it.archive != null && it.archive !== state.archive }.archive!!.unpack()
                    assertTrue(files.values.none { "PRIVATE-RESPONSE-MARKER" in it || "PRIVATE-QUERY-MARKER" in it })
                }
                assertEquals(2,d.reports.size)
                d.reports.clear()
            }
        } finally { d.shutdown() }
    }

    @Test fun transportAndPolicyErrorsCannotBecomeHttpResponses() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device()
        try {
            withTimeout(15000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.upNext != null }
                d.click(home,"SELECT_ROOT","SEARCH")
                val search = d.until { it.items.any { i -> i.action == "QUERY" } }
                var previous = 0L
                for (stage in listOf(Stage.POLICY,Stage.UTF8,Stage.TRANSPORT,Stage.POST)) {
                    d.failSearch = stage
                    d.click(search,"QUERY",text="PRIVATE-QUERY-MARKER")
                    val state = d.traceUntil { (it.alert?.number ?: 0) > previous }
                    val event = assertNotNull(state.alert)
                    previous = event.number
                    assertEquals(stage,event.stage)
                    when (stage) {
                        Stage.POST -> {
                            assertEquals(503,event.data.status)
                            assertEquals(0L,event.data.received)
                            assertEquals(BodyRead.COMPLETE,event.data.read)
                        }
                        Stage.UTF8 -> {
                            assertEquals(200,event.data.status)
                            assertEquals(3L,event.data.received)
                        }
                        Stage.TRANSPORT -> {
                            assertNull(event.data.status)
                            assertEquals(-1009,event.data.code)
                            assertEquals(-1,event.data.cause)
                        }
                        else -> assertNull(event.data.status)
                    }
                    assertTrue(state.current.events.any { it.trace == event.trace && it.action == "QUERY" })
                    d.click(search,"SUPERVISOR.EXPORT",text=event.errorId!!)
                    val files = d.traceUntil { it.archive != null && it.archive !== state.archive }.archive!!.unpack()
                    assertTrue(event.errorId in files.getValue("error.json"))
                    assertTrue(files.values.none { "PRIVATE-QUERY-MARKER" in it })
                }
                assertEquals(4,d.reports.size)
                d.reports.clear()
            }
        } finally { d.shutdown() }
    }

    @Test fun clearJournalKeepsEventsRecordedWhileEarlierSegmentsAreBeingDeleted() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val deleting = CompletableDeferred<Unit>()
        val resume = java.util.concurrent.CountDownLatch(1)
        val journalDisk = object : MemoryDisk() {
            override fun removeSegment(key:String):Boolean {
                deleting.complete(Unit)
                check(resume.await(10,java.util.concurrent.TimeUnit.SECONDS))
                return super.removeSegment(key)
            }
        }
        val d = object : Device() { override val diagnosticDisk = journalDisk }
        val newEvent = try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.upNext != null }
                d.click(home,"SELECT_ROOT","SETTINGS")
                val settings = d.until { it.lookup("SUPERVISOR.CLEAR",null) != null }
                val before = d.traceUntil { it.current.events.any { row -> row.action == "SELECT_ROOT" } }
                d.click(settings,"SUPERVISOR.CLEAR")
                deleting.await()
                d.click(settings,"SELECT_ROOT","HOME")
                val after = d.traceUntil { it.current.events.none { row -> row.stage == Stage.START } &&
                    it.current.events.any { row -> row.action == "SELECT_ROOT" && row.stage == Stage.ACTIVATE &&
                        row.result == ResultKind.OK } }
                val event = after.current.events.single { it.action == "SELECT_ROOT" && it.stage == Stage.ACTIVATE &&
                    it.result == ResultKind.OK }
                assertTrue(before.current.events.any { it.stage == Stage.START })
                assertTrue(event.number > before.current.events.last().number)
                resume.countDown()
                val complete = d.traceUntil { it.current.events.any { row -> row.action == "SUPERVISOR.CLEAR" &&
                    row.stage == Stage.ACTIVATE && row.result == ResultKind.OK } }
                assertTrue(complete.current.events.any { it.number == event.number })
                assertNull(complete.problem)
                assertEquals(0,d.loads)
                event.number
            }
        } finally {
            resume.countDown()
            d.shutdown()
        }
        val persisted = journalDisk.files.values.flatMap { it.lineSequence().filter(String::isNotBlank).toList() }
            .map { Json.parseToJsonElement(it).jsonObject }
        assertTrue(persisted.none { it["stage"].string() == "START" })
        assertEquals(1,persisted.count { it["sequence"].string() == newEvent.toString() })
    }

    @Test fun failedLogObserverResumesWithoutRecreatingTheHost() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = object : Device() {
            var first = true
            override fun diagnostics(state:TraceState) {
                if (first) {
                    first = false
                    throw IllegalStateException("Observer unavailable")
                }
                super.diagnostics(state)
            }
        }
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.upNext != null }
                d.host.foreground(false)
                d.host.foreground(true)
                d.click(home,"SELECT_ROOT","SETTINGS")
                d.until { it.context == "SETTINGS" }
                val state = d.traceUntil { it.current.events.any { row ->
                    row.action == "SELECT_ROOT" && row.stage == Stage.ACTIVATE && row.result == ResultKind.OK
                } }
                assertEquals(Stage.FAULT,state.alert?.stage)
                assertEquals(0,d.loads)
            }
        } finally { d.shutdown() }
    }

    @Test fun diagnosticsUsePublishedCommandsAndKeepPlaybackIdle() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device()
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.upNext != null }
                assertFalse(home.items.any { it.action == "SUPERVISOR.CLEAR" })
                d.click(home,"SELECT_ROOT","SETTINGS")
                val settings = d.until { it.context == "SETTINGS" }
                d.click(settings,"SUPERVISOR.DETAIL")
                val compact = d.until { it.items.any { item -> item.action == "SUPERVISOR.DETAIL" && !item.checked } }
                d.click(compact,"SUPERVISOR.EXPORT")
                val state = d.traceUntil { it.archive != null }
                val zip = state.archive!!.unpack()
                assertTrue("SELECT_ROOT" in zip.getValue("trace.jsonl"))
                assertFalse("fixture" in zip.getValue("trace.jsonl"))
                assertTrue(state.current.events.any { it.data.status == 200 && it.data.read == BodyRead.COMPLETE })
                d.click(compact,"SUPERVISOR.CLEAR")
                d.traceUntil { it.current.events.isEmpty() && it.archive == null }
                assertEquals(0,d.loads)
            }
        } finally { d.shutdown() }
    }

    @Test fun shortsSeedSurvivesTabChangeAndNeighbourIsAvailableBeforeFirstFrame() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device()
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.upNext?.key == "SSSSSSSSSSS" }
                assertEquals(0, d.loads)
                d.click(home, "SELECT_ROOT", "SHORTS")
                val (token, video) = d.presented.receive()
                assertEquals("SSSSSSSSSSS", video)
                d.until { it.shorts && it.upNext?.key == "TTTTTTTTTTT" && it.pendingKey == video }
                assertEquals(1, d.loads)
                d.host.receive(token, video, 1, 0.5, 20.0, -1)
                d.until { it.playingShort && it.activeKey == video && it.playing }
                assertEquals(1, d.loads)
                Unit
            }
        } finally {
            d.shutdown()
        }
    }

    @Test fun channelClipEnteredFromRootShortsKeepsItsOwnScreenAndReturnsToGrid() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device()
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.upNext != null }
                d.click(home, "SELECT_ROOT", "SHORTS")
                val (firstToken, first) = d.presented.receive()
                d.host.receive(firstToken, first, 1, 0.5, 20.0, -1)
                val root = d.until { it.playingShort && it.activeKey == first && it.items.any { i -> i.action == "OPEN_CHANNEL" } }
                d.click(root, "OPEN_CHANNEL", "UC1234567890123456789012")
                val channel = d.until { it.context.startsWith("CHANNEL:") && it.items.any { i -> i.action == "SELECT_SECTION" } }
                d.click(channel, "SELECT_SECTION", "shorts")
                val grid = d.until { it.context == channel.context && it.rows.firstOrNull()?.key == "VVVVVVVVVVV" &&
                    it.items.any { i -> i.action == "PLAY" } }
                assertFalse(grid.shorts)
                assertEquals(1, d.loads)
                d.click(grid, "PLAY", "VVVVVVVVVVV")
                val (token, id) = d.presented.receive()
                assertEquals("VVVVVVVVVVV", id)
                val pending = d.until { it.shorts && it.viewedKey == id && it.pendingKey == id }
                assertEquals(listOf(root.scopeKey, grid.scopeKey, pending.scopeKey), pending.pathKeys)
                assertFalse(pending.modal)
                assertTrue(pending.items.any { it.action == "SELECT_ROOT" && it.target == "SEARCH" })
                assertTrue(pending.items.any { it.action == "BACK" })
                d.host.receive(firstToken, first, 1, 1.0, 20.0, -1)
                d.host.receive(token, id, 1, 0.5, 20.0, -1)
                val playing = d.until { it.playingShort && it.activeKey == id && it.playing }
                assertEquals(id, playing.viewedKey)
                assertEquals(pending.scopeKey, playing.scopeKey)
                d.click(playing, "BACK")
                val back = d.until { it.scopeKey == grid.scopeKey && it.activeKey.isEmpty() && it.rows.firstOrNull()?.key == id }
                assertFalse(back.shorts)
                val other = back.items.first { it.action == "SELECT_SECTION" }
                d.click(back,"SELECT_SECTION",other.target)
                val another = d.until { it.context == channel.context && it.items.any { i -> i.action == "SELECT_SECTION" && i.target == "shorts" } }
                d.click(another,"SELECT_SECTION","shorts")
                d.until { it.context == channel.context && it.rows.firstOrNull()?.key == id && !it.loading }
                assertEquals(1,d.clipPages)
                assertEquals(2, d.loads)
                Unit
            }
        } finally { d.shutdown() }
    }

    @Test fun slowSubscriptionsPublishBeforeResponseAndCannotReopenTab() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device()
        try {
            withTimeout(10000) {
                d.host.start()
                val initial = d.until { it.atRoot && it.root == "HOME" && d.homes == 1 && !it.loading }
                d.click(initial, "SELECT_ROOT", "SUBSCRIPTIONS")
                val empty = d.until { it.context == "SUBSCRIPTIONS" && it.loading }
                assertEquals(0, empty.rows.size)
                d.click(empty, "SELECT_ROOT", "SEARCH")
                val search = d.until { it.context == "SEARCH" && !it.loading && it.items.any { i -> i.action == "QUERY" } }
                d.host.reply(checkNotNull(d.subscriptions), 200, """{"contents":{"richGridRenderer":{"contents":[
                    {"videoRenderer":{"videoId":"DDDDDDDDDDD","title":{"simpleText":"Subscription"}}}
                ]}}}""")
                d.click(search, "QUERY", text = "nature")
                val results = d.until { it.context == "SEARCH" && it.rows.size == 2 }
                assertEquals(search.scopeKey, results.scopeKey)
                assertEquals("First", results.rows.first().title)
            }
        } finally {
            d.shutdown()
        }
    }

    @Test fun firstSearchVideoConfirmsBeforeHomeRefreshAndPreservesWatch() = checkBrowse(false)
    @Test fun anonymousHomeShowsAllWatchCardsAfterConfirmation() = checkBrowse(true)

    private fun checkBrowse(anonymous: Boolean) = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device(anonymous)
        try {
            withTimeout(10000) {
                d.host.start()
                val initial = d.until { it.atRoot && it.root == "HOME" && d.homes == 1 && !it.loading }
                d.click(initial, "SELECT_ROOT", "SEARCH")
                val search = d.until { it.items.any { i -> i.action == "QUERY" } }
                d.click(search, "QUERY", text = "nature")
                val results = d.until { it.context == "SEARCH" && it.rows.size == 2 && it.items.any { i -> i.action == "PLAY" } }
                d.click(results, "PLAY", results.rows.first().key)
                val (token, video) = d.presented.receive()
                assertEquals("AAAAAAAAAAA", video)
                d.host.receive(token, video, 3, 0.0, 60.0, -1)
                assertEquals(1, d.homes)
                if (anonymous) {
                    val pending = d.until { it.context == "WATCH" && it.pendingKey == video && it.items.any { i -> i.action == "BACK" } }
                    assertEquals(true, pending.canMinimize)
                    d.click(pending, "BACK")
                    val mini = d.until { it.context == "SEARCH" && it.items.any { i -> i.action == "EXPAND" } }
                    assertEquals(2, mini.rows.size)
                    assertEquals(video, mini.pendingKey)
                    d.click(mini, "EXPAND")
                } else d.host.receive(token, video, 1, 0.5, 60.0, -1)
                val watch = d.until { it.context == "WATCH" && it.rows.firstOrNull()?.title == "Watch only" }
                assertEquals(listOf(results.scopeKey),watch.pathKeys)
                assertEquals(1,watch.depth)
                assertEquals("Description only",watch.current?.bodyText)
                assertFalse(watch.commentsOpen)
                val ready = if (watch.items.any { it.action == "OPEN_COMMENTS" }) watch
                    else d.until { it.context == "WATCH" && it.items.any { item -> item.action == "OPEN_COMMENTS" } }
                d.click(ready, "OPEN_COMMENTS")
                val list = d.until { it.commentsOpen && it.comments.isNotEmpty() }
                assertEquals(video, list.commentOwner)
                assertEquals(watch.pathKeys, list.pathKeys)
                assertEquals(watch.scopeKey,list.scopeKey)
                assertEquals("A real comment",list.comments.single().bodyText)
                assertEquals("Description only",list.current?.bodyText)
                assertEquals(video, list.viewedKey)
                assertEquals("https://www.youtube.com/watch?v=$video", list.shareURL)
                if (anonymous) {
                    assertEquals("", list.activeKey)
                    assertEquals(video, list.pendingKey)
                    assertEquals(1, d.homes)
                    d.host.receive(token, video, 1, 0.5, 60.0, -1)
                }
                val playing = if (list.activeKey == video) list else d.until {
                    it.activeKey == video && it.commentsOpen && it.comments.isNotEmpty()
                }
                d.host.receive(token, video, 1, 2.0, 60.0, -1)
                while (d.positions.receive() != 2.0) { currentCoroutineContext().ensureActive() }
                assertEquals(2, d.homes)
                d.click(playing,"CLOSE_COMMENTS")
                val closed = d.until { !it.commentsOpen && it.context=="WATCH" && it.items.any { i -> i.action=="OPEN_COMMENTS" } }
                d.click(closed, "BACK")
                val back = d.until { it.atRoot && it.root == "SEARCH" && it.activeKey == video }
                d.click(back, "SELECT_ROOT", "HOME")
                if (anonymous) {
                    d.until { it.context == "HOME" && it.loading }
                    d.host.reply(checkNotNull(d.pendingHome), 200, """{"contents":{"feedNudgeRenderer":{}}}""")
                }
                val home = d.until { p -> p.atRoot && p.context == "HOME" && !p.loading &&
                    p.items.count { it.action == "PLAY" } == (if (anonymous) 2 else 1) + p.rows.count { it.kind == "SHORT" } &&
                    p.rows.any { it.kind == "VIDEO" } && !p.publicShelf }
                assertEquals(listOf("CCCCCCCCCCC","EEEEEEEEEEE"),watch.rows.map { it.key })
                assertEquals(anonymous,home.fromLastVideo)
                val ordinary = home.rows.filter { it.kind == "VIDEO" }
                assertEquals(0,home.rows.count { it.kind == "SHORT" })
                if (anonymous) assertEquals(watch.rows.map { it.key },ordinary.map { it.key })
                else assertEquals(listOf("Home only"),ordinary.map { it.title })
                assertEquals(video, home.activeKey)
                assertEquals(1, d.loads)
                assertEquals(2, d.homes)
            }
        } finally {
            d.shutdown()
        }
    }
}
