package liquidsnake

// Adapter supplies actual choices for this item, MEDIA binds each command to its session.
data class PlayerMenu(
    val rate: Double = 1.0, val muted: Boolean = false, val quality: String = "Авто",
    val audio: String = "", val subtitles: String = "", val format: String = "",
    val qualities: List<String> = emptyList(), val audioTracks: List<String> = emptyList(),
    val captionTracks: List<String> = emptyList(), val bufferedMs: Long = 0,
    val live:Boolean = false, val windowStart:Double = 0.0,val windowEnd:Double = 0.0,val fps:Double = 0.0
)

interface PlayerControls {
    val menu: PlayerMenu
    val available: Boolean
    fun applyPlayback(action: String, value: String): Boolean
    fun setMode(mode: BackgroundMode)
    fun preferOriginal(enabled: Boolean) {}
}

internal val rateAction = Address.MEDIA.action("RATE")
internal val muteAction = Address.MEDIA.action("MUTE")
internal val qualityAction = Address.MEDIA.action("QUALITY")
internal val trackAction = Address.MEDIA.action("AUDIO_TRACK")
internal val captionAction = Address.MEDIA.action("CAPTIONS")
internal val repeatAction = Address.MEDIA.action("REPEAT")
internal val originalAudioAction = Address.MEDIA.action("ORIGINAL_AUDIO")
internal val autoShortAction = Address.MEDIA.action("AUTO_SHORT")
internal val sleepAction = Address.MEDIA.action("SLEEP")
internal val cancelNextAction = Address.MEDIA.action("CANCEL_NEXT")
internal val previewAction = Address.MEDIA.action("PREVIEW")
internal val frameSeek = Address.MEDIA.action("FRAME_SEEK")
internal val playbackActions = setOf(previewAction,frameSeek,rateAction,muteAction,qualityAction,trackAction,captionAction)
internal fun PlayerMenu.accepts(action:Action, value:String) = when (action) {
    previewAction -> value=="off" || value.split(',').let { pair -> pair.size == 2 &&
        pair[0].toDoubleOrNull()?.let { it.isFinite() && it >= 0 } == true && pair[1] in setOf("0","1") }
    frameSeek -> value.toDoubleOrNull()?.let { it.isFinite() && it >= 0 } == true
    rateAction -> value.toDoubleOrNull()?.let { it in 0.25..2.0 } == true
    muteAction -> value.toBooleanStrictOrNull() != null
    qualityAction -> value in qualities
    trackAction -> value in audioTracks
    captionAction -> value in captionTracks || value.isEmpty()
    else -> false
}
