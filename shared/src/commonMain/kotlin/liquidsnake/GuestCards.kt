package liquidsnake

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json

/** Resolve provider IDs without account credentials. Never render the HTML returned by oEmbed. */
internal suspend fun NetworkTransport.guestCards(
    rows: List<ContentRow>, parser: CoroutineDispatcher, valid: () -> Boolean,
): List<ContentRow> = coroutineScope {
    fun checkSession() {
        ensureActive()
        if (!valid()) throw CancellationException("Guest feed replaced")
    }
    val result = mutableListOf<ContentRow>()
    for (batch in rows.chunked(4)) {
        val cards = batch.map { row ->
            async {
                checkSession()
                require(videoId.matches(row.id))
                val url = "$YOUTUBE/oembed?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D${row.id}&format=json"
                val reply = request(url, mapOf("Accept" to "application/json"))
                checkSession()
                when (reply.status) {
                    401, 403, 404 -> null // Individual videos may be private or unavailable for embedding.
                    in 200..299 -> withContext(parser) { guestCard(row, reply.body) }
                    else -> throw ProviderFailure("YouTube: HTTP ${reply.status}")
                }
            }
        }.awaitAll()
        checkSession()
        result.addAll(cards.filterNotNull())
    }
    if (rows.isNotEmpty() && result.isEmpty()) throw ProviderFailure("Нет доступных карточек YouTube")
    result
}

private fun guestCard(row: ContentRow, body: String): ContentRow {
    val fields = try {
        Json.parseToJsonElement(body).obj()
    } catch (_: IllegalArgumentException) { null }
    val title = fields.at("title").string()
    val image = fields.at("thumbnail_url").string()
    if (fields.at("type").string() != "video" || title.isNullOrBlank() || image == null ||
        !(image.startsWith("https://i.ytimg.com/vi/${row.id}/") ||
          image.startsWith("https://i.ytimg.com/vi_webp/${row.id}/"))) {
        throw ProviderFailure("Не удалось подтвердить карточку YouTube")
    }
    return row.copy(title = title, channelName = fields.at("author_name").string().orEmpty(), thumbnail = image)
}
