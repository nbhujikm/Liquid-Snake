package liquidsnake

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlin.test.*

class PlaylistWindowTest {
    private val id = "AAAAAAAAAAA"
    private fun panel(fields:String, selected:String, endpoint:String = "", current:String = "") = Json.parseToJsonElement("""
        {"currentVideoEndpoint":{"watchEndpoint":{"playlistId":"PL","videoId":"$id"$current}},
         "contents":{"twoColumnWatchNextResults":{"playlist":{"playlist":{
         "playlistId":"PL","totalVideos":5,$fields
         "contents":[{"playlistPanelVideoWrapperRenderer":{"primaryRenderer":{"playlistPanelVideoRenderer":{
         "videoId":"$id",$selected "title":{"simpleText":"Occurrence"}$endpoint}}}},
         {"playlistPanelVideoRenderer":{"videoId":"$id","navigationEndpoint":{"watchEndpoint":{
         "playlistId":"PL","videoId":"$id","index":4,"params":"next"}}}}]}}}}}
    """).jsonObject

    @Test fun globalAndLocalOffsetsAreDifferentAndSelectedRowMayOmitNavigation() {
        val response = panel(""""currentIndex":3,"localCurrentIndex":0,""",""""selected":true,""")
        val page = playlistWindow(response,"PL",PlaylistLaunch("PL",id,3,"seed"))
        assertEquals(listOf(3,4),page.entries.map { it.index })
        assertEquals("seed",page.position.params)
        assertEquals("next",page.entries.last().params)
        assertFailsWith<PlaylistFailure> { playlistWindow(response,"PL",PlaylistLaunch("PL",id,4)) }
        assertFailsWith<PlaylistFailure> { playlistWindow(response,"LL") }
    }

    @Test fun currentEndpointParamsAreBoundOnlyToTheConfirmedOccurrence() {
        val response = panel(""""currentIndex":3,""",""""selected":true,""",current=""","params":"fresh"""")
        val page = playlistWindow(response,"PL",PlaylistLaunch("PL",id,3,"seed"))
        assertEquals("fresh",page.position.item(id).params)
        assertEquals("next",page.entries.last().params)
    }

    @Test fun endpointCanConfirmPositionButConflictsAreRejected() {
        val endpoint = ""","navigationEndpoint":{"watchEndpoint":{"playlistId":"PL","index":3,"videoId":"$id"}}"""
        val selected = """"selected":true,"""
        assertEquals(3,playlistWindow(panel("",selected,endpoint),"PL").position.index)
        assertFailsWith<PlaylistFailure> { playlistWindow(panel(""""currentIndex":2,""",selected,endpoint),"PL") }
        assertFailsWith<PlaylistFailure> { playlistWindow(panel("",selected),"PL") }
    }
}
