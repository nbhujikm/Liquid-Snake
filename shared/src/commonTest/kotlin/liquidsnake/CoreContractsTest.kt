package liquidsnake

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class CoreContractsTest {
    @Test
    fun metadataReadsOnlyProviderVideoIdsInBatchesAndKeepsMissingRows() = runTest {
        val calls = mutableListOf<Pair<String,List<String>>>()
        val source = object : AccountAdapter, AccountReader {
            override suspend fun perform(action: AccountAction) = AccountReply(AccountResult.CHANNEL)
            override suspend fun library(operation: String, ids: String, token: String): HttpsReply {
                val group = ids.split(",")
                calls.add(operation to group)
                val items = when (operation) {
                    "ratings" -> ""
                    "videos" -> group.reversed().filterNot { it.endsWith("09") }.joinToString(",") {
                        """{"id":"$it","snippet":{"title":"title-$it","channelId":"A"}}"""
                    }
                    else -> error(operation)
                }
                return HttpsReply(200,"""{"items":[$items]}""")
            }
        }
        val account = Account(source) {}
        assertIs<Accepted>(account.run(AccountAction.SIGN_IN,null))
        val feed = AccountFeed(source,StandardTestDispatcher(testScheduler))
        val ids = (1..51).map { it.toString().padStart(11,'0') }
        val rows = ids.map { ContentRow(it,ContentKind.VIDEO) } + ContentRow(ids.first(),ContentKind.PLAYLIST)
        val result = feed.metadata(Page(rows),account) { true }
        assertEquals(ids.chunked(50).flatMap { listOf("videos" to it,"ratings" to it) },calls)
        assertEquals(rows.map { it.id },result.rows.map { it.id })
        assertEquals(rows.last(),result.rows.last())
        assertEquals(rows[8],result.rows[8])
        assertEquals("title-" + ids.last(),result.rows[50].title)
    }

    @Test
    fun shortsKeepProviderOrderDespiteLikedTopics() = runTest {
        val source = object : AccountAdapter, AccountReader {
            override suspend fun perform(action: AccountAction) = AccountReply(AccountResult.CHANNEL)
            override suspend fun library(operation: String, ids: String, token: String): HttpsReply {
                val rows = when (operation) {
                    "likes" -> """{"id":"LLLLLLLLLLL","snippet":{"title":"Like","channelId":"L","categoryId":"8"}}"""
                    "videos" -> """{"id":"AAAAAAAAAAA","snippet":{"title":"A","channelId":"A","categoryId":"2"}},
                        {"id":"BBBBBBBBBBB","snippet":{"title":"B","channelId":"B","categoryId":"8"}}"""
                    "ratings" -> ""
                    else -> error("An uploads list cannot supply the Shorts feed")
                }
                return HttpsReply(200,"""{"items":[$rows]}""")
            }
        }
        val feed = AccountFeed(source,StandardTestDispatcher(testScheduler))
        val account = Account(source) {}
        assertIs<Accepted>(account.run(AccountAction.SIGN_IN,null))
        account.include(setOf("A"),emptyMap())
        account.include(emptySet(),mapOf("BBBBBBBBBBB" to "like"))
        val clips = listOf("AAAAAAAAAAA","BBBBBBBBBBB").map { ContentRow(it,ContentKind.SHORT) }
        assertEquals(clips.map { it.id },feed.metadata(Page(clips),account) { true }.rows.map { it.id })
    }

    @Test
    fun shortsKeepProviderOrderAndContinuationAcrossAccounts() = runTest {
        val a = "UC" + "A".repeat(22)
        val b = "UC" + "B".repeat(22)
        val source = object : AccountAdapter, AccountReader {
            override suspend fun perform(action: AccountAction) = AccountReply(AccountResult.CHANNEL)
            override suspend fun library(operation: String, ids: String, token: String) =
                HttpsReply(200, """{"items":[]}""")
        }
        val feed = AccountFeed(source,StandardTestDispatcher(testScheduler))
        val account = Account(source) {}
        val context = RequestContext(ContextKind.SHORTS)
        val rows = listOf(ContentRow("AAAAAAAAAAA",ContentKind.SHORT,channelId=a),
            ContentRow("BBBBBBBBBBB",ContentKind.SHORT,channelId=b,occurrence=Occurrence(params="second")))
        val page = Page(rows,Cursor(context,"page2",Endpoint.REEL_SEQUENCE))
        assertIs<Accepted>(account.run(AccountAction.SIGN_IN,null))
        account.include(setOf(b),emptyMap())
        val first = feed.metadata(page,account) { true }
        assertEquals(rows,first.rows)
        assertEquals(page.continuation,first.continuation)
        assertIs<Accepted>(account.run(AccountAction.SIGN_IN,null))
        account.include(setOf(a),emptyMap())
        val second = feed.metadata(page,account) { true }
        assertEquals(rows,second.rows)
        val stale = runCatching { feed.metadata(page,account) { false } }.exceptionOrNull()
        assertIs<kotlinx.coroutines.CancellationException>(stale)
        assertEquals(setOf(a),account.snapshots.value.subscriptions)
        assertIs<Accepted>(account.run(AccountAction.SIGN_OUT,null))
        assertTrue(account.snapshots.value.subscriptions.isEmpty())
    }

    @Test
    fun onlyConfirmedWritesChangeCountsAndStaleReadsCannotRestoreRemovedSubscriptions() = runTest {
        val creator = "UC" + "C".repeat(22)
        val gate = CompletableDeferred<Unit>()
        var reply = AccountResult.CHANNEL
        var writes = 0
        val account = Account(object : AccountAdapter, AccountWriter {
            override val supportsWrites = true
            override suspend fun perform(action: AccountAction) = AccountReply(AccountResult.CHANNEL)
            override suspend fun write(request: AccountWrite, valid: () -> Boolean): AccountReply {
                writes++
                gate.await()
                return AccountReply(reply)
            }
        }) {}
        assertIs<Accepted>(account.run(AccountAction.SIGN_IN,null))
        suspend fun send(action: Action, input: String = "") =
            account.write(AccountWrite(action,video,creator,input)) { true }
        val first = async { send(subscribe) }
        runCurrent()
        assertIs<Rejected>(send(subscribe))
        assertEquals(1,writes)
        gate.complete(Unit)
        assertIs<Accepted>(first.await())
        assertIs<Rejected>(send(subscribe))
        assertIs<Accepted>(send(unsubscribe))
        account.include(setOf(creator),emptyMap())
        assertTrue(creator !in account.snapshots.value.subscriptions)
        assertIs<Accepted>(send(rateVideo,"like"))
        assertEquals(1,account.snapshots.value.likesDelta[video])
        reply = AccountResult.DENIED
        assertIs<Rejected>(send(rateVideo,"none"))
        assertEquals("like",account.snapshots.value.ratings[video])
        reply = AccountResult.CHANNEL
        assertIs<Accepted>(send(rateVideo,"none"))
        assertEquals(0,account.snapshots.value.likesDelta[video])
        assertIs<Accepted>(send(postComment,"demo"))
        assertEquals(1,account.snapshots.value.newComments[video])
    }

    @Test
    fun notificationsAreOneHomeChildAndBackRestoresTheVisitWithoutRequests() = runTest {
        val net = TestNetwork()
        val host = host(net, preload = true)
        try {
            val ui = host.app.ui
            runCurrent()
            val action = Action.OPEN_NOTIFICATIONS
            val home = ui.navigation.value.navigation.view
            val collection = assertNotNull(ui.collections.value.collection)
            val requests = net.requests
            val bell = command(ui, action)
            assertEquals(home.scope, bell.offer.binding?.scope)
            assertIs<Rejected>(ui.activate(bell, Input.Text("unexpected")))
            assertIs<Accepted>(ui.activate(bell))
            val child = ui.navigation.value.navigation
            assertEquals("NOTIFICATIONS", child.context)
            assertEquals(listOf(home, child.view), child.path)
            assertNull(child.modal)
            assertNull(find(ui, action))
            assertNull(find(ui, Action.LOAD_MORE))
            assertNull(ui.collections.value.collection)
            assertIs<Rejected>(ui.activate(bell))
            val back = command(ui, Action.BACK)
            assertIs<Accepted>(ui.activate(back))
            runCurrent()
            assertEquals(home, ui.navigation.value.navigation.view)
            assertEquals(collection.id, ui.collections.value.collection?.id)
            assertEquals(collection.rows, ui.collections.value.collection?.rows)
            assertIs<Rejected>(ui.activate(bell))
            assertIs<Accepted>(ui.activate(command(ui, action)))
            assertIs<Rejected>(ui.activate(back))
            open(ui, "HOME")
            assertTrue(ui.navigation.value.navigation.atRoot)
            assertNull(find(ui, Action.BACK))
            assertIs<Accepted>(ui.activate(command(ui, action)))
            open(ui, "SETTINGS")
            assertNull(find(ui, action))
            assertNull(find(ui, Action.BACK))
            runCurrent()
            assertEquals(requests, net.requests)
            assertTrue(host.player.loads.isEmpty())
        } finally { host.app.close() }
    }

    @Test
    fun notificationsStayOpenWhenThePendingHomeRequestCompletes() = runTest {
        val pending = CompletableDeferred<HttpsReply>()
        val net = TestNetwork().apply { home = pending }
        val host = host(net)
        try {
            val ui = host.app.ui
            runCurrent()
            assertEquals(1, net.homeRequests)
            assertIs<Accepted>(ui.activate(command(ui, Action.OPEN_NOTIFICATIONS)))
            val back = command(ui, Action.BACK)
            pending.complete(HttpsReply(200, """{"contents":{"richGridRenderer":{"contents":[
                {"videoRenderer":{"videoId":"$video"}}]}}}"""))
            runCurrent()
            assertEquals("NOTIFICATIONS", ui.navigation.value.navigation.context)
            assertNull(ui.collections.value.collection)
            assertSame(back, command(ui, Action.BACK))
            assertIs<Accepted>(ui.activate(back))
            assertEquals(listOf(video), ui.collections.value.collection?.rows?.map { it.id })
            assertEquals(1, net.homeRequests)
        } finally { host.app.close() }
    }

    @Test
    fun rootsAndQueryKeepCompatibleCommandsAndRevokeCommandsThatLeftTheScope() = runTest {
        val host = host()
        try {
            val ui = host.app.ui
            val settings = command(ui, Action.SELECT_ROOT, "SETTINGS")
            assertNull(find(ui, Action.BACK))
            open(ui, "SEARCH")
            assertSame(settings, command(ui, Action.SELECT_ROOT, "SETTINGS"))
            val old = command(ui, Action.QUERY)
            open(ui, "SETTINGS")
            assertNull(find(ui, Action.BACK))
            assertIs<Rejected>(ui.activate(old, Input.Text("nature")))
            open(ui, "SEARCH")
            assertIs<Rejected>(ui.activate(old, Input.Text("nature")))
            assertIs<Accepted>(ui.activate(command(ui, Action.QUERY), Input.Text("  nature  ")))
            assertEquals("nature", ui.query.value.query)
            assertEquals(listOf(video), ui.collections.value.collection?.rows?.map(ContentRow::id))
        } finally { host.app.close() }
    }

    @Test
    fun replacingQueryCancelsTheOldQueryAndMoreUsesTheConfirmedCursor() = runTest {
        val network = TestNetwork()
        val first = CompletableDeferred<HttpsReply>()
        network.oldQuery = first
        val host = host(network)
        try {
            val ui = host.app.ui
            open(ui, "SEARCH")
            val action = command(ui, Action.QUERY)
            val stale = async { ui.activate(action, Input.Text("old")) }
            runCurrent()
            assertEquals("old", ui.query.value.pending)
            assertIs<Accepted>(ui.activate(action, Input.Text("new")))
            first.complete(HttpsReply(200, searchResponse(short, "Old result")))
            assertIs<Rejected>(stale.await())
            assertEquals("new", ui.query.value.query)
            assertEquals(listOf(video), ui.collections.value.collection?.rows?.map(ContentRow::id))
            assertIs<Accepted>(ui.activate(command(ui, Action.LOAD_MORE)))
            assertEquals(listOf(video, other), ui.collections.value.collection?.rows?.map(ContentRow::id))
            assertNull(find(ui, Action.LOAD_MORE))
        } finally { host.app.close() }
    }

    @Test
    fun homeDiscussionAndInlinePreviewShareOnlyTheSelectedVideosPage() = runTest {
        for (action in listOf(Action.PLAY_COMMENTS,Action.PLAY)) {
            val net = TestNetwork().apply {
                home = CompletableDeferred(HttpsReply(200,"""{"contents":{"richGridRenderer":{"contents":[
                    {"videoRenderer":{"videoId":"$video","title":{"simpleText":"Nature"},"lengthText":{"simpleText":"1:47"}}}
                ]}}}"""))
                watch = CompletableDeferred(HttpsReply(200,ownerResponse().replace(short,video)))
            }
            val host = host(net)
            try {
                val ui = host.app.ui
                runCurrent()
                assertEquals("1:47",ui.collections.value.collection?.rows?.first()?.durationText)
                val launch = command(ui,action,video)
                assertIs<Accepted>(ui.activate(launch))
                runCurrent()
                assertEquals("First comment",ui.collections.value.commentPreview?.text)
                if (action == Action.PLAY) {
                    assertNull(ui.collections.value.comments)
                    val count = net.watchRequests
                    assertIs<Accepted>(ui.activate(command(ui,Action.OPEN_COMMENTS)))
                    runCurrent()
                    assertEquals(count,net.watchRequests)
                }
                assertEquals(video,ui.collections.value.comments?.request?.contentId)
                assertIs<Accepted>(ui.activate(command(ui,Action.CLOSE_COMMENTS)))
                assertIs<Accepted>(ui.activate(command(ui,Action.BACK)))
                runCurrent()
                assertNull(ui.collections.value.comments)
                assertNull(ui.collections.value.commentPreview)
                assertIs<Rejected>(ui.activate(launch))
            } finally { host.app.close() }
        }
    }

    @Test
    fun homeRefreshesDuringPlaybackWithoutWaitingForNavigation() = runTest {
        val network = TestNetwork()
        val host = host(network)
        try {
            val ui = host.app.ui
            runCurrent()
            val home = assertNotNull(ui.collections.value.collection)
            assertEquals(LoadState.READY, home.state)
            assertEquals(1, network.homeRequests)
            open(ui, "SEARCH")
            assertIs<Accepted>(ui.activate(command(ui, Action.QUERY), Input.Text("nature")))
            open(ui, "HOME")
            assertEquals(1, network.homeRequests)

            open(ui, "SEARCH")
            val refresh = CompletableDeferred<HttpsReply>()
            network.home = refresh
            assertIs<Accepted>(ui.activate(command(ui, Action.PLAY, video)))
            val playing = assertNotNull(ui.playback.value.active)
            assertEquals(video, playing.contentId)
            assertEquals(PlaybackState.PLAYING, playing.state)
            runCurrent()
            val watch = assertNotNull(ui.collections.value.collection)
            assertEquals(ContextKind.WATCH, watch.request.kind)
            assertEquals(listOf(other, river), watch.rows.map { it.id })
            val next = command(ui, Action.NEXT)
            assertEquals(2, network.homeRequests)

            // The same video can have different metadata in Browse and Watch.
            refresh.complete(HttpsReply(200, """{"contents":{"richGridRenderer":{"contents":[
                {"videoRenderer":{"videoId":"$other","title":{"simpleText":"Forest"},"shortBylineText":{"simpleText":"Nature"}}}
            ]}}}"""))
            runCurrent()
            assertEquals(watch, ui.collections.value.collection)
            assertSame(next, command(ui, Action.NEXT))
            assertIs<Accepted>(ui.activate(command(ui, Action.BACK)))
            open(ui, "HOME")
            assertEquals(home.id, ui.collections.value.collection?.id)
            assertEquals(listOf(other), ui.collections.value.collection?.rows?.map { it.id })
            assertEquals(2, network.homeRequests)
            assertEquals(playing.sessionId, ui.playback.value.active?.sessionId)
            assertEquals(PlaybackState.PLAYING, ui.playback.value.active?.state)
            assertEquals(1, host.player.loads.size)
            open(ui, "SETTINGS")
            open(ui, "HOME")
            assertEquals(2, network.homeRequests)

            assertIs<Accepted>(ui.activate(command(ui, Action.NEXT)))
            runCurrent()
            assertEquals(other, ui.playback.value.active?.contentId)
            assertEquals(PlaybackState.PLAYING, ui.playback.value.active?.state)
            assertEquals(ContextKind.HOME, ui.collections.value.collection?.request?.kind)
            assertEquals(LoadState.READY, ui.collections.value.collection?.state)
            assertEquals(3, network.homeRequests)
            assertEquals(listOf(video, other), host.player.loads.map { it.contentId })
        } finally { host.app.close() }
    }

    @Test
    fun emptyHomeUsesOnlyConfirmedWatchCardsAndRealHomeTakesPriority() = runTest {
        val network = TestNetwork()
        val watch = CompletableDeferred<HttpsReply>()
        network.watch = watch
        val host = host(network)
        try {
            val ui = host.app.ui
            runCurrent()
            assertTrue(assertNotNull(ui.collections.value.collection).rows.isEmpty())
            network.home = CompletableDeferred(HttpsReply(200, """{"contents":{"feedNudgeRenderer":{}}}"""))
            open(ui, "SEARCH")
            assertIs<Accepted>(ui.activate(command(ui, Action.QUERY), Input.Text("nature")))
            assertIs<Accepted>(ui.activate(command(ui, Action.PLAY, video)))
            assertIs<Accepted>(ui.activate(command(ui, Action.BACK)))
            open(ui, "HOME")
            runCurrent()
            assertTrue(assertNotNull(ui.collections.value.collection).rows.isEmpty())
            watch.complete(HttpsReply(200, """{"contents":{"twoColumnWatchNextResults":{
                "secondaryResults":{"secondaryResults":{"results":[
                    {"compactVideoRenderer":{"videoId":"$other"}},{"compactVideoRenderer":{"videoId":"$river"}}
                ]}}}}}"""))
            runCurrent()
            val fallback = assertNotNull(ui.collections.value.collection)
            assertTrue(fallback.fromLastVideo)
            assertEquals(listOf("all","videos","clips"),fallback.menus.single().sections.map { it.id })
            assertNotNull(find(ui,Action.SELECT_SECTION,"clips"))
            assertEquals(listOf(other, river), fallback.rows.map { it.id })
            assertIs<Accepted>(ui.activate(command(ui,Action.SELECT_SECTION,"clips")))
            assertTrue(ui.collections.value.collection!!.rows.isEmpty())
            assertIs<Accepted>(ui.activate(command(ui,Action.SELECT_SECTION,"all")))
            assertEquals(fallback.rows,ui.collections.value.collection!!.rows)
            assertNull(fallback.continuation)
            assertNull(fallback.error)
            assertNotNull(find(ui, Action.PLAY, river))
            network.home = CompletableDeferred(HttpsReply(200, """{"contents":{"richGridRenderer":{"contents":[
                {"videoRenderer":{"videoId":"$video"}},{"feedNudgeRenderer":{}}
            ]}}}"""))
            assertIs<Accepted>(ui.activate(command(ui, Action.RETRY)))
            runCurrent()
            val real = assertNotNull(ui.collections.value.collection)
            assertEquals(false, real.fromLastVideo)
            assertEquals(listOf(video), real.rows.map { it.id })
            assertEquals(listOf(video), host.player.loads.map { it.contentId })
        } finally { host.app.close() }
    }

    @Test
    fun homeContinuesPastTwentyWithOriginalEndpointAndStopsRepeatedCursor() = runTest {
        val rows = (1..20).joinToString { """{"videoRenderer":{"videoId":"clip${it.toString().padStart(7, '0')}"}}""" }
        val next = """{"continuationItemRenderer":{"continuationEndpoint":{"continuationCommand":{"token":"page21"}}}}"""
        for (fallback in listOf(false, true)) {
            val net = TestNetwork()
            val storage = TestStorage()
            storage.values["liquid-snake.FEED"] = video
            net.home = CompletableDeferred(HttpsReply(200, if (fallback) """{"contents":{"feedNudgeRenderer":{}}}"""
                else """{"contents":{"richGridRenderer":{"contents":[$rows,$next]}}}"""))
            net.watch = CompletableDeferred(HttpsReply(200, """{"contents":{"twoColumnWatchNextResults":{
                "secondaryResults":{"secondaryResults":{"results":[$rows,$next]}}}}}"""))
            val app = host(net, storage, remember = true)
            try {
                val ui = app.app.ui
                runCurrent()
                fun home() = assertNotNull(ui.collections.value.collection)
                assertEquals(20, home().rows.size)
                assertEquals(fallback, home().fromLastVideo)
                if (fallback) assertNull(home().continuation)
                val more = command(ui, Action.LOAD_MORE)
                net.page21 = HttpsReply(503, "")
                assertIs<Rejected>(ui.activate(more))
                assertEquals(20, home().rows.size)
                net.page21 = HttpsReply(200, """{"onResponseReceivedActions":[{"appendContinuationItemsAction":{
                    "continuationItems":[{"videoRenderer":{"videoId":"clip0000020"}},
                    {"videoRenderer":{"videoId":"$other"}},$next]}}]}""")
                assertIs<Accepted>(ui.activate(command(ui, Action.RETRY)))
                assertEquals(21, home().rows.size)
                assertEquals(other, home().rows.last().id)
                assertNotNull(find(ui, Action.PLAY, other))
                assertNull(home().continuation)
                assertIs<Rejected>(ui.activate(more))
                assertNotNull(find(ui, Action.LOAD_MORE))
                assertTrue(net.pageEndpoints.isNotEmpty())
                assertTrue(net.pageEndpoints.all { it == if (fallback) "next" else "browse" })
                assertTrue(app.player.loads.isEmpty())
            } finally { app.app.close() }
        }
    }

    @Test
    fun homeWithoutCursorUsesFreshBatchesAndSkipsDuplicateOnlyPages() = runTest {
        val net = TestNetwork()
        fun rows(start: Int) = (start until start + 20).joinToString {
            """{"compactVideoRenderer":{"videoId":"clip${it.toString().padStart(7, '0')}"}}"""
        }
        net.home = CompletableDeferred(HttpsReply(200, """{"contents":{"richGridRenderer":{"contents":[${rows(1)}]}}}"""))
        val host = host(net)
        try {
            runCurrent()
            val ui = host.app.ui
            val seeds = mutableSetOf<String>()
            net.recommend = { id ->
                check(seeds.add(id))
                val first = if (seeds.size == 1) 1 else (seeds.size - 1) * 20 + 1
                HttpsReply(200, """{"contents":{"twoColumnWatchNextResults":{
                    "secondaryResults":{"secondaryResults":{"results":[${rows(first)}]}}}}}""")
            }
            for (expected in listOf(40,60,80,100)) {
                assertIs<Accepted>(ui.activate(command(ui, Action.LOAD_MORE)))
                val home = assertNotNull(ui.collections.value.collection)
                assertEquals(expected, home.rows.size)
                assertEquals(expected, home.rows.distinctBy { it.id }.size)
                assertNull(home.continuation)
                assertEquals("HOME", ui.navigation.value.navigation.context)
            }
            assertEquals(5, seeds.size)
            assertTrue(host.player.loads.isEmpty())
        } finally { host.app.close() }
    }

    @Test
    fun coldStartRestoresOnlyConfirmedVideoAndNeverStartsPlayer() = runTest {
        val storage = TestStorage()
        val first = host(storage = storage, remember = true)
        try {
            val ui = first.app.ui
            open(ui, "SEARCH")
            assertIs<Accepted>(ui.activate(command(ui, Action.QUERY), Input.Text("nature")))
            assertNull(storage.values["liquid-snake.FEED"])
            assertIs<Accepted>(ui.activate(command(ui, Action.PLAY, video)))
            runCurrent()
        } finally { first.app.close() }
        assertEquals(video, storage.values["liquid-snake.FEED"])
        for (empty in listOf(true, false)) {
            val net = TestNetwork()
            if (empty) net.home = CompletableDeferred(HttpsReply(200, """{"contents":{"feedNudgeRenderer":{}}}"""))
            else net.home = CompletableDeferred(HttpsReply(200, """{"contents":{"richGridRenderer":{"contents":[
                {"videoRenderer":{"videoId":"$video"}}]}}}"""))
            val next = host(net, storage, remember = true)
            try {
                runCurrent()
                val ui = next.app.ui
                val home = assertNotNull(ui.collections.value.collection)
                assertEquals(empty, home.fromLastVideo)
                assertEquals(if (empty) listOf(other, river) else listOf(video), home.rows.map { it.id })
                assertNotNull(find(ui, Action.PLAY, home.rows.first().id))
                assertEquals(video,ui.collections.value.replay?.id)
                assertNotNull(find(ui,Action.PLAY,video))
                assertEquals(if (empty) 1 else 0, net.watchRequests)
                assertTrue(next.player.loads.isEmpty())
                assertNull(ui.playback.value.active)
            } finally { next.app.close() }
        }
    }

    @Test
    fun slowHomeNudgeDoesNotRejectNavigationWithAvailableRecommendations() = runTest {
        val network = TestNetwork()
        val host = host(network)
        try {
            val ui = host.app.ui
            runCurrent()
            val reply = CompletableDeferred<HttpsReply>()
            network.home = reply
            open(ui, "SEARCH")
            assertIs<Accepted>(ui.activate(command(ui, Action.QUERY), Input.Text("nature")))
            assertIs<Accepted>(ui.activate(command(ui, Action.PLAY, video)))
            runCurrent()
            assertIs<Accepted>(ui.activate(command(ui, Action.BACK)))
            val entering = async { ui.activate(command(ui, Action.SELECT_ROOT, "HOME")) }
            runCurrent()
            assertEquals("HOME", ui.navigation.value.navigation.context)
            assertTrue(!entering.isCompleted)
            reply.complete(HttpsReply(200, """{"contents":{"feedNudgeRenderer":{}}}"""))
            val result = entering.await()
            val home = assertNotNull(ui.collections.value.collection)
            assertTrue(home.fromLastVideo)
            assertEquals(listOf(other, river), home.rows.map { it.id })
            assertNull(home.error)
            assertIs<Accepted>(result)
        } finally { host.app.close() }
    }

    @Test
    fun coldStartKeepsHomeLoadingUntilSuggestionsResolve() = runTest {
        for (available in listOf(true, false)) {
            val storage = TestStorage().apply { values["liquid-snake.FEED"] = video }
            val response = CompletableDeferred<HttpsReply>()
            val net = TestNetwork().apply {
                home = CompletableDeferred(HttpsReply(200, """{"contents":{"feedNudgeRenderer":{}}}"""))
                watch = response
            }
            val host = host(net, storage, remember = true)
            try {
                runCurrent()
                val ui = host.app.ui
                assertEquals(1, net.watchRequests)
                val waiting = assertNotNull(ui.collections.value.collection)
                assertEquals(LoadState.LOADING, waiting.state)
                assertNull(waiting.error)
                assertNull(find(ui, Action.RETRY))
                val content = if (available) """{"compactVideoRenderer":{"videoId":"$river"}}""" else ""
                response.complete(HttpsReply(200, """{"contents":{"twoColumnWatchNextResults":{
                    "secondaryResults":{"secondaryResults":{"results":[$content]}}}}}"""))
                runCurrent()
                val done = assertNotNull(ui.collections.value.collection)
                assertEquals(available, done.fromLastVideo)
                assertEquals(if (available) LoadState.READY else LoadState.ERROR, done.state)
                assertEquals(!available, done.error != null)
                // Users can retry the actual HOME even when the fallback is available.
                assertNotNull(find(ui, Action.RETRY))
                assertTrue(host.player.loads.isEmpty())
            } finally { host.app.close() }
        }
    }

    @Test
    fun shortsWarmupReusesSingleSeedWithoutAutoplay() = runTest {
        for (early in listOf(false, true)) {
            val gate = CompletableDeferred<Unit>()
            val net = TestNetwork().apply { delayShorts = gate }
            val host = host(net, preload = true)
            try {
                val ui = host.app.ui
                runCurrent()
                assertEquals(1, net.seedRequests)
                if (!early) {
                    gate.complete(Unit)
                    runCurrent()
                    assertEquals(short, ui.collections.value.shortPreview?.id)
                }
                assertEquals("HOME", ui.navigation.value.navigation.context)
                assertTrue(host.player.loads.isEmpty())
                val entering = async { ui.activate(command(ui, Action.SELECT_ROOT, "SHORTS")) }
                runCurrent()
                if (early) gate.complete(Unit)
                assertIs<Accepted>(entering.await())
                runCurrent()
                assertEquals(1, net.seedRequests)
                assertEquals(listOf(short), host.player.loads.map { it.contentId })
                assertEquals(short, ui.playback.value.active?.contentId)
            } finally { host.app.close() }
        }
    }

    @Test
    fun shortsFromRootFeedsKeepNavigationAndCloseOnTabChange() = runTest {
        for (root in listOf("HOME", "SEARCH")) {
            val net = TestNetwork().apply {
                home = CompletableDeferred(HttpsReply(200, """{"contents":{"richGridRenderer":{"contents":[
                    {"reelItemRenderer":{"videoId":"$river"}}]}}}"""))
            }
            val host = host(net)
            try {
                val ui = host.app.ui
                runCurrent()
                if (root == "SEARCH") {
                    open(ui, root)
                    assertIs<Accepted>(ui.activate(command(ui, Action.QUERY), Input.Text("clips")))
                }
                assertIs<Accepted>(ui.activate(command(ui, Action.PLAY, river)))
                runCurrent()
                assertEquals("SHORT_VIEW", ui.navigation.value.navigation.context)
                assertEquals(river, ui.playback.value.active?.contentId)
                assertNotNull(find(ui, Action.SELECT_ROOT, "SHORTS"))
                assertIs<Accepted>(ui.activate(command(ui, Action.BACK)))
                runCurrent()
                assertEquals(root, ui.navigation.value.navigation.context)
                assertIs<Accepted>(ui.activate(command(ui, Action.PLAY, river)))
                open(ui, "SETTINGS")
                runCurrent()
                assertEquals("SETTINGS", ui.navigation.value.navigation.context)
                assertNull(ui.playback.value.active)
                assertNull(find(ui, Action.EXPAND))
            } finally { host.app.close() }
        }
    }

    @Test
    fun navigationChangesBeforeShortsResponse() = runTest {
        val net = TestNetwork()
        val gate = CompletableDeferred<Unit>()
        net.delayShorts = gate
        val host = host(net)
        try {
            val ui = host.app.ui
            runCurrent()
            val open = async { ui.activate(command(ui, Action.SELECT_ROOT, "SHORTS")) }
            runCurrent()
            assertEquals("SHORTS", ui.navigation.value.navigation.context)
            assertEquals(LoadState.LOADING, ui.collections.value.collection?.state)
            assertTrue(host.player.loads.isEmpty())
            assertTrue(!open.isCompleted)
            gate.complete(Unit)
            open.await()
        } finally { host.app.close() }
    }

    @Test
    fun bootstrapUsesSameFreshVisitorForHeaderAndBody() = runTest {
        val transport = object : NetworkTransport {
            override suspend fun request(url: String, headers: Map<String, String>, body: String?): HttpsReply {
                if (body == null) return HttpsReply(200, """{"INNERTUBE_API_KEY":"fixture","INNERTUBE_CLIENT_VERSION":"1",
                    "VISITOR_DATA":"older","INNERTUBE_CONTEXT":{"client":{"visitorData":"fresh"}}}""")
                assertEquals("fresh", headers["X-Goog-Visitor-Id"])
                assertTrue(""""visitorData":"fresh"""" in body)
                return HttpsReply(200, """{"contents":{"richGridRenderer":{"contents":[]}}}""")
            }
        }
        val net = Net(this, transport, StandardTestDispatcher(testScheduler))
        try { net.collection(RequestContext(ContextKind.HOME)) } finally { net.dispose() }
    }

    @Test
    fun homeSectionsNavigateWithoutReplacingSearch() = runTest {
        val net = TestNetwork()
        net.home = CompletableDeferred(HttpsReply(200, """{"contents":{"richGridRenderer":{
          "header":{"feedFilterChipBarRenderer":{"contents":[
            {"chipCloudChipRenderer":{"isSelected":true,"text":{"simpleText":"For you"}}},
            {"chipCloudChipRenderer":{"text":{"simpleText":"Space"},
            "navigationEndpoint":{"continuationCommand":{"token":"topicPage"}}}}]}},
          "contents":[{"videoRenderer":{"videoId":"$video"}}]}}}"""))
        val host = host(net)
        try {
            val ui = host.app.ui
            runCurrent()
            val home = assertNotNull(ui.collections.value.collection)
            assertEquals(listOf("For you","Space"),home.menus.single().sections.map { it.label })
            assertIs<Accepted>(ui.activate(command(ui,Action.SELECT_SECTION,"topic:Space")))
            runCurrent()
            assertEquals(listOf(river),ui.collections.value.collection?.rows?.map { it.id })
            val topic = ui.navigation.value.navigation.view
            val requests = net.requests
            assertIs<Accepted>(ui.activate(command(ui, Action.OPEN_NOTIFICATIONS)))
            assertIs<Accepted>(ui.activate(command(ui, Action.BACK)))
            assertEquals(topic, ui.navigation.value.navigation.view)
            assertEquals(listOf(river), ui.collections.value.collection?.rows?.map { it.id })
            assertEquals(requests, net.requests)
            assertIs<Accepted>(ui.activate(command(ui,Action.SELECT_SECTION,"all")))
            assertEquals(home.id,ui.collections.value.collection?.id)
            assertEquals("",ui.query.value.query)
            assertTrue(host.player.loads.isEmpty())
        } finally { host.app.close() }
    }

    @Test
    fun shortsExposeSelectedDetailsBeforePlayback() = runTest {
        val host = host(TestNetwork().apply { sequence = true })
        try {
            val ui = host.app.ui
            val gate = CompletableDeferred<Unit>()
            host.player.nextLoad = gate
            val opening = async { ui.activate(command(ui, Action.SELECT_ROOT, "SHORTS")) }
            runCurrent()
            assertEquals(short, ui.playback.value.pendingId)
            assertNull(ui.playback.value.active)
            assertEquals(0, ui.collections.value.shortsIndex)
            assertIs<Accepted>(ui.activate(command(ui, Action.OPEN_COMMENTS)))
            runCurrent()
            assertEquals(short, ui.collections.value.comments?.request?.contentId)
            assertEquals("First comment", ui.collections.value.comments?.rows?.single()?.text)
            gate.complete(Unit)
            assertIs<Accepted>(opening.await())
            assertEquals(short, ui.playback.value.active?.contentId)
            assertEquals(short, ui.collections.value.comments?.request?.contentId)
            val next = CompletableDeferred<Unit>()
            host.player.nextLoad = next
            val moving = async { ui.activate(command(ui, Action.NEXT)) }
            runCurrent()
            assertEquals(river, ui.playback.value.pendingId)
            assertEquals(1, ui.collections.value.shortsIndex)
            assertNull(ui.collections.value.comments)
            assertNull(find(ui, Action.OPEN_COMMENTS))
            next.complete(Unit)
            assertIs<Accepted>(moving.await())
        } finally { host.app.close() }
    }

    @Test
    fun skipPendingShortsInBothDirectionsAndIgnoreLateFrames() = runTest {
        val host = host(TestNetwork().apply { sequence = true })
        try {
            val ui = host.app.ui
            val first = CompletableDeferred<Unit>()
            host.player.nextLoad = first
            val opening = async { ui.activate(command(ui, Action.SELECT_ROOT, "SHORTS")) }
            runCurrent()
            assertEquals(short, ui.playback.value.pendingId)
            assertNull(find(ui, Action.PREVIOUS))
            val forward = command(ui, Action.NEXT)
            val second = CompletableDeferred<Unit>()
            host.player.nextLoad = second
            val skipping = async { ui.activate(forward) }
            runCurrent()
            assertEquals(river, ui.playback.value.pendingId)
            assertNull(ui.playback.value.active)
            assertEquals(1, ui.collections.value.shortsIndex)
            assertNull(find(ui, Action.NEXT))
            assertIs<Rejected>(ui.activate(forward))
            assertIs<Accepted>(ui.activate(command(ui, Action.PREVIOUS)))
            first.complete(Unit)
            second.complete(Unit)
            assertIs<Rejected>(opening.await())
            assertIs<Rejected>(skipping.await())
            assertEquals(listOf(short, river, short), host.player.loads.map { it.contentId })
            host.player.lateFrame(1)
            runCurrent()
            assertEquals(short, ui.playback.value.active?.contentId)
            assertEquals(0, ui.collections.value.shortsIndex)
            assertNull(ui.playback.value.pendingId)

            // With a confirmed predecessor, PREVIOUS still belongs to the pending clip.
            val third = CompletableDeferred<Unit>()
            host.player.nextLoad = third
            val pending = async { ui.activate(command(ui, Action.NEXT)) }
            runCurrent()
            assertEquals(river, ui.playback.value.pendingId)
            assertIs<Accepted>(ui.activate(command(ui, Action.PREVIOUS)))
            third.complete(Unit)
            assertIs<Rejected>(pending.await())
            assertEquals(short, ui.playback.value.active?.contentId)
        } finally { host.app.close() }
    }

    @Test
    fun shortPrefetchAndCommentsBelongToOneClip() = runTest {
        val net = TestNetwork()
        net.sequence = true
        val host = host(net)
        try {
            val ui = host.app.ui
            open(ui,"SHORTS")
            runCurrent()
            assertEquals(listOf(short,river),ui.collections.value.collection?.rows?.map { it.id })
            assertEquals(listOf(short),host.player.loads.map { it.contentId })
            val session = ui.playback.value.active?.sessionId
            val read = command(ui,Action.OPEN_COMMENTS)
            assertIs<Accepted>(ui.activate(read))
            runCurrent()
            assertEquals("First comment",ui.collections.value.comments?.rows?.single()?.text)
            assertEquals(session,ui.playback.value.active?.sessionId)
            assertIs<Accepted>(ui.activate(command(ui,Action.CLOSE_COMMENTS)))
            assertNull(ui.collections.value.comments)
            assertIs<Accepted>(ui.activate(command(ui,Action.NEXT)))
            runCurrent()
            assertEquals(river,ui.playback.value.active?.contentId)
            assertIs<Rejected>(ui.activate(read))
            assertNull(ui.collections.value.comments)
            assertNull(find(ui,Action.OPEN_COMMENTS))
        } finally { host.app.close() }
    }

    @Test
    fun descriptionDoesNotRequireComments() {
        val data = kotlinx.serialization.json.Json.parseToJsonElement("""{"contents":{"twoColumnWatchNextResults":{
            "results":{"results":{"contents":[{"videoSecondaryInfoRenderer":{"attributedDescription":{"content":"Full description"},
            "owner":{"videoOwnerRenderer":{"title":{"simpleText":"Author"}}}}}]}}}}}""")
        val page = normalize(data as kotlinx.serialization.json.JsonObject,
            RequestContext(ContextKind.WATCH,contentId=video), Endpoint.NEXT,false)
        assertEquals("Full description",page.current?.text)
        assertNull(page.comments)
    }

    @Test
    fun leavingShortsRevokesPendingAuthorLookup() = runTest {
        val network = TestNetwork()
        val delayed = CompletableDeferred<HttpsReply>()
        network.watch = delayed
        val host = host(network)
        try {
            val ui = host.app.ui
            open(ui, "SHORTS")
            runCurrent()
            assertEquals(short, ui.playback.value.active?.contentId)
            assertNull(find(ui, Action.OPEN_CHANNEL))
            open(ui, "SEARCH")
            delayed.complete(HttpsReply(200, ownerResponse()))
            runCurrent()
            assertNull(find(ui, Action.OPEN_CHANNEL))
            assertNull(ui.playback.value.active)
            network.watch = null
            open(ui, "SHORTS")
            runCurrent()
            assertNotNull(find(ui, Action.OPEN_CHANNEL, creator))
            val active = ui.playback.value.active
            val nav = ui.navigation.value.navigation
            assertNull(ui.collections.value.shortChannel)
            val info = command(ui, Action.CHANNEL_INFO, creator)
            assertIs<Accepted>(ui.activate(info))
            assertEquals("Channel description", ui.collections.value.shortChannel?.description)
            assertEquals(nav, ui.navigation.value.navigation)
            assertEquals(active, ui.playback.value.active)
            assertNull(find(ui, Action.CHANNEL_INFO, creator))
            open(ui, "SEARCH")
            assertNull(ui.collections.value.shortChannel)
            assertIs<Rejected>(ui.activate(info))
        } finally { host.app.close() }
    }

    @Test
    fun shortsReturnToLastConfirmedCardAndChannelDoesNotCreateMiniPlayer() = runTest {
        val host = host(TestNetwork().apply { sequence = true })
        try {
            val ui = host.app.ui
            open(ui,"SHORTS")
            runCurrent()
            val session = ui.playback.value.active?.sessionId
            assertIs<Accepted>(ui.activate(command(ui, Action.PAUSE)))
            assertIs<Accepted>(ui.activate(command(ui, Action.SEEK), Input.Position(12_000)))
            assertEquals("Short description", ui.collections.value.shortDescription)
            assertIs<Accepted>(ui.activate(command(ui,Action.OPEN_COMMENTS)))
            runCurrent()
            assertIs<Accepted>(ui.activate(command(ui,Action.OPEN_CHANNEL,commenter)))
            runCurrent()
            assertNull(ui.playback.value.active)
            assertNull(find(ui,Action.EXPAND))
            assertTrue(ui.navigation.value.navigation.context.startsWith("CHANNEL:"))
            assertIs<Accepted>(ui.activate(command(ui,Action.BACK)))
            runCurrent()
            assertEquals(short,ui.playback.value.active?.contentId)
            assertEquals(session, ui.playback.value.active?.sessionId)
            assertEquals(12_000L, host.player.snapshot()?.position)
            assertEquals(PlaybackState.PAUSED, host.player.snapshot()?.state)
            assertIs<Accepted>(ui.activate(command(ui,Action.NEXT)))
            runCurrent()
            open(ui,"SEARCH")
            open(ui,"SHORTS")
            runCurrent()
            assertEquals(river,ui.playback.value.active?.contentId)
            assertEquals(1,ui.collections.value.shortsIndex)
            assertEquals("",ui.collections.value.shortDescription)
        } finally { host.app.close() }
    }

    @Test
    fun playingShortResumesOnlyWhenReturningToTheSameRootVisit() = runTest {
        val host = host(TestNetwork().apply { sequence = true })
        try {
            val ui = host.app.ui
            open(ui, "SHORTS")
            runCurrent()
            val session = assertNotNull(ui.playback.value.active).sessionId
            assertIs<Accepted>(ui.activate(command(ui, Action.SEEK), Input.Position(7_000)))
            repeat(2) { visit ->
                assertIs<Accepted>(ui.activate(command(ui, Action.OPEN_COMMENTS)))
                runCurrent()
                assertIs<Accepted>(ui.activate(command(ui, Action.OPEN_CHANNEL, commenter)))
                runCurrent()
                assertNull(host.player.snapshot())
                if (visit == 0) {
                    assertIs<Accepted>(ui.activate(command(ui, Action.BACK)))
                    runCurrent()
                    assertEquals(session, ui.playback.value.active?.sessionId)
                    assertEquals(7_000L, host.player.snapshot()?.position)
                    assertEquals(PlaybackState.PLAYING, host.player.snapshot()?.state)
                } else {
                    val loads = host.player.loads.size
                    open(ui, "SEARCH")
                    runCurrent()
                    assertEquals(loads, host.player.loads.size)
                    assertNull(host.player.snapshot())
                    open(ui, "SHORTS")
                    runCurrent()
                    assertTrue(assertNotNull(ui.playback.value.active).sessionId != session)
                }
            }
        } finally { host.app.close() }
    }

    @Test
    fun openingChannelWhileFirstShortLoadsDoesNotRestorePreviousVideo() = runTest {
        val host = host(TestNetwork().apply { sequence = true })
        try {
            val ui = host.app.ui
            open(ui, "SEARCH")
            assertIs<Accepted>(ui.activate(command(ui, Action.QUERY), Input.Text("nature")))
            assertIs<Accepted>(ui.activate(command(ui, Action.PLAY, video)))
            assertIs<Accepted>(ui.activate(command(ui, Action.BACK)))
            val first = CompletableDeferred<Unit>()
            host.player.nextLoad = first
            val entering = async { ui.activate(command(ui, Action.SELECT_ROOT, "SHORTS")) }
            runCurrent()
            assertEquals(short, ui.playback.value.pendingId)
            assertEquals(video, ui.playback.value.active?.contentId)
            assertIs<Accepted>(ui.activate(command(ui, Action.OPEN_COMMENTS)))
            runCurrent()
            assertEquals(short, ui.collections.value.comments?.request?.contentId)
            assertIs<Accepted>(ui.activate(command(ui, Action.OPEN_CHANNEL, commenter)))
            first.complete(Unit)
            assertIs<Rejected>(entering.await())
            runCurrent()
            assertTrue(ui.navigation.value.navigation.context.startsWith("CHANNEL:"))
            assertNull(ui.playback.value.pendingId)
            assertNull(ui.playback.value.active)
            assertNull(find(ui, Action.EXPAND))
            assertIs<Accepted>(ui.activate(command(ui, Action.BACK)))
            runCurrent()
            assertEquals(short, ui.playback.value.active?.contentId)
            open(ui, "SEARCH")
            runCurrent()
            assertEquals(video, ui.playback.value.active?.contentId)
        } finally { host.app.close() }
    }

    @Test
    fun watchChannelReturnsToSearchAndKeepsVideoInMini() = runTest {
        val host = host()
        try {
            val ui = host.app.ui
            open(ui,"SEARCH")
            ui.activate(command(ui,Action.QUERY),Input.Text("nature"))
            ui.activate(command(ui,Action.PLAY,video))
            runCurrent()
            val session = ui.playback.value.active?.sessionId
            assertNotNull(session)
            assertIs<Accepted>(ui.activate(command(ui,Action.OPEN_CHANNEL,creator)))
            runCurrent()
            assertNotNull(find(ui, Action.EXPAND))
            assertIs<Accepted>(ui.activate(command(ui,Action.BACK)))
            assertEquals("SEARCH",ui.navigation.value.navigation.context)
            assertEquals(session,ui.playback.value.active?.sessionId)
        } finally { host.app.close() }
    }

    @Test
    fun watchShortKeepsTabsAndBackRestoresTheOriginalVideo() = runTest {
        val network = TestNetwork().apply {
            watch = CompletableDeferred(HttpsReply(200, """{"contents":{"twoColumnWatchNextResults":{
                "secondaryResults":{"secondaryResults":{"results":[{"reelItemRenderer":{"videoId":"$river"}}]}}}}}"""))
        }
        val host = host(network)
        try {
            val ui = host.app.ui
            open(ui, "SEARCH")
            assertIs<Accepted>(ui.activate(command(ui, Action.QUERY), Input.Text("nature")))
            assertIs<Accepted>(ui.activate(command(ui, Action.PLAY, video)))
            runCurrent()
            val original = assertNotNull(ui.playback.value.active)
            assertIs<Accepted>(ui.activate(command(ui, Action.PLAY, river)))
            runCurrent()
            assertEquals("SHORT_VIEW", ui.navigation.value.navigation.context)
            assertEquals(river, ui.playback.value.active?.contentId)
            assertNotNull(find(ui, Action.SELECT_ROOT, "SEARCH"))
            assertIs<Accepted>(ui.activate(command(ui, Action.BACK)))
            runCurrent()
            assertEquals("WATCH", ui.navigation.value.navigation.context)
            assertEquals(video, ui.playback.value.active?.contentId)
            assertEquals(original.sessionId, ui.playback.value.active?.sessionId)
            assertNull(find(ui, Action.SELECT_ROOT, "SEARCH"))
        } finally { host.app.close() }
    }

    @Test
    fun channelShortsBrowseBeforePlayingAndReturnToSameTab() = runTest {
        val host = host()
        try {
            val ui = host.app.ui
            open(ui, "SHORTS")
            runCurrent()
            val row = assertNotNull(ui.collections.value.collection).rows.single()
            assertEquals(short, ui.playback.value.active?.contentId)
            assertEquals("Author", row.channelName)
            assertEquals("https://yt3.ggpht.com/avatar", row.channelAvatar)
            assertIs<Accepted>(ui.activate(command(ui, Action.OPEN_CHANNEL, creator)))
            runCurrent()
            assertEquals(creator, ui.collections.value.collection?.channel?.id)
            assertNull(ui.playback.value.active)
            val loads = host.player.loads.size
            assertIs<Accepted>(ui.activate(command(ui, Action.SELECT_SECTION, "shorts")))
            runCurrent()
            val tab = assertNotNull(ui.collections.value.collection)
            assertEquals(listOf(other, river), tab.rows.map { it.id })
            assertNull(ui.collections.value.shortsIndex)
            assertNull(find(ui, Action.START_SHORTS))
            assertNull(ui.playback.value.active)
            assertNull(ui.playback.value.pendingId)
            assertEquals(loads, host.player.loads.size)
            assertIs<Accepted>(ui.activate(command(ui, Action.PLAY, river)))
            runCurrent()
            assertEquals(river, ui.playback.value.active?.contentId)
            assertEquals(creator, ui.collections.value.collection?.rows?.first()?.channelId)
            assertEquals(loads + 1, host.player.loads.size)
            assertEquals("SHORT_VIEW", ui.navigation.value.navigation.context)
            assertNull(ui.navigation.value.navigation.modal)
            assertNotNull(find(ui, Action.SELECT_ROOT, "SEARCH"))
            assertNotNull(find(ui, Action.BACK))
            val shortCollection = ui.collections.value.collection?.id
            assertIs<Accepted>(ui.activate(command(ui, Action.OPEN_CHANNEL, creator)))
            runCurrent()
            assertNull(ui.playback.value.active)
            assertNull(find(ui, Action.EXPAND))
            assertIs<Accepted>(ui.activate(command(ui, Action.BACK)))
            runCurrent()
            assertEquals("SHORT_VIEW", ui.navigation.value.navigation.context)
            assertEquals(shortCollection, ui.collections.value.collection?.id)
            assertEquals(river, ui.playback.value.active?.contentId)
            val afterReturn = host.player.loads.size
            assertIs<Accepted>(ui.activate(command(ui, Action.BACK)))
            runCurrent()
            assertEquals(tab.id, ui.collections.value.collection?.id)
            assertNull(ui.playback.value.active)
            assertEquals(afterReturn, host.player.loads.size)

            // A second clip may be loading when the user closes it or changes tabs.
            for (back in listOf(true, false)) {
                val gate = CompletableDeferred<Unit>()
                host.player.nextLoad = gate
                val opening = async { ui.activate(command(ui, Action.PLAY, river)) }
                runCurrent()
                assertEquals(river, ui.playback.value.pendingId)
                assertEquals("SHORT_VIEW", ui.navigation.value.navigation.context)
                val searchTab = command(ui, Action.SELECT_ROOT, "SEARCH")
                val exit = command(ui, Action.BACK)
                assertIs<Accepted>(ui.activate(if (back) exit else searchTab))
                gate.complete(Unit)
                assertIs<Rejected>(opening.await())
                runCurrent()
                assertNull(ui.playback.value.active)
                assertNull(ui.playback.value.pendingId)
                assertNull(find(ui, Action.EXPAND))
                if (back) assertEquals(tab.id, ui.collections.value.collection?.id)
                else assertEquals("SEARCH", ui.navigation.value.navigation.context)
            }
        } finally { host.app.close() }
    }

    @Test
    fun pendingVideoCanMinimizeExpandAndBeReplacedFromFeed() = runTest {
        val host = host()
        try {
            val ui = host.app.ui
            open(ui, "SEARCH")
            assertIs<Accepted>(ui.activate(command(ui, Action.QUERY), Input.Text("nature")))
            val gate = CompletableDeferred<Unit>()
            host.player.nextLoad = gate
            val first = async { ui.activate(command(ui, Action.PLAY, video)) }
            runCurrent()
            assertEquals(video, ui.playback.value.pendingId)
            assertIs<Accepted>(ui.activate(command(ui, Action.BACK)))
            assertEquals("SEARCH", ui.navigation.value.navigation.context)
            val expand = command(ui, Action.EXPAND)
            assertIs<Accepted>(ui.activate(expand))
            assertEquals(video, ui.collections.value.current?.id)
            assertNull(ui.playback.value.active)
            assertEquals(1, host.player.loads.size)
            assertIs<Accepted>(ui.activate(command(ui, Action.BACK)))
            assertIs<Accepted>(ui.activate(command(ui, Action.LOAD_MORE)))
            assertIs<Accepted>(ui.activate(command(ui, Action.PLAY, other)))
            gate.complete(Unit)
            assertTrue(assertIs<Rejected>(first.await()).cancelled)
            host.player.lateFrame(0)
            runCurrent()
            assertEquals(other, ui.playback.value.active?.contentId)
            assertEquals(other, ui.collections.value.current?.id)
            assertIs<Rejected>(ui.activate(expand))
        } finally { host.app.close() }
    }

    @Test
    fun playDoesNotWaitForWatchDataAndShortsRestoreThePausedVideo() = runTest {
        val network = TestNetwork()
        val watch = CompletableDeferred<HttpsReply>()
        network.watch = watch
        val host = host(network)
        try {
            val ui = host.app.ui
            open(ui, "SEARCH")
            assertIs<Accepted>(ui.activate(command(ui, Action.QUERY), Input.Text("nature")))
            val play = command(ui, Action.PLAY, video)
            assertEquals(Address.MEDIA, play.provider)
            assertEquals(listOf(Address.MEDIA), play.offer.recipients.map { it.target })
            assertIs<Accepted>(ui.activate(play))
            val original = assertNotNull(ui.playback.value.active)
            assertEquals(video, original.contentId)
            assertTrue(original.allowsOverlays)
            assertEquals(PlaybackState.PLAYING, ui.playback.value.active?.state)
            assertEquals(LoadState.LOADING, ui.collections.value.collection?.state)
            assertTrue(ui.navigation.value.commands.none { it.offer.group == Group.NAV_BAR })
            assertIs<Accepted>(ui.activate(command(ui, Action.PAUSE)))
            assertIs<Accepted>(ui.activate(command(ui, Action.SEEK), Input.Position(23_000)))
            assertIs<Accepted>(ui.activate(command(ui, Action.BACK)))
            open(ui, "SHORTS")
            val current = assertNotNull(ui.playback.value.active)
            assertEquals(short, current.contentId)
            assertEquals(PlayKind.SHORT, current.kind)
            assertEquals(false, current.allowsOverlays)
            assertTrue(original.sessionId != current.sessionId)
            assertEquals(ui.navigation.value.navigation.scope, current.scope)
            assertEquals(video, ui.playback.value.suspended?.contentId)
            val shortPause = command(ui, Action.PAUSE)
            assertEquals(current.sessionId, shortPause.offer.binding?.session)
            open(ui, "SEARCH")
            runCurrent()
            val restored = assertNotNull(ui.playback.value.active)
            assertEquals(video, restored.contentId)
            assertEquals(original.sessionId, restored.sessionId)
            assertEquals(original.containerId, restored.containerId)
            assertTrue(ui.navigation.value.commands.none { it === shortPause })
            assertEquals(original.sessionId, command(ui, Action.RESUME).offer.binding?.session)
            assertEquals(PlaybackState.PAUSED, restored.state)
            assertTrue(restored.allowsOverlays)
            assertEquals(23_000L, host.player.snapshot()?.position)
            assertEquals(listOf(video, short, video), host.player.loads.map { it.contentId })
            // On a slower connection the user can stop the next Short before its first frame.
            val gate = CompletableDeferred<Unit>()
            host.player.nextLoad = gate
            val entering = async { ui.activate(command(ui, Action.SELECT_ROOT, "SHORTS")) }
            runCurrent()
            assertEquals(short, ui.playback.value.pendingId)
            assertEquals(false, ui.playback.value.active?.allowsOverlays)
            assertIs<Accepted>(ui.activate(command(ui, Action.STOP)))
            gate.complete(Unit)
            assertIs<Rejected>(entering.await())
            runCurrent()
            assertNull(ui.playback.value.pendingId)
            assertEquals(original.sessionId, ui.playback.value.active?.sessionId)
            assertEquals(video, host.player.snapshot()?.contentId)
            assertEquals(PlaybackState.PAUSED, host.player.snapshot()?.state)
            assertEquals(23_000L, host.player.snapshot()?.position)
            open(ui, "SEARCH")
            val loadsBeforeExpand = host.player.loads.size
            assertIs<Accepted>(ui.activate(command(ui, Action.EXPAND)))
            assertEquals(loadsBeforeExpand, host.player.loads.size)
            assertIs<Accepted>(ui.activate(command(ui, Action.STOP)))
            assertNull(ui.playback.value.active)
            assertNull(host.player.snapshot())
            assertEquals("SEARCH", ui.navigation.value.navigation.context)
            assertEquals(listOf(video), ui.collections.value.collection?.rows?.map(ContentRow::id))
        } finally { host.app.close() }
    }

    @Test
    fun settingsPersistAcrossApplicationInstancesAndDisabledPipEndsVideoOnBack() = runTest {
        val storage = TestStorage()
        val first = host(storage = storage)
        try {
            val ui = first.app.ui
            open(ui, "SETTINGS")
            val pip = command(ui, Action.PIP_ENABLED)
            val autoplay = command(ui, Action.AUTOPLAY)
            assertEquals(Input.Toggle(true), ui.settings.value[pip])
            assertIs<Accepted>(ui.activate(pip, Input.Toggle(false)))
            assertEquals(Input.Toggle(false), ui.settings.value[pip])
            assertEquals(Input.Toggle(true), ui.settings.value[autoplay])
            assertIs<Accepted>(ui.activate(autoplay, Input.Toggle(false)))
            assertEquals(Input.Toggle(false), ui.settings.value[autoplay])
        } finally { first.app.close() }
        assertTrue(first.app.ui.navigation.value.commands.isEmpty())
        assertTrue("liquid-snake.MEDIA" in storage.values)
        val second = host(storage = storage)
        try {
            val ui = second.app.ui
            assertEquals(MediaConfig(pip = false, autoplay = false), ui.playback.value.config)
            open(ui, "SETTINGS")
            assertEquals(Input.Toggle(false), ui.settings.value[command(ui, Action.PIP_ENABLED)])
            assertEquals(Input.Toggle(false), ui.settings.value[command(ui, Action.AUTOPLAY)])
            open(ui, "SEARCH")
            assertIs<Accepted>(ui.activate(command(ui, Action.QUERY), Input.Text("nature")))
            assertIs<Accepted>(ui.activate(command(ui, Action.PLAY, video)))
            assertIs<Accepted>(ui.activate(command(ui, Action.BACK)))
            assertNull(ui.playback.value.active)
            assertNull(find(ui, Action.EXPAND))
        } finally { second.app.close() }
    }

    @Test fun nativeControlsRejectStaleRatesAndRespectSleepAndRepeat() = runTest {
        val host = host(controls = true)
        try {
            val ui = host.app.ui
            open(ui,"SETTINGS")
            assertIs<Accepted>(ui.activate(command(ui,autoShortAction), Input.Toggle(true)))
            assertTrue(ui.playback.value.config.autoShort)
            assertIs<Accepted>(ui.activate(command(ui,originalAudioAction), Input.Toggle(true)))
            assertTrue(ui.playback.value.config.originalAudio)
            assertTrue(ui.playback.value.config.autoShort)
            open(ui,"SEARCH")
            assertIs<Accepted>(ui.activate(command(ui,Action.QUERY),Input.Text("nature")))
            assertIs<Accepted>(ui.activate(command(ui,Action.PLAY,video)))
            runCurrent()
            val rate = command(ui,rateAction)
            assertIs<Rejected>(ui.activate(rate,Input.Text("3.0")))
            assertIs<Accepted>(ui.activate(rate,Input.Text("1.5")))
            assertEquals(1.5,ui.playback.value.menu.rate)
            assertIs<Accepted>(ui.activate(command(ui,repeatAction)))
            repeat(2) {
                host.player.end()
                runCurrent()
                assertEquals(PlaybackState.PLAYING,ui.playback.value.active?.state)
                assertEquals(1,host.player.loads.size)
            }
            assertIs<Accepted>(ui.activate(command(ui,sleepAction),Input.Text("-1")))
            host.player.end()
            runCurrent()
            assertEquals(PlaybackState.ENDED,ui.playback.value.active?.state)
            assertEquals(0,ui.playback.value.sleep)
            assertIs<Accepted>(ui.activate(command(ui,Action.RESUME)))
            assertIs<Accepted>(ui.activate(command(ui,sleepAction),Input.Text("1")))
            testScheduler.advanceTimeBy(60001)
            assertEquals(PlaybackState.PAUSED,ui.playback.value.active?.state)
            assertIs<Accepted>(ui.activate(command(ui,Action.STOP)))
            assertIs<Rejected>(ui.activate(rate,Input.Text("1.0")))
        } finally { host.app.close() }
    }

    @Test fun systemPipAndBackgroundModesAreSessionBoundAndPersisted() = runTest {
        val storage = TestStorage()
        storage.values["liquid-snake.MEDIA"] = "false,true"
        for ((mode, inPip, playing) in listOf(
            Triple("PIP",true,true), Triple("PIP",false,false),
            Triple("PAUSE",true,false), Triple("AUDIO",false,true)
        )) {
            val host = host(storage = storage, systemPip = true)
            try {
                val ui = host.app.ui
                open(ui, "SETTINGS")
                val setting = command(ui, backgroundModeAction)
                assertEquals(Input.Toggle(false), ui.settings.value[command(ui, Action.PIP_ENABLED)])
                assertIs<Rejected>(ui.activate(setting, Input.Text("unknown")))
                assertIs<Accepted>(ui.activate(setting, Input.Text(mode)))
                assertEquals(Input.Text(mode), ui.settings.value[setting])
                open(ui, "SEARCH")
                assertIs<Accepted>(ui.activate(command(ui, Action.QUERY), Input.Text("nature")))
                host.player.capabilities = PlayerCapabilities(true, false, background = true)
                assertIs<Accepted>(ui.activate(command(ui, Action.PLAY, video)))
                runCurrent()
                val pip = command(ui, systemPipAction)
                if (inPip) assertIs<Accepted>(ui.activate(pip))
                host.lifecycle(false)
                runCurrent()
                assertIs<Rejected>(ui.activate(pip))
                assertEquals(playing, host.player.snapshot()?.state == PlaybackState.PLAYING)
            } finally { host.app.close() }
            val reopened = host(storage = storage, systemPip = true)
            try { assertEquals(mode, reopened.app.ui.playback.value.config.backgroundMode.name) }
            finally { reopened.app.close() }
        }
    }

    @Test fun backgroundCanContinueOneSessionWithoutLaunchingAnotherSource() = runTest {
        val host = host()
        try {
            val ui = host.app.ui
            open(ui, "SEARCH")
            assertIs<Accepted>(ui.activate(command(ui, Action.QUERY), Input.Text("nature")))
            host.player.capabilities = PlayerCapabilities(true, false, background = true)
            assertIs<Accepted>(ui.activate(command(ui, Action.PLAY, video)))
            runCurrent()
            val id = assertNotNull(ui.playback.value.active).sessionId
            assertTrue(ui.playback.value.backgroundPlayback)
            host.lifecycle(false)
            runCurrent()
            assertEquals(PlaybackState.PLAYING, host.player.snapshot()?.state)
            assertIs<Accepted>(ui.activate(command(ui, Action.PAUSE)))
            assertIs<Accepted>(ui.activate(command(ui, Action.RESUME)))
            assertEquals(id, ui.playback.value.active?.sessionId)
            host.player.end()
            testScheduler.advanceUntilIdle()
            assertEquals(listOf(video), host.player.loads.map { it.contentId })
            host.lifecycle(true)
            runCurrent()
            host.player.capabilities = PlayerCapabilities(true, false)
            assertIs<Accepted>(ui.activate(command(ui, Action.NEXT)))
            assertEquals(other, ui.playback.value.active?.contentId)
            assertEquals(false, ui.playback.value.backgroundPlayback)
            host.lifecycle(false)
            runCurrent()
            assertEquals(PlaybackState.PAUSED, host.player.snapshot()?.state)
            assertNull(find(ui, Action.RESUME))
        } finally { host.app.close() }
    }

    private suspend fun TestScope.host(network: TestNetwork = TestNetwork(), storage: TestStorage = TestStorage(), remember: Boolean = false, preload: Boolean = false, systemPip: Boolean = false, controls: Boolean = false): Host {
        val player = TestPlayer(systemPip, controls)
        lateinit var visibility: (Boolean) -> Unit
        val dispatcher = StandardTestDispatcher(testScheduler)
        val app = Application.create(dispatcher, storage, network, player,
            object : LifecycleSource {
                override fun subscribe(listener: (Boolean) -> Unit): () -> Unit {
                    visibility = listener
                    listener(true)
                    return {}
                }
            }, parsingDispatcher = dispatcher, rememberLastVideo = remember, preloadShorts = preload)
        return Host(app, player, visibility)
    }

    private suspend fun open(ui: Ui, root: String) {
        assertIs<Accepted>(ui.activate(command(ui, Action.SELECT_ROOT, root)))
    }

    private fun command(ui: Ui, action: Action, contentId: String? = null) =
        assertNotNull(find(ui, action, contentId), "$action $contentId")

    private fun find(ui: Ui, action: Action, contentId: String? = null) =
        ui.navigation.value.commands.find { it.offer.action == action && (contentId == null || it.offer.contentId == contentId) }

    private data class Host(val app: Application, val player: TestPlayer, val lifecycle: (Boolean) -> Unit)

    private class TestStorage : Storage {
        val values = mutableMapOf<String, String>()
        override suspend fun read(key: String) = values[key]
        override suspend fun write(key: String, value: String) { values[key] = value }
    }

    private class TestNetwork : NetworkTransport {
        var requests = 0
        var recommend: ((String) -> HttpsReply)? = null
        var page21: HttpsReply? = null
        val pageEndpoints = mutableListOf<String>()
        var sequence = false
        var homeRequests = 0
        var watchRequests = 0
        var seedRequests = 0
        var delayShorts: CompletableDeferred<Unit>? = null
        var home: CompletableDeferred<HttpsReply>? = null
        var oldQuery: CompletableDeferred<HttpsReply>? = null
        var watch: CompletableDeferred<HttpsReply>? = null

        override suspend fun request(url: String, headers: Map<String, String>, body: String?): HttpsReply {
            requests++
            if ("/navigation/resolve_url?" in url) {
                seedRequests++
                delayShorts?.await()
            }
            if (body?.contains("page21") == true) {
                pageEndpoints += url.substringAfter("/v1/").substringBefore('?')
                return requireNotNull(page21)
            }
            if ("/v1/next?" in url) {
                watchRequests++
                recommend?.let { return it(requireNotNull(Regex("clip[0-9]{7}").find(body.orEmpty())).value) }
            }
            if ("/v1/browse?" in url && body?.contains("FEwhat_to_watch") == true) {
                homeRequests++
                home?.let { return it.await() }
            }
            val json = when {
                body == null -> """{"INNERTUBE_API_KEY":"fixture","INNERTUBE_CLIENT_VERSION":"1"}"""
                "/v1/search?" in url -> when {
                    """"query":"clips"""" in body -> """{"contents":{"twoColumnSearchResultsRenderer":{"primaryContents":{
                        "sectionListRenderer":{"contents":[{"reelItemRenderer":{"videoId":"$river"}}]}}}}}"""
                    """"query":"old"""" in body -> return requireNotNull(oldQuery).await()
                    """"continuation":"next"""" in body -> """{"onResponseReceivedCommands":[{"appendContinuationItemsAction":
                        {"continuationItems":[{"videoRenderer":{"videoId":"$video"}},{"videoRenderer":{"videoId":"$other"}}]}}]}"""
                    else -> searchResponse(video, "Nature", "next")
                }
                "/v1/browse?" in url && "topicPage" in body -> """{"onResponseReceivedActions":[
                    {"reloadContinuationItemsCommand":{"continuationItems":[{"videoRenderer":{"videoId":"$river"}}]}}]}"""
                "/v1/next?" in url && "thread123" in body -> """{"continuationContents":{"itemSectionContinuation":{
                    "contents":[{"commentRenderer":{"commentId":"m1","authorEndpoint":{"browseEndpoint":{"browseId":"$commenter"}},"authorText":{"simpleText":"A"},
                    "contentText":{"simpleText":"First comment"}}}]}}}"""
                "/v1/next?" in url && watch != null -> return requireNotNull(watch).await()
                "/v1/next?" in url && short in body -> ownerResponse()
                "/v1/browse?" in url && creator in body && "clips" in body -> """{"contents":{"richGridRenderer":{"contents":[
                    {"reelItemRenderer":{"videoId":"$other"}},{"reelItemRenderer":{"videoId":"$river"}}
                ]}}}"""
                "/v1/browse?" in url && creator in body -> """{"metadata":{"channelMetadataRenderer":{
                    "externalId":"$creator","title":"Author","description":"Channel description","avatar":{"thumbnails":[{"url":"//yt3.ggpht.com/avatar"}]}}},
                    "contents":{"twoColumnBrowseResultsRenderer":{"tabs":[
                        {"tabRenderer":{"title":"Home","selected":true,"endpoint":{"browseEndpoint":{"browseId":"$creator"}},
                            "content":{"richGridRenderer":{"contents":[]}}}},
                        {"tabRenderer":{"title":"Shorts","endpoint":{"browseEndpoint":{"browseId":"$creator","params":"clips"},
                            "commandMetadata":{"webCommandMetadata":{"url":"/@author/shorts"}}}}}
                    ]}}}"""
                "/v1/next?" in url && video in body -> """{"contents":{"twoColumnWatchNextResults":{
                    "results":{"results":{"contents":[{"videoSecondaryInfoRenderer":{"owner":{"videoOwnerRenderer":{
                        "navigationEndpoint":{"browseEndpoint":{"browseId":"$creator"}},"title":{"simpleText":"Author"}
                    }}}}] }},
                    "autoplay":{"autoplay":{"sets":[{"autoplayVideo":{"watchEndpoint":{"videoId":"$other"}}}]}},
                    "secondaryResults":{"secondaryResults":{"results":[
                        {"compactVideoRenderer":{"videoId":"$other","title":{"simpleText":"Forest"}}},
                        {"compactVideoRenderer":{"videoId":"$river","title":{"simpleText":"River"}}}
                    ]}}}}}"""
                "/v1/next?" in url -> """{"contents":{"twoColumnWatchNextResults":{"secondaryResults":{"secondaryResults":{"results":[]}}}}}"""
                "/navigation/resolve_url?" in url && river in body -> """{"endpoint":{"reelWatchEndpoint":{"sequenceParams":"seq"}}}"""
                "/reel/reel_item_watch?" in url && sequence -> """{"replacementEndpoint":{"reelWatchEndpoint":{"videoId":"$short"}},
                    "sequenceContinuation":"nextReel","playerResponse":{"videoDetails":{"videoId":"$short"}}}"""
                "/reel/reel_watch_sequence?" in url && sequence -> """{"entries":[{"command":{"reelWatchEndpoint":{"videoId":"$river"}}}]}"""
                "/reel/reel_watch_sequence?" in url -> """{"entries":[]}"""
                "/navigation/resolve_url?" in url -> """{"endpoint":{"reelWatchEndpoint":{"params":"seed"}}}"""
                "/reel/reel_item_watch?" in url -> """{"replacementEndpoint":{"reelWatchEndpoint":{"videoId":"$short"}},
                    "playerResponse":{"videoDetails":{"title":"Short","videoId":"$short"}}}"""
                else -> """{"contents":{"richGridRenderer":{"contents":[]}}}"""
            }
            return HttpsReply(200, json)
        }
    }

    private class TestPlayer(override val supportsSystemPip: Boolean = false,
                             override val available: Boolean = false) : PlayerAdapter, PlayerControls {
        override var menu = PlayerMenu()
        override fun setMode(mode: BackgroundMode) = Unit
        override fun applyPlayback(action: String, value: String): Boolean {
            if (action != "RATE") return false
            menu = menu.copy(rate = value.toDouble())
            return true
        }
        override var systemPipActive = false
        override fun requestSystemPip(): Boolean {
            systemPipActive = true
            return true
        }
        val loads = mutableListOf<PlayerRequest>()
        var nextLoad: CompletableDeferred<Unit>? = null
        private var listener: ((PlayerFrame) -> Unit)? = null
        private var frame: PlayerFrame? = null
        override var capabilities = PlayerCapabilities(video = true, playlist = false)
        override val canStartInBackground = false
        fun lateFrame(index: Int) {
            val request = loads[index]
            listener?.invoke(PlayerFrame(request.generation, request.contentId, PlaybackState.PLAYING, 0, 60_000))
        }
        fun end() {
            val current = checkNotNull(frame)
            frame = current.copy(state = PlaybackState.ENDED, position = current.duration).also { listener?.invoke(it) }
        }
        override fun observe(listener: (PlayerFrame) -> Unit): () -> Unit {
            this.listener = listener
            return { this.listener = null }
        }
        override fun snapshot() = frame
        override suspend fun load(request: PlayerRequest): PlayerFrame {
            stop()
            loads += request
            val wait = nextLoad
            nextLoad = null
            wait?.await()
            return PlayerFrame(request.generation, request.contentId,
                if (request.paused) PlaybackState.PAUSED else PlaybackState.PLAYING,
                request.position, 60_000, allowsOverlays = request.contentId == video)
                .also { frame = it; listener?.invoke(it) }
        }
        override fun cancelLoad(generation: Long) {
            if (frame?.generation == generation) stop()
        }
        override fun pause() { frame?.copy(state = PlaybackState.PAUSED)?.also { frame = it; listener?.invoke(it) } }
        override fun resume() { frame?.copy(state = PlaybackState.PLAYING)?.also { frame = it; listener?.invoke(it) } }
        override fun seek(position: Long) { frame?.copy(position = position)?.also { frame = it; listener?.invoke(it) } }
        override suspend fun advance(action: Action): PlayerFrame = error("No playlist in this fixture")
        override fun stop() { frame = null }
        override fun release() = stop()
    }

    private companion object {
        const val video = "AAAAAAAAAAA"
        const val river = "DDDDDDDDDDD"
        const val other = "CCCCCCCCCCC"
        const val commenter = "UC1234567890123456789013"
        const val creator = "UC1234567890123456789012"
        const val short = "BBBBBBBBBBB"
        fun ownerResponse() = """{"currentVideoEndpoint":{"watchEndpoint":{"videoId":"$short"}},
                    "contents":{"twoColumnWatchNextResults":{"results":{"results":{"contents":[
                        {"itemSectionRenderer":{"sectionIdentifier":"comment-item-section","contents":[
                            {"continuationItemRenderer":{"continuationEndpoint":{"continuationCommand":{"token":"thread123"}}}}]}},
                        {"videoSecondaryInfoRenderer":{"attributedDescription":{"content":"Short description"},"owner":{"videoOwnerRenderer":{
                            "navigationEndpoint":{"browseEndpoint":{"browseId":"$creator"}},
                            "title":{"simpleText":"Author"},"thumbnail":{"thumbnails":[{"url":"//yt3.ggpht.com/avatar"}]}
                        }}}}
                    ]}}}}}"""
        fun searchResponse(id: String, title: String, cursor: String? = null): String {
            val next = cursor?.let { """,{"continuationItemRenderer":{"continuationEndpoint":{"continuationCommand":{"token":"$it"}}}}""" }.orEmpty()
            return """{"contents":{"twoColumnSearchResultsRenderer":{"primaryContents":{"sectionListRenderer":{"contents":[
                {"videoRenderer":{"videoId":"$id","title":{"simpleText":"$title"}}}$next
                ]}}}}}"""
        }
    }
}
