package liquidsnake

import kotlinx.serialization.json.*

internal fun traceZip(session: TraceSession, target: String?): ByteArray {
    val rows = session.events
    val failure = rows.firstOrNull { it.errorId != null && it.errorId == target }
        ?: rows.firstOrNull { it.errorId != null }
    val related = rows.filter { failure == null || it.trace == failure.trace }
    val lastGood = related.lastOrNull { it.result == ResultKind.OK && (failure == null || it.number < failure.number) }
    val info = buildJsonObject {
        put("schema",1); put("session",session.id); put("incomplete",session.incomplete)
        put("first",rows.firstOrNull()?.number); put("through",rows.lastOrNull()?.number)
        put("revision",session.environment?.revision); put("version",session.environment?.version)
        put("platform",session.environment?.platform); put("mode",session.environment?.mode)
        put("maxEvents",2048); put("queueCapacity",512)
        putJsonArray("missing") {
            var next = 1L
            for (event in rows) {
                if (event.number > next) add("$next..${event.number-1}")
                next = event.number + 1
            }
        }
    }
    val error = buildJsonObject {
        put("errorId",failure?.errorId); put("failure",failure?.json() ?: JsonNull)
        put("lastSuccess",lastGood?.number)
        putJsonArray("relatedErrors") {
            related.filter { it !== failure && it.errorId != null }.forEach { add(it.number) }
        }
    }
    val report = buildString {
        appendLine("# Liquid Snake · ${session.id}")
        if (session.environment?.mode == "local") appendLine("Локальная фикстура. Сетевых запросов не было.")
        appendLine(if (session.incomplete) "Журнал неполный." else "Нет известных пропусков.")
        appendLine("Последний успешный этап — " + (lastGood?.summary ?: "не установлен"))
        if (failure != null) {
            appendLine("## Отказ")
            appendLine(failure.summary)
            appendLine("Причина за пределами зарегистрированных данных не установлена.")
        } else appendLine("Ошибки не зарегистрированы.")
        appendLine("## Хронология")
        related.forEach { appendLine("\n" + it.summary) }
    }
    return storedZip(mapOf(
        "trace.jsonl" to rows.joinToString("") { it.json().toString() + "\n" },
        "report.md" to report,
        "error.json" to error.toString(),
        "environment.json" to info.toString(),
    ))
}

// ZIP method 0. Fixed ASCII entry names, bounded sizes and no platform file paths.
private fun storedZip(files: Map<String,String>): ByteArray {
    val contents = files.map { (name,text) -> name.encodeToByteArray() to text.encodeToByteArray() }
    val bytes = ByteArray(22 + contents.sumOf { (name,data) -> 76 + 2 * name.size + data.size })
    var pos = 0
    fun short(v: Int) { bytes[pos++] = v.toByte(); bytes[pos++] = (v ushr 8).toByte() }
    fun int(v: Int) { short(v); short(v ushr 16) }
    fun write(data: ByteArray) { data.copyInto(bytes,pos); pos += data.size }
    val table = IntArray(256) { index ->
        var v = index
        repeat(8) { v = (v ushr 1) xor (if (v and 1 == 1) 0xedb88320.toInt() else 0) }
        v
    }
    val offsets = IntArray(files.size)
    val checks = contents.map { (_,data) ->
        data.fold(-1) { crc,b -> (crc ushr 8) xor table[(crc xor b.toInt()) and 255] }.inv()
    }
    var directory = 0
    for (central in listOf(false,true)) {
        if (central) directory = pos
        contents.forEachIndexed { i,(name,data) ->
            if (central) { int(0x02014b50); short(20) }
            else { offsets[i] = pos; int(0x04034b50) }
            short(20); short(0); short(0); short(0); short(33)
            int(checks[i]); int(data.size); int(data.size); short(name.size); short(0)
            if (central) { short(0); short(0); short(0); int(0); int(offsets[i]) }
            write(name)
            if (!central) write(data)
        }
    }
    val size = pos-directory
    int(0x06054b50); int(0); short(files.size); short(files.size); int(size); int(directory); short(0)
    check(pos == bytes.size)
    return bytes
}
