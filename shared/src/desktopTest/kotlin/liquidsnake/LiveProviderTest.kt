package liquidsnake

import java.net.HttpURLConnection
import java.net.URI
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.junit.Assume.assumeTrue
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * Supplemental provider checks through the production NET parser. The Android
 * UI, HTTPS adapter and WebView are covered separately by device acceptance.
 */
class LiveProviderTest {
    @Test
    fun queryAndContinuationReturnRelevantUniqueVideos() = live { net ->
        val query = "NASA Artemis mission"
        val first = net.query(query)
        assertTrue(first.rows.any { "artemis" in it.title.lowercase() })
        val cursor = assertNotNull(first.continuation)
        assertEquals(query, cursor.context.query)
        val next = net.collection(cursor.context, cursor)
        assertTrue(next.rows.any { row -> first.rows.none { it.id == row.id } })
        assertEquals(next.rows.size, next.rows.distinctBy { it.id }.size)
        println("SEARCH rows=${first.rows.size}, next=${next.rows.size}, query=$query")
    }

    @Test
    fun chosenVideoReturnsWatchDataAndItsAuthorChannel() = live { net ->
        val page = net.query("NASA Artemis mission")
        val card = assertNotNull(page.rows.find { it.channelId != null && it.kind == ContentKind.VIDEO &&
            "artemis" in it.title.lowercase() })
        val watch = net.collection(RequestContext(ContextKind.WATCH, contentId = card.id, occurrence = card.occurrence))
        val current = assertNotNull(watch.current)
        assertEquals(card.id, current.id)
        assertTrue(current.title.isNotBlank())
        val channelId = assertNotNull(card.channelId)
        val channel = net.collection(RequestContext(ContextKind.CHANNEL, channelId = channelId))
        assertEquals(channelId, channel.channel?.id)
        assertTrue(channel.sections.isNotEmpty())
        val videos = assertNotNull(channel.sections.find { it.id == "videos" })
        val tab = if (channel.defaultSection == videos.id) channel else net.collection(videos.request)
        assertTrue(tab.rows.any { it.kind == ContentKind.VIDEO })
        val cursor = tab.continuation
        if (cursor != null) assertTrue(net.collection(cursor.context, cursor).rows.isNotEmpty())
        println("WATCH id=${current.id}, recommendations=${watch.rows.size}; CHANNEL id=$channelId, tabs=${channel.sections.map { it.id }}")
    }

    @Test
    fun commentsHydrateAuthorsAndContinueInTheirOriginalContext() = live { net ->
        val id = "jNQXAC9IVRw"
        val watch = net.collection(RequestContext(ContextKind.WATCH, contentId = id))
        val request = assertNotNull(watch.comments).request
        assertEquals(id, request.contentId)
        val first = net.collection(request)
        assertTrue(first.rows.isNotEmpty() && first.rows.all { it.author.isNotBlank() && it.text.isNotBlank() })
        val cursor = assertNotNull(first.continuation)
        val next = net.collection(request, cursor)
        assertTrue(next.rows.isNotEmpty() && next.rows.all { it.author.isNotBlank() && it.text.isNotBlank() })
        assertTrue(next.rows.any { row -> first.rows.none { it.id == row.id } })
        println("COMMENTS first=${first.rows.size}, next=${next.rows.size}, video=$id")
    }

    @Test
    fun shortsSeedUsesTheSequenceProvidedByYouTube() = live { net ->
        val context = RequestContext(ContextKind.SHORTS)
        val seed = net.collection(context)
        val id = seed.rows.single().id
        assertTrue(videoId.matches(id))
        val next = net.collection(context, assertNotNull(seed.continuation))
        assertTrue(next.rows.any { it.id != id && it.kind == ContentKind.SHORT })
        println("SHORTS seed=$id, next count=${next.rows.size}")
    }

    private fun live(test: suspend (Net) -> Unit) {
        assumeTrue("Set LIQUID_SNAKE_LIVE_NET=1 to run real requests", System.getenv("LIQUID_SNAKE_LIVE_NET") == "1")
        runBlocking {
            val dispatcher = Dispatchers.Default.limitedParallelism(1)
            val scope = CoroutineScope(SupervisorJob() + dispatcher)
            try {
                withContext(dispatcher) {
                    val net = Net(scope, TestHttps())
                    try { test(net) } finally { net.dispose() }
                }
            } finally {
                scope.cancel()
            }
        }
    }

    private class TestHttps : NetworkTransport {
        override suspend fun request(url: String, headers: Map<String, String>, body: String?): HttpsReply =
            withContext(Dispatchers.IO) {
                val connection = URI.create(url).toURL().openConnection() as HttpURLConnection
                try {
                    connection.connectTimeout = 15_000
                    connection.readTimeout = 20_000
                    headers.forEach(connection::setRequestProperty)
                    if (body != null) {
                        connection.requestMethod = "POST"
                        connection.doOutput = true
                        connection.outputStream.use { it.write(body.toByteArray()) }
                    }
                    val status = connection.responseCode
                    val input = if (status in 200..299) connection.inputStream else connection.errorStream
                    HttpsReply(status, input?.bufferedReader()?.use { it.readText() }.orEmpty())
                } finally {
                    connection.disconnect()
                }
            }
    }
}
