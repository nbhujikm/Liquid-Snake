package liquidsnake

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class GuestCardsTest {
    private class Transport : NetworkTransport {
        var active = true
        var replace = false
        var thumbnailId: String? = null
        override suspend fun request(url: String, headers: Map<String, String>, body: String?): HttpsReply {
            check(url.startsWith("https://www.youtube.com/oembed?") && body == null)
            check(headers == mapOf("Accept" to "application/json"))
            val id = url.substringAfter("%3D").substringBefore("&")
            if (id == "BBBBBBBBBBB") return HttpsReply(404, "")
            if (replace) active = false
            return HttpsReply(200, """{"type":"video","title":"Title $id","author_name":"Creator",
                "thumbnail_url":"https://i.ytimg.com/vi/${thumbnailId ?: id}/hqdefault.jpg"}""")
        }
    }

    @Test fun publicCardsRespectOrderAndRejectOtherVideosAndStaleResponses() = runTest {
        val transport = Transport()
        val rows = listOf("CCCCCCCCCCC", "BBBBBBBBBBB", "AAAAAAAAAAA").map { ContentRow(it, ContentKind.SHORT) }
        suspend fun read() = transport.guestCards(rows, StandardTestDispatcher(testScheduler)) { transport.active }
        val cards = read()
        assertEquals(listOf(rows.first().id, rows.last().id), cards.map { it.id })
        assertEquals("Title CCCCCCCCCCC", cards.first().title)
        assertEquals(ContentKind.SHORT, cards.first().kind)
        transport.thumbnailId = "DDDDDDDDDDD"
        assertFailsWith<ProviderFailure> { read() }
        transport.replace = true
        assertFailsWith<CancellationException> { read() }
    }
}
