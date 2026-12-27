package liquidsnake.ios

import kotlinx.coroutines.*
import kotlinx.coroutines.test.runTest
import liquidsnake.*
import kotlin.test.*

class WebPlayerTest {
    private open class Surface : WebSurface {
        var audio = true
        var system = false
        override fun remoteControls() = system
        override fun backgroundReady() = audio
        var token = 0
        var last = ""
        override fun present(token: Int, video: String, listId: String, index: Int, seconds: Double, paused: Boolean) {
            this.token = token
        }
        override fun send(operation: String, seconds: Double) { last = operation }
        override fun clear() { last = "clear" }
    }

    @Test fun nativeMenuAndBackgroundSuccessorBelongToTheirTicket() = runTest {
        val s = object : Surface(), PlaybackSurface {
            override fun sessionReady(token: Int, generation: Long, shortClip: Boolean, streams: AppleStreams) = Unit
            override fun configureMode(mode: String) { audio = mode != "PAUSE" }
            override fun supportsPip() = true
            override fun pipActive() = false
            override fun startPip() = true
            override fun tune(option: String, value: String) = option == "RATE"
        }
        val p = WebPlayer(s)
        assertFalse(p.canStartInBackground)
        val first = async(start = CoroutineStart.UNDISPATCHED) { p.load(PlayerRequest(1,"a",0,false,null)) }
        val old = s.token
        p.update(old,"a",1,1.0,10.0,0,0)
        first.await()
        p.options(old,PlayerMenu(rate = 1.5))
        assertEquals(1.5,p.menu.rate)
        p.foreground = false
        assertTrue(p.canStartInBackground)
        val second = async(start = CoroutineStart.UNDISPATCHED) { p.load(PlayerRequest(2,"b",0,false,null)) }
        p.options(old,PlayerMenu(rate = 2.0))
        assertEquals(1.0,p.menu.rate)
        p.update(s.token,"b",1,1.0,10.0,0,0)
        assertEquals("b", second.await().contentId)
        p.setMode(BackgroundMode.PAUSE)
        assertFalse(p.canStartInBackground)
        p.release()
    }

    @Test fun nativeCancellationAndProviderFailureAreScopedToTheRequest() = runTest {
        val s = object : Surface(), NativeSurface {
            override fun sessionReady(token: Int, generation: Long, shortClip: Boolean, streams: AppleStreams) = Unit
        }
        s.audio = false
        val p = WebPlayer(s)
        assertFalse(p.capabilities.playlist)
        val first = async(start = CoroutineStart.UNDISPATCHED) { p.load(PlayerRequest(1,"a",0,false,null)) }
        val old = s.token
        p.cancelLoad(1)
        val current = async(start = CoroutineStart.UNDISPATCHED) {
            assertFailsWith<PlayerFailure> { p.load(PlayerRequest(2,"b",0,false,null)) }
        }
        p.nativeFailure(old,"stale")
        p.update(old,"a",1,0.5,10.0,0,0)
        assertNull(p.snapshot())
        assertEquals(2L,p.generation(s.token))
        p.nativeFailure(s.token,"SABR: HTTP 403")
        assertEquals("SABR: HTTP 403",current.await().message)
        first.join()
        assertTrue(first.isCancelled)
        assertNull(p.generation(old))
        p.release()
    }

    @Test fun seeksRequireAConfirmedFrameAndPreservePause() = runTest {
        val sent = mutableListOf<Pair<String, Double>>()
        val s = object : Surface() {
            override fun send(operation: String, seconds: Double) { sent += operation to seconds }
        }
        val p = WebPlayer(s)
        p.seek(500)
        val load = async(start=CoroutineStart.UNDISPATCHED) {
            p.load(PlayerRequest(9,"a",0,true,null))
        }
        p.seek(900)
        assertTrue(sent.isEmpty())
        p.update(s.token,"a",5,0.0,10.0,0,0)
        load.await()
        for (position in listOf(2000L,8000L,3500L)) p.seek(position)
        p.update(s.token,"a",2,3.5,10.0,0,0)
        assertEquals(3500L,p.snapshot()?.position)
        assertEquals(PlaybackState.PAUSED,p.snapshot()?.state)
        p.release()
        p.seek(4000)
        assertEquals(listOf("seek" to 2.0,"seek" to 8.0,"seek" to 3.5),sent)
    }

