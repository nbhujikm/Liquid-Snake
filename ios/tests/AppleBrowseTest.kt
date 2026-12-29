package liquidsnake.ios

import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlin.test.*
import liquidsnake.*

@OptIn(ExperimentalCoroutinesApi::class)
class AppleBrowseTest {
    private class Device(val anonymous: Boolean = false) : AppleServices, AppleDisplay, WebSurface, Mount, AppleLogServices, AppleLogDisplay, AppleAccountServices, AppleWriteServices, AppleLibraryServices {
        var firstPage = "1"
        var channels = 0
        var inactive = 0
        var discover = false
        var noSubscriptions = false
        var disk = mutableMapOf<String,String>()
        var failMore = false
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
                        val day = id.drop(1).toInt().coerceAtMost(28).toString().padStart(2,'0')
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
                    """{"id":"$id","contentDetails":{"duration":"PT1H8M3S"},"snippet":{"channelId":"$creator","title":"$id","categoryId":"$index",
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
        val prepared = Channel<String>(Channel.UNLIMITED)
        val stagedAtStart = mutableListOf<String>()
        private var staged = ""
        override fun prepare(video: String, image: String) {
            staged = video
            if (video.isNotEmpty()) prepared.trySend(video)
        }
        var subscriptions: Int? = null
        var pendingHome: Int? = null
        var loads = 0
        var homes = 0
        val host = AppleHost(this, this, this, this)
        override fun display(page: ApplePage) { updates.trySend(page) }
        override fun progress(seconds: Double) { positions.trySend(seconds) }
        val reports = mutableListOf<String>()
        var failSearch: Stage? = null
        override fun report(message: String) { reports.add(message) }
        override fun attach(container: Any) {}
        override fun detach(container: Any) {}
        override fun present(token: Int, video: String, listId: String, index: Int, seconds: Double, paused: Boolean) {
            stagedAtStart.add(staged)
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
                discover && "/v1/next?" in url && ("LLLLLLLLLLL" in body || "A1000000002" in body) -> {
                    val suggested = if ("LLLLLLLLLLL" in body) "RRRRRRRRRRR" else "NNNNNNNNNNN"
                    """{"contents":{"twoColumnWatchNextResults":{"secondaryResults":{"secondaryResults":{"results":[
                        {"compactVideoRenderer":{"videoId":"$suggested","title":{"simpleText":"Related"},
                         "shortBylineText":{"runs":[{"text":"Other","navigationEndpoint":{"browseEndpoint":{"browseId":"$creator"}}}]}}},
                        {"reelItemRenderer":{"videoId":"XXXXXXXXXXX"}}
                    ]}}}}}"""
                }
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
                discover && "FEwhat_to_watch" in body -> """{"contents":{"richGridRenderer":{"contents":[
                    {"videoRenderer":{"videoId":"PPPPPPPPPPP","title":{"simpleText":"Live from outside"},
                     "ownerText":{"runs":[{"text":"Other","navigationEndpoint":{"browseEndpoint":{"browseId":"$creator"}}}]},
                     "badges":[{"metadataBadgeRenderer":{"style":"BADGE_STYLE_TYPE_LIVE_NOW"}}]}},
                    {"compactVideoRenderer":{"videoId":"RRRRRRRRRRR","title":{"simpleText":"Repeated"}}}
                ]}}}"""
                "FEwhat_to_watch" in body && ++homes > 1 && anonymous -> { pendingHome = ticket; return }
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
                d.host.receive(token,id,1,0.5,60.0,-1,0)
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

    @Test fun discoveryCombinesPublicAndRelatedWithoutPollutingSubscriptionScreens() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device().apply { configured = true; restored = true; discover = true }
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.signedIn && !it.loading && it.rows.isNotEmpty() }
                val ids = home.rows.map { it.key }
                assertTrue(ids.containsAll(listOf("PPPPPPPPPPP","RRRRRRRRRRR","NNNNNNNNNNN","A1000000002")))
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
                assertTrue(clips.rows.any { it.key == "XXXXXXXXXXX" })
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

    @Test fun sameProviderDataRotatesAfterRelaunchAndKeepsOtherAccountIndependent() = runBlocking {
        val store = mutableMapOf<String,String>()
        suspend fun launch(name:String):List<String> {
            Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
            val d = Device().apply { configured = true; restored = true; channels = 4; disk = store; profile = name }
            try {
                d.host.start()
                return withTimeout(10000) {
                    d.until { it.context == "HOME" && it.signedIn && !it.loading && it.rows.size == 4 }.rows.map { it.key }
                }
            } finally { d.shutdown() }
        }
        val first = launch("A")
        val again = launch("A")
        assertEquals(first.toSet(),again.toSet())
        assertTrue(first.first() != again.first())
        assertEquals(first,launch("B"))
    }

    @Test fun inactiveCreatorsAndSecondSubscriptionPageDoNotTrapRotation() = runBlocking {
        suspend fun firstKeys(count:Int,skip:Int,empty:Int):Set<Int> {
            Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
            val d = Device().apply {
                configured = true; restored = true; channels = count; inactive = empty
                disk["A/liquid-snake.NET.options"] = skip.toString()
            }
            try {
                d.host.start()
                val home = withTimeout(10000) {
                    d.until { it.context == "HOME" && it.signedIn && !it.loading && it.rows.isNotEmpty() }
                }
                if (skip == 50) assertTrue("A/subscriptions/page-two" in d.reads)
                return home.rows.map { it.key.drop(1).toInt() }.toSet()
            } finally { d.shutdown() }
        }
        assertEquals((6..10).toSet(),firstKeys(12,0,5))
        assertEquals((51..55).toSet(),firstKeys(60,50,0))
    }

    @Test fun unchangedUploadsRotateAcrossRefreshesAndInboxFindsOtherCreators() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device().apply { configured = true; restored = true; channels = 12 }
        try {
            withTimeout(10000) {
                d.host.start()
                var home = d.until { it.context == "HOME" && it.signedIn && !it.loading && it.rows.size == 5 }
                val original = home.rows.map { it.key }
                d.click(home,"OPEN_NOTIFICATIONS")
                d.until { it.context == "NOTIFICATIONS" && it.loading }
                val news = d.until { it.context == "NOTIFICATIONS" && !it.loading }
                val inbox = news.rows.map { it.key }
                assertTrue(inbox.containsAll(original) && inbox.any { it !in original })
                assertEquals(inbox.distinct().sortedDescending(),inbox)
                d.click(news,"BACK")
                home = d.until { it.context == "HOME" && !it.loading }
                val batches = mutableListOf(original.toSet())
                repeat(2) {
                    d.click(home,"REFRESH")
                    d.until { it.context == "HOME" && it.loading }
                    home = d.until { it.context == "HOME" && !it.loading }
                    batches.add(home.rows.map { it.key }.toSet())
                }
                assertEquals(3,batches.distinct().size)
                assertEquals(12,batches.flatten().distinct().size)
                assertTrue(d.writes.isEmpty())
            }
        } finally { d.shutdown() }
    }

    @Test fun preparedRowsAppearBeforeRefreshResponse() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device().apply { configured = true; restored = true }
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.signedIn && it.rows.isNotEmpty() && !it.loading }
                while ("A/uploads/moreA" !in d.reads) yield()
                kotlinx.coroutines.delay(150)
                d.pausedReads = true
                d.click(home,"REFRESH")
                val ticket = d.holds.receive()
                d.until { it.loading && it.rows.firstOrNull()?.key == "A2000000002" }
                d.pausedReads = false
                d.libraryRequest(ticket,"subscriptions","","")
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
                assertTrue(d.writes.isEmpty())
            }
        } finally { d.shutdown() }
    }

    @Test fun notificationsRefreshOnEntryAndResume() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device().apply { configured = true; restored = true }
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.signedIn && it.rows.isNotEmpty() && !it.loading }
                d.firstPage = "3"
                d.click(home,"OPEN_NOTIFICATIONS")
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
                assertEquals(4,updated.rows.filter { it.kind == "VIDEO" }.distinctBy { it.key }.size)
                assertEquals(3,d.reads.count { it == "A/uploads/moreA" })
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
                    assertEquals(1,d.reads.count { it == "$profile/uploads/more$profile" })
                    d.click(next,"OPEN_NOTIFICATIONS")
                    val news = d.until { it.context == "NOTIFICATIONS" && it.rows.firstOrNull()?.key == profile + "1000000001" }
                    assertTrue(news.items.any { it.action == "PLAY" })
                    d.click(news,"BACK")
                    d.click(d.until { it.context == "HOME" },"SELECT_ROOT","SUBSCRIPTIONS")
                    val sub = d.until { it.context == "SUBSCRIPTIONS" && !it.loading && it.rows.firstOrNull()?.key == profile + "1000000001" }
                    d.click(sub,"LOAD_MORE")
                    val more = d.until { it.context == "SUBSCRIPTIONS" && it.rows.size == 4 }
                    assertTrue(more.rows.all { it.key.startsWith(profile) })
                    assertEquals(2,d.reads.count { it == "$profile/uploads/more$profile" })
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
                d.host.receive(token,id,1,0.5,60.0,-1,0)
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

    @Test fun shortsSeedSurvivesTabChangeAndNeighbourStagesBeforeFirstFrame() = runBlocking {
        Dispatchers.setMain(coroutineContext[kotlin.coroutines.ContinuationInterceptor] as CoroutineDispatcher)
        val d = Device()
        try {
            withTimeout(10000) {
                d.host.start()
                val home = d.until { it.context == "HOME" && it.upNext?.key == "SSSSSSSSSSS" }
                assertEquals("SSSSSSSSSSS", d.prepared.receive())
                assertEquals(0, d.loads)
                d.click(home, "SELECT_ROOT", "SHORTS")
                val (token, video) = d.presented.receive()
                assertEquals("SSSSSSSSSSS", video)
                assertEquals(listOf(video), d.stagedAtStart.toList())
                assertEquals("TTTTTTTTTTT", d.prepared.receive())
                assertEquals(1, d.loads)
                d.host.receive(token, video, 1, 0.5, 20.0, -1, 0)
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
                d.host.receive(firstToken, first, 1, 0.5, 20.0, -1, 0)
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
                d.host.receive(firstToken, first, 1, 1.0, 20.0, -1, 0)
                d.host.receive(token, id, 1, 0.5, 20.0, -1, 0)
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
                d.host.receive(token, video, 3, 0.0, 60.0, -1, 0)
                assertEquals(1, d.homes)
                if (anonymous) {
                    val pending = d.until { it.context == "WATCH" && it.pendingKey == video && it.items.any { i -> i.action == "BACK" } }
                    assertEquals(true, pending.canMinimize)
                    d.click(pending, "BACK")
                    val mini = d.until { it.context == "SEARCH" && it.items.any { i -> i.action == "EXPAND" } }
                    assertEquals(2, mini.rows.size)
                    assertEquals(video, mini.pendingKey)
                    d.click(mini, "EXPAND")
                } else d.host.receive(token, video, 1, 0.5, 60.0, -1, 0)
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
                    d.host.receive(token, video, 1, 0.5, 60.0, -1, 0)
                }
                val playing = if (list.activeKey == video) list else d.until {
                    it.activeKey == video && it.commentsOpen && it.comments.isNotEmpty()
                }
                d.host.receive(token, video, 1, 2.0, 60.0, -1, 0)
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
                    p.rows.any { it.kind == "VIDEO" } && p.publicShelf }
                assertEquals(listOf("CCCCCCCCCCC","EEEEEEEEEEE"),watch.rows.map { it.key })
                assertEquals(anonymous,home.fromLastVideo)
                val ordinary = home.rows.filter { it.kind == "VIDEO" }
                assertEquals(1,home.rows.count { it.kind == "SHORT" && it.key == "SSSSSSSSSSS" })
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
