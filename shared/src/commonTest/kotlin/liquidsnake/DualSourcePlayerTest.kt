package liquidsnake

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlin.test.*

class DualSourcePlayerTest {
    private val provider = Engine(true)
    private val direct = Engine(false, background = true)
    private val player = DualSourcePlayer(provider.output, direct.output) { it == "film" }
    private val request = PlayerRequest(1, "film", 0, false, null)

    @Test fun switchingUsesOneSurfaceAndPreservesTheProviderQueue() = runTest {
        val first = Any()
        val mini = Any()
        player.surface.attach(first)
        assertFalse(player.capabilities.background)
        player.load(request)
        assertTrue(player.capabilities.background)
        assertFalse(player.canStartInBackground)
        assertSame(first, direct.container)
        assertNull(provider.container)
        player.surface.attach(mini)
        player.surface.detach(first)
        assertSame(mini, direct.container)
        assertEquals(listOf(request), direct.loads)
        val list = request.copy(generation = 2, playlist = PlaylistLaunch("list", "film", 1))
        player.load(list)
        assertFalse(player.capabilities.background)
        assertNull(direct.container)
        assertNull(direct.snapshot())
        assertSame(mini, provider.container)
        assertEquals(listOf(list), provider.loads)
        assertEquals(2, player.advance(Action.NEXT).playlist?.index)
        player.cancelLoad(1)
        assertEquals("next", player.snapshot()?.contentId)
        player.stop()
        assertNull(provider.container)
        assertNull(player.snapshot())
        player.load(request.copy(generation = 3))
        player.release()
        player.release()
        assertNull(direct.container)
        assertEquals(1, direct.releases)
        assertEquals(1, provider.releases)
    }

    @Test fun startupFailureRetriesOnceWithOriginalPositionAndIgnoresLateFrames() = runTest {
        val restore = request.copy(position = 27000, paused = true)
        val seen = mutableListOf<PlayerFrame>()
        player.observe { seen.add(it) }
        direct.unavailable = true
        val paused = player.load(restore)
        assertFalse(player.capabilities.background)
        assertEquals(listOf(restore), direct.loads)
        assertEquals(listOf(restore), provider.loads)
        assertEquals(PlaybackState.PAUSED, paused.state)
        assertEquals(27000L, paused.position)
        direct.listener?.invoke(paused.copy(state = PlaybackState.ERROR))
        assertEquals(listOf(paused), seen)
        provider.unavailable = true
        assertFailsWith<PlayerFailure> { player.load(request.copy(generation = 2)) }
        assertEquals(2, provider.loads.size)
        assertNull(player.snapshot())
        player.release()
    }

    @Test fun cancelledLoadCannotStartFallbackOrStopNewSelection() = runTest {
        direct.wait = CompletableDeferred()
        val pending = async(start = CoroutineStart.UNDISPATCHED) { player.load(request) }
        player.cancelLoad(request.generation)
        val next = request.copy(generation = 2, contentId = "other")
        val confirmed = player.load(next)
        assertFailsWith<CancellationException> { pending.await() }
        assertEquals(listOf(next), provider.loads)
        assertEquals(confirmed, player.snapshot())
        player.release()
    }

    private class Engine(playlist: Boolean, background: Boolean = false) : PlayerAdapter {
        override val capabilities = PlayerCapabilities(true, playlist, background)
        var container: Any? = null
        val output = PlayerOutput(this, PlayerSurface<Any>({ container = it }, {
            if (container === it) container = null
        }))
        var listener: ((PlayerFrame) -> Unit)? = null
        var wait: CompletableDeferred<Unit>? = null
        var unavailable = false
        var releases = 0
        val loads = mutableListOf<PlayerRequest>()
        private var frame: PlayerFrame? = null

        override fun observe(listener: (PlayerFrame) -> Unit): () -> Unit {
            this.listener = listener
            return { this.listener = null }
        }

        override fun snapshot() = frame
        override suspend fun load(request: PlayerRequest): PlayerFrame {
            loads.add(request)
            wait?.await()
            if (unavailable) throw PlayerFailure("Source unavailable")
            return PlayerFrame(request.generation, request.contentId,
                if (request.paused) PlaybackState.PAUSED else PlaybackState.PLAYING,
                request.position, 60000, request.playlist?.let { PlaylistPosition(it.id, it.index, 3) })
                .also { frame = it; listener?.invoke(it) }
        }

        override suspend fun advance(action: Action): PlayerFrame {
            val previous = checkNotNull(frame)
            check(action == Action.NEXT)
            return previous.copy(contentId = "next", playlist = previous.playlist!!.copy(index = 2))
                .also { frame = it; listener?.invoke(it) }
        }

        override fun pause() = error("Unexpected pause")
        override fun resume() = error("Unexpected resume")
        override fun seek(position: Long) = error("Unexpected seek")
        override fun cancelLoad(generation: Long) { if (loads.last().generation == generation) stop() }
        override fun stop() { frame = null; wait?.cancel() }
        override fun release() { releases++; stop() }
    }
}