    @Test fun rejectsOldFramesAndWrongIdentity() = runTest {
        val s = Surface()
        val p = WebPlayer(s)
        val a = async(start = CoroutineStart.UNDISPATCHED) { p.load(PlayerRequest(1,"a",0,false,null)) }
        val old = s.token
        p.cancelLoad(1)
        val b = async(start = CoroutineStart.UNDISPATCHED) { p.load(PlayerRequest(2,"b",5000,true,null)) }
        p.update(old,"b",2,5.0,9.0,0,0)
        p.update(s.token,"a",2,5.0,9.0,0,0)
        p.update(s.token,"b",1,5.0,9.0,0,0)
        assertNull(p.snapshot())
        p.update(s.token,"b",5,5.0,9.0,0,0)
        assertEquals(5000L,b.await().position)
        a.join()
        assertTrue(a.isCancelled)
        p.release()
        assertNull(p.snapshot())
    }

    @Test fun waitsForMatchingPlaylistIndex() = runTest {
        val s = Surface()
        val p = WebPlayer(s)
        val a = async(start = CoroutineStart.UNDISPATCHED) {
            p.load(PlayerRequest(1,"a",0,false,PlaylistLaunch("list","a",0)))
        }
        p.update(s.token,"a",1,0.0,9.0,0,2)
        a.await()
        val b = async(start = CoroutineStart.UNDISPATCHED) { p.advance(Action.NEXT) }
        assertEquals("next",s.last)
        p.update(s.token,"a",1,1.0,9.0,0,2)
        assertEquals("a",p.snapshot()?.contentId)
        p.update(s.token,"b",1,0.0,9.0,1,2)
        assertEquals("b",b.await().contentId)
        p.release()
    }

    @Test fun timeoutClearsPlayer() = runTest {
        val s = Surface()
        val p = WebPlayer(s)
        assertFailsWith<PlayerFailure> { p.load(PlayerRequest(1,"a",0,false,null)) }
        p.update(s.token,"a",1,0.0,9.0,0,0)
        assertNull(p.snapshot())
        assertEquals("clear",s.last)
    }

    @Test fun activeItemMayContinueAcrossBackgroundButCannotAdvance() = runTest {
        val s = Surface()
        val p = WebPlayer(s)
        val load = async(start = CoroutineStart.UNDISPATCHED) {
            p.load(PlayerRequest(1,"a",0,false,PlaylistLaunch("list","a",0)))
        }
        p.update(s.token,"a",1,1.0,9.0,0,2)
        load.await()
        p.foreground = false
        assertTrue(p.capabilities.background)
        assertFalse(p.canStartInBackground)
        p.update(s.token,"a",3,2.0,9.0,0,2)
        p.update(s.token,"a",1,4.0,9.0,0,2)
        assertEquals(4000L,p.snapshot()?.position)
        assertNotEquals("pause",s.last)
        p.foreground = true
        p.update(s.token,"a",1,5.0,9.0,0,2)
        assertEquals(5000L,p.snapshot()?.position)
        p.foreground = false
        p.update(s.token,"b",1,0.0,9.0,1,2)
        assertEquals("pause",s.last)
        assertEquals("a",p.snapshot()?.contentId)
        p.release()
    }

    @Test fun backgroundDuringRebufferKeepsOnlyTheAlreadyPlayingItem() = runTest {
        val surface = Surface()
        val player = WebPlayer(surface)
        val load = async(start = CoroutineStart.UNDISPATCHED) {
            player.load(PlayerRequest(2,"a",0,false,null))
        }
        player.update(surface.token,"a",1,1.0,9.0,-1,0)
        load.await()
        player.update(surface.token,"a",3,1.2,9.0,-1,0)
        player.foreground = false
        assertTrue(player.capabilities.background)
        assertFalse(player.canStartInBackground)
        player.update(surface.token,"a",1,2.4,9.0,-1,0)
        assertEquals(2400L, player.snapshot()?.position)
        assertNotEquals("play", surface.last)
        assertNotEquals("pause", surface.last)
        player.pause()
        player.update(surface.token,"a",2,2.4,9.0,-1,0)
        assertFalse(player.capabilities.background)
        player.release()
    }

