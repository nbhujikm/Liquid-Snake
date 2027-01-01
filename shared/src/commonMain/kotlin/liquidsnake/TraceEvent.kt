@file:OptIn(kotlin.time.ExperimentalTime::class)

package liquidsnake

import kotlinx.serialization.json.*
import kotlin.coroutines.AbstractCoroutineContextElement

/** Only the journal worker touches these platform files. */
interface DiagnosticDisk {
    fun segments(): List<String>
    fun readSegment(key: String): String?
    fun appendSegment(key: String, lines: String): Boolean
    fun removeSegment(key: String): Boolean
}

interface DiagnosticDiskStatus {
    val lastErrorCode: Int
}

enum class Stage {
    START, CONNECT, INIT, DISCONNECT, RELEASE, ACTIVATE, EXECUTE, PORT, RECORD, FAULT, RECOVER,
    WATCH_PAGE, GET, POST, POLICY, TRANSPORT, UTF8, PARSE, LOAD, CONFIRM, MP4_CHECK, SABR_POST,
    REMOTE_HLS, MUXED_MP4, SEPARATE_TRACKS, FALLBACK, UMP, LOCAL_HLS, AVPLAYER, FIRST_FRAME, POSITION, END, CANCEL, CLEANUP, EXPORT, CLEAR, FORMATS, VIDEO_RANGE, AUDIO_RANGE, REDIRECT, ACCOUNT, OAUTH, PERSONAL_HOME, SUBSCRIPTIONS, OTHER,
    FORMAT_SELECTION
}
enum class ResultKind { STARTED, OK, FAILED, CANCELLED, REJECTED, SKIPPED }
enum class FormatClient { VISIONOS, TVHTML5_SIMPLY_EMBEDDED_PLAYER, MWEB }
enum class Playability { OK, LOGIN_REQUIRED, UNPLAYABLE, ERROR, LIVE_STREAM_OFFLINE, AGE_CHECK_REQUIRED, CONTENT_CHECK_REQUIRED, UNKNOWN }
enum class BodyRead { UNREAD, PARTIAL, COMPLETE }
enum class FailureDomain {
    URL, AVFOUNDATION, POSIX, POLICY, UTF8, KOTLIN, OTHER,
    TIMEOUT, DISK, PLAYER_JSON, VISITOR_MISSING, LOGIN_REQUIRED, UNPLAYABLE, PLAYABILITY, VIDEO_MISMATCH,
    STREAMS_MISSING, STREAMS_PROTECTED, NO_COMPATIBLE_FORMAT, PLAYLIST_POSITION, PLAYER_HTTP
}

data class Measurement(
    val request: Int? = null, val status: Int? = null, val declared: Long? = null,
    val received: Long? = null, val read: BodyRead? = null, val chunks: Int? = null,
    val domain: FailureDomain? = null, val code: Int? = null, val cause: Int? = null,
    val position: Long? = null, val processed: Long? = null,
    val client: FormatClient? = null, val playability: Playability? = null,
)

internal val exportTrace = Address.SUPERVISOR.action("EXPORT")
internal val clearTrace = Address.SUPERVISOR.action("CLEAR")
internal val detailedTrace = Address.SUPERVISOR.action("DETAIL")
internal val diagnosticGroup = Address.SUPERVISOR.group("DIAGNOSTICS")

private val owners = setOf("CONTROL","MEDIA","NET","SEARCH","FEED","SETTINGS","SUPERVISOR","UI","PERSISTENT_STORAGE")
private val actions = setOf("PLAY","PLAY_PLAYLIST",playlistItemAction.name,"NEXT","PREVIOUS","START_SHORTS","RETRY_PLAYBACK",
    "QUERY","LOAD_MORE","RETRY","REFRESH","SELECT_ROOT","BACK","SEEK","STOP","PAUSE","RESUME","RESTORE",
    "EXPAND","SELECT_SECTION","OPEN_CHANNEL","OPEN_COMMENTS","PLAY_COMMENTS","CLOSE_COMMENTS","MORE_COMMENTS","RETRY_COMMENTS",
    "AUTOPLAY","PIP_ENABLED",signIn.name,signOut.name,exportTrace.name,clearTrace.name,detailedTrace.name)

internal class TraceContext(val trace: Long, val operation: Long, val parent: Long? = null)
internal class TraceLink(val journal: DiagnosticJournal, val context: TraceContext, val generation: Long? = null) :
    AbstractCoroutineContextElement(Key) {
    companion object Key : kotlin.coroutines.CoroutineContext.Key<TraceLink>
    fun emit(owner: Address, stage: Stage, result: ResultKind, data: Measurement = Measurement()) =
        journal.emit(owner, stage, result, context, generation = generation, data = data)
}

