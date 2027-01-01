package liquidsnake.ios

import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import liquidsnake.*

// Transport policy only. NET carries opaque params on the specific playlist occurrence.
internal class PlaylistNext {
    private var revision = 0L
    fun reset() { revision++ }

    private fun parse(text:String):JsonObject? = try {
        Json.parseToJsonElement(text) as? JsonObject
    } catch (_:IllegalArgumentException) { null }

    // Called on the host's serial dispatcher. Parsing stays off the UI thread.
    suspend fun request(url:String, body:String, signed:Boolean,
                        send:suspend (String,Boolean)->HttpsReply):HttpsReply {
        val owner = revision
        if (url.substringBefore('?') != "$YOUTUBE/youtubei/v1/${Endpoint.NEXT.path}" ||
            "playlistId" !in body || !signed) return send(body,false)
        val payload = parse(body)
        val list = payload?.takeUnless { "continuation" in it }?.get("playlistId").string()
            ?.takeIf { it.isNotBlank() } ?: return send(body,false)
        val personal = list == "WL" || list == "LL"
        suspend fun load(auth:Boolean):HttpsReply {
            currentCoroutineContext().ensureActive()
            if (owner != revision) throw ProviderFailure("Профиль изменился")
            val reply = send(body,auth)
            if (owner != revision) throw ProviderFailure("Профиль изменился")
            return reply
        }
        val guest = load(personal)
        if (personal || guest.status != 200) return guest
        val missing = withContext(Dispatchers.Default) {
            val root = parse(guest.body) ?: return@withContext false
            if ("error" in root) return@withContext false
            val panel = root.playlistPanel()
            if (panel.at("playlistId").string()?.let { it != list } == true) return@withContext false
            panel.at("contents").array().none { it.panelVideo() != null }
        }
        if (owner != revision) throw ProviderFailure("Профиль изменился")
        return if (missing) load(true) else guest
    }
}