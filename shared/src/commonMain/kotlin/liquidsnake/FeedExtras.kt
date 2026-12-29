package liquidsnake

import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json

internal val originalTitles = Address.FEED.action("ORIGINAL_TITLES")
internal val clearBlocked = Address.FEED.action("CLEAR_BLOCKED")
internal val blockChannel = Address.FEED.action("BLOCK_CHANNEL")
internal val unblockChannel = Address.FEED.action("UNBLOCK_CHANNEL")
internal val startChat = Address.FEED.action("OPEN_CHAT")
internal val stopChat = Address.FEED.action("CLOSE_CHAT")
internal val chatMessage = Address.NET.action("CHAT_MESSAGE")

internal data class FeedOptions(val original: Boolean = false, val blocked: Set<String> = emptySet()) : SettingValues {
    override fun get(action: Action): Input? = when (action) {
        originalTitles -> Input.Toggle(original)
        clearBlocked -> Input.Toggle(blocked.isNotEmpty())
        else -> null
    }
    fun encoded() = listOf(original.toString(),blocked.joinToString(",")).joinToString("|")
    companion object {
        fun parse(value: String?): FeedOptions {
            if (value == null) return FeedOptions()
            return FeedOptions(value.substringBefore('|') == "true",value.substringAfter('|',"").split(',')
                .filter { it.matches(Regex("UC[a-zA-Z0-9_-]{22}")) }.toSet())
        }
    }
}

data class LiveLine(val key:String, val author:String, val text:String)
internal data class ChatQuery(val video:String, val epoch:Long, val room:String="", val token:String="")
internal data class ChatBatch(val room:String,val lines:List<LiveLine>,val next:String,val wait:Long)

internal suspend fun AccountReader.chat(q:ChatQuery,parsing:kotlinx.coroutines.CoroutineDispatcher):ChatBatch {
    suspend fun get(op:String,id:String,token:String=""):kotlinx.serialization.json.JsonElement {
        val reply = library(op,id,token)
        if (reply.status != 200) throw ProviderFailure(when (reply.status) {
            401 -> "Войдите в Google заново для доступа к чату."
            403,404 -> "Чат недоступен или трансляция завершена."
            429 -> "Превышен лимит запросов чата."
            else -> "Не удалось загрузить чат."
        })
        return withContext(parsing) { Json.parseToJsonElement(reply.body) }
    }
    val room = q.room.ifEmpty {
        get("live",q.video).at("items").array().firstOrNull { it.at("id").string() == q.video }
            .at("liveStreamingDetails","activeLiveChatId").string()?.takeIf { it.isNotBlank() }
            ?: throw ProviderFailure("У трансляции нет активного чата.")
    }
    val response = get("chat",room,q.token)
    return withContext(parsing) {
        val messages = response.at("items").array().mapNotNull {
            val key = it.at("id").string() ?: return@mapNotNull null
            val body = it.at("snippet","displayMessage").string()?.takeIf(String::isNotBlank) ?: return@mapNotNull null
            LiveLine(key,it.at("authorDetails","displayName").string().orEmpty(),body)
        }
        ChatBatch(room,messages,response.at("nextPageToken").string().orEmpty(),
            (response.at("pollingIntervalMillis").string()?.toLongOrNull() ?: 6000L).coerceAtLeast(3000))
    }
}

internal fun homeMenu(root:RequestContext, source:List<Section>):List<Section> {
    val sections = mutableListOf(Section("all","Главная",root))
    val used = mutableSetOf("all","videos","clips")
    for ((key,name) in listOf("live" to "Сейчас в эфире","podcasts" to "Подкасты","posts" to "Записи","mixes" to "Джемы")) {
        val labels = when (key) {
            "live" -> setOf("live","сейчас в эфире","трансляции")
            "podcasts" -> setOf("подкасты","podcasts")
            "posts" -> setOf("записи","публикации","posts","community")
            else -> setOf("миксы","mixes","плейлисты","джемы")
        }
        val match = source.firstOrNull { it.label.lowercase() in labels }
        if (match != null) used += match.id
        sections += match?.copy(label=name) ?: Section("ls-$key",name,root)
    }
    return sections + source.filter { it.id !in used && it.id !in sections.map { s -> s.id } && it.request != root }
}

internal fun List<ContentRow>.topic(key:String?) = when(key) {
    "ls-live" -> filter { it.live }
    "ls-podcasts" -> filter { it.podcast }
    "ls-posts" -> filter { it.kind == ContentKind.POST }
    "ls-mixes" -> filter { it.kind == ContentKind.PLAYLIST && !it.podcast }
    else -> this
}