class TraceEvent internal constructor(
    val number: Long, val time: String, val elapsedMs: Long, owner: String, val stage: Stage,
    val result: ResultKind, val trace: Long, val operation: Long, val parent: Long?,
    command: String?, val generation: Long?, val scope: Long?, val session: Long?,
    val data: Measurement, val errorId: String?, val foreground: Boolean, val short: Boolean?,
) {
    val module = owner.takeIf { it in owners } ?: "OTHER"
    val action = command?.takeIf { it in actions }
    val summary: String get() = buildString {
        append("#$number  $time\n$module · $stage · $result")
        action?.let { append(" · $it") }
        data.client?.let { append(" · $it") }
        data.status?.let { append(" · HTTP $it") }
        data.playability?.let { append(" · YouTube $it") }
        data.domain?.let { append(" · $it") }
        data.code?.let { append(" $it") }
        data.cause?.let { append(" · вложенная ошибка $it") }
        data.request?.let { append(" · запрос $it") }
        data.read?.let { append(" · $it") }
        data.declared?.let { append(" · заявлено $it Б") }
        data.received?.let { append(" · прочитано $it Б") }
        data.position?.let { append(" · $it мс") }
        generation?.let { append(" · поколение $it") }
        session?.let { append(" · сессия $it") }
        append(" · trace $trace · op $operation")
        errorId?.let { append("\nID ошибки $it") }
    }

    internal fun json() = buildJsonObject {
        put("schema",1); put("sequence",number); put("utc",time); put("elapsedMs",elapsedMs)
        put("module",module); put("stage",stage.name); put("result",result.name)
        put("traceId",trace); put("operationId",operation); put("parentOperationId",parent)
        put("action",action); put("generation",generation); put("scope",scope); put("sessionId",session)
        put("short",short); put("errorId",errorId); put("foreground",foreground)
        put("requestId",data.request); put("http",data.status); put("contentLength",data.declared)
        put("bytesRead",data.received); put("body",data.read?.name); put("chunks",data.chunks)
        put("domain",data.domain?.name); put("code",data.code); put("causeCode",data.cause)
        put("positionMs",data.position); put("processedBytes",data.processed)
        data.client?.let { put("client",it.name) }
        data.playability?.let { put("playability",it.name) }
    }

    companion object {
        // Rebuild from the allowlist even for files recovered after a crash.
        internal fun parse(line: String, id: String): TraceEvent {
            val row = Json.parseToJsonElement(line).jsonObject
            fun str(k: String) = row[k]?.jsonPrimitive?.contentOrNull
            fun n(k: String) = str(k)?.toLongOrNull()
            fun i(k: String) = str(k)?.toIntOrNull()
            require(i("schema") == 1)
            val sequence = n("sequence")!!
            val error = str("errorId")?.also { require(it == "$id-$sequence") }
            return TraceEvent(sequence, kotlin.time.Instant.parse(str("utc")!!).toString(), n("elapsedMs")!!,
                str("module")!!, Stage.valueOf(str("stage")!!), ResultKind.valueOf(str("result")!!),
                n("traceId")!!, n("operationId")!!, n("parentOperationId"), str("action"),
                n("generation"), n("scope"), n("sessionId"),
                Measurement(i("requestId"),i("http"),n("contentLength"),n("bytesRead"),str("body")?.let(BodyRead::valueOf),
                    i("chunks"),str("domain")?.let(FailureDomain::valueOf),i("code"),i("causeCode"),n("positionMs"),n("processedBytes"),
                    str("client")?.let(FormatClient::valueOf),str("playability")?.let(Playability::valueOf)),
                error,str("foreground").toBoolean(),str("short")?.toBooleanStrictOrNull())
        }
    }
}

class TraceEnvironment(revision: String, version: String, platform: String, mode: String) {
    val revision = revision.takeIf { it.matches(Regex("[a-f0-9]{40}")) }
    val version = version.takeIf { it.matches(Regex("[0-9.]{1,24}")) }
    val platform = platform.takeIf { it.matches(Regex("Windows|iOS [0-9.]{1,18}")) }
    val mode = mode.lowercase().takeIf { it in setOf("local","live","pilot","avplayer") }
}

class TraceSession internal constructor(val id: String, val events: List<TraceEvent>, val incomplete: Boolean,
                                        val environment: TraceEnvironment? = null)
class TraceArchive internal constructor(val name: String, internal val bytes: ByteArray) {
    @OptIn(kotlin.io.encoding.ExperimentalEncodingApi::class)
    fun encoded(): String = kotlin.io.encoding.Base64.encode(bytes)
}
class TraceState internal constructor(
    val current: TraceSession, val previous: List<TraceSession>, val alert: TraceEvent?,
    val exporting: Boolean, val archive: TraceArchive?, val problem: String?,
    /** Recent notifications in delivery order. A StateFlow collector may skip intermediate states. */
    val alerts: List<TraceEvent>,
)