    @Test fun transitionPauseCanResumeOnlyOnceOnBothSidesOfBackgroundEntry() = runTest {
        for (early in listOf(true, false)) {
            val surface = Surface()
            val player = WebPlayer(surface)
            val loading = async(start = CoroutineStart.UNDISPATCHED) {
                player.load(PlayerRequest(7, "a", 0, false, null))
            }
            player.update(surface.token, "a", 1, 1.0, 12.0, -1, 0)
            loading.await()
            player.leavingForeground()
            if (early) player.update(surface.token, "a", 2, 1.1, 12.0, -1, 0)
            assertNotEquals("play", surface.last)
            player.foreground = false
            if (!early) player.update(surface.token, "a", 2, 1.1, 12.0, -1, 0)
            assertEquals("play", surface.last)
            assertEquals(PlaybackState.PAUSED, player.snapshot()?.state)
            surface.last = ""
            player.update(surface.token, "a", 1, 2.5, 12.0, -1, 0)
            assertEquals(2500L, player.snapshot()?.position)
            player.update(surface.token, "a", 2, 2.6, 12.0, -1, 0)
            assertEquals("", surface.last)
            assertEquals(PlaybackState.PAUSED, player.snapshot()?.state)
            player.release()
        }
    }

    @Test fun userPauseOrInterruptedTransitionNeverTriggersAutomaticPlay() = runTest {
        for (reason in listOf("user", "route", "interruption", "foreground", "ended")) {
            val surface = Surface()
            val player = WebPlayer(surface)
            val loading = async(start = CoroutineStart.UNDISPATCHED) {
                player.load(PlayerRequest(7, "a", 0, false, null))
            }
            player.update(surface.token, "a", 1, 1.0, 12.0, -1, 0)
            loading.await()
            player.leavingForeground()
            when (reason) {
                "user" -> player.pause()
                "route", "foreground" -> player.cancelHandoff()
                "interruption" -> surface.audio = false
                "ended" -> player.update(surface.token, "a", 0, 12.0, 12.0, -1, 0)
            }
            if (reason != "foreground") player.foreground = false
            player.update(surface.token, "a", 2, 1.1, 12.0, -1, 0)
            assertNotEquals("play", surface.last, reason)
            player.release()
        }
    }

    @Test fun noBackgroundResumeAfterPauseInterruptionOrAudioFailure() = runTest {
        for (reason in listOf("pause","interruption","failure","end")) {
            val s = Surface()
            val p = WebPlayer(s)
            val load = async(start = CoroutineStart.UNDISPATCHED) {
                p.load(PlayerRequest(1,"a",0,false,null))
            }
            p.update(s.token,"a",1,1.0,9.0,-1,0)
            load.await()
            if (reason == "pause") p.pause()
            if (reason == "failure") s.audio = false
            p.foreground = false
            if (reason == "interruption") p.update(s.token,"a",2,1.0,9.0,-1,0)
            if (reason == "end") p.update(s.token,"a",0,9.0,9.0,-1,0)
            assertFalse(p.capabilities.background)
            s.last = ""
            p.resume()
            assertEquals("",s.last)
            p.update(s.token,"a",1,4.0,9.0,-1,0)
            assertEquals("pause",s.last)
            assertNotEquals(4000L,p.snapshot()?.position)
            p.release()
        }
    }

    @Test fun systemPlayInBackgroundRequiresExplicitResumeOfPausedItem() = runTest {
        val s = Surface().apply { system = true }
        val p = WebPlayer(s)
        val load = async(start = CoroutineStart.UNDISPATCHED) {
            p.load(PlayerRequest(1,"a",0,false,null))
        }
        p.update(s.token,"a",1,1.0,9.0,-1,0)
        load.await()
        p.foreground = false
        p.pause()
        p.update(s.token,"a",2,1.0,9.0,-1,0)
        assertTrue(p.capabilities.background)
        assertFalse(p.canStartInBackground)
        p.update(s.token,"a",1,2.0,9.0,-1,0)
        assertEquals("pause",s.last)
        assertEquals(PlaybackState.PAUSED,p.snapshot()?.state)
        p.resume()
        assertEquals("play",s.last)
        p.update(s.token,"a",1,3.0,9.0,-1,0)
        assertEquals(3000L,p.snapshot()?.position)
        p.update(s.token,"a",0,9.0,9.0,-1,0)
        assertFalse(p.capabilities.background)
        p.release()
    }

    @Test fun delayedStartInBackgroundCannotConfirmPlayback() = runTest {
        val s = Surface()
        val p = WebPlayer(s)
        val pending = async(start = CoroutineStart.UNDISPATCHED) {
            assertFailsWith<PlayerFailure> { p.load(PlayerRequest(8, "b", 0, false, null)) }
        }
        p.foreground = false
        p.update(s.token, "b", 1, 2.0, 5.0, 0, 0)
        assertEquals("pause", s.last)
        assertNull(p.snapshot())
        pending.await()
        assertEquals("clear", s.last)
    }
}
