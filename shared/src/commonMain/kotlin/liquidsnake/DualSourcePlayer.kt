package liquidsnake

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** Bound by the host. Only the composite surface is passed to the screen. */
class PlayerOutput<C : Any>(val adapter: PlayerAdapter, val surface: PlayerSurface<C>)

/**
 * One PlayerAdapter for MEDIA. A direct source may replace a single video, never a queue.
 * [hasDirectSource] is a synchronous catalog lookup, without network or player operations.
 * Call on the same serial dispatcher as both adapters.
 */
open class DualSourcePlayer<C : Any>(
    private val provider: PlayerOutput<C>,
    private val direct: PlayerOutput<C>,
    private val hasDirectSource: (String) -> Boolean,
) : PlayerAdapter {
    init {
        require(provider.adapter !== direct.adapter)
    }

    private class Attempt<C : Any>(val output: PlayerOutput<C>, val generation: Long)

    private var current: Attempt<C>? = null
    private var container: C? = null
    private var released = false
    private val observers = mutableSetOf<(PlayerFrame) -> Unit>()
    protected val selected: PlayerAdapter? get() = current?.output?.adapter

    // Continuing the active output does not authorize starting an unknown next source.
    final override val capabilities: PlayerCapabilities
        get() = provider.adapter.capabilities.copy(background = selected?.capabilities?.background == true)
    final override val canStartInBackground: Boolean
        get() = provider.adapter.canStartInBackground && direct.adapter.canStartInBackground

    val surface = PlayerSurface<C>(
        onAttach = { target ->
            if (!released && container !== target) {
                val mounted = current?.output?.surface
                container?.let { mounted?.detach(it) }
                container = target
                mounted?.attach(target)
            }
        },
        onDetach = { target ->
            if (container === target) {
                container = null
                current?.output?.surface?.detach(target)
            }
        },
    )

    private fun subscribe(output: PlayerOutput<C>) = output.adapter.observe { frame ->
        val attempt = current
        if (attempt?.output === output && attempt.generation == frame.generation) {
            for (observer in observers.toList()) {
                if (current !== attempt) break
                observer(frame)
            }
        }
    }

    private val unsubscribeProvider = subscribe(provider)
    private val unsubscribeDirect = subscribe(direct)

    override fun observe(listener: (PlayerFrame) -> Unit): () -> Unit {
        check(!released)
        observers.add(listener)
        return { observers.remove(listener) }
    }

    override fun snapshot(): PlayerFrame? {
        val attempt = current ?: return null
        return attempt.output.adapter.snapshot()?.takeIf { it.generation == attempt.generation }
    }

    override suspend fun load(request: PlayerRequest): PlayerFrame {
        check(!released)
        currentCoroutineContext().ensureActive()
        stop()
        val preferDirect = request.playlist == null && direct.adapter.capabilities.video &&
            hasDirectSource(request.contentId)
        var output = if (preferDirect) direct else provider
        while (true) {
            val attempt = Attempt(output, request.generation)
            current = attempt
            try {
                container?.let(output.surface::attach)
                val frame = output.adapter.load(request)
                currentCoroutineContext().ensureActive()
                if (current !== attempt) throw CancellationException("Superseded player load")
                return frame // MEDIA validates the confirmation before committing the session.
            } catch (failure: Exception) {
                if (current !== attempt) throw CancellationException("Superseded player load")
                stop()
                currentCoroutineContext().ensureActive()
                if (failure !is PlayerFailure || output !== direct || !provider.adapter.capabilities.video) {
                    throw failure
                }
                output = provider
            }
        }
    }

    override fun cancelLoad(generation: Long) {
        val attempt = current ?: return
        if (attempt.generation != generation) return
        current = null
        container?.let(attempt.output.surface::detach)
        attempt.output.adapter.cancelLoad(generation)
    }

    override fun pause() { selected?.pause() }
    override fun resume() { selected?.resume() }
    override fun seek(position: Long) { selected?.seek(position) }

    override suspend fun advance(action: Action): PlayerFrame =
        selected?.advance(action) ?: throw PlayerFailure("Нет активного плеера")

    override fun stop() {
        val attempt = current ?: return
        current = null
        container?.let(attempt.output.surface::detach)
        attempt.output.adapter.stop()
    }

    override fun release() {
        if (released) return
        released = true
        stop()
        container = null
        observers.clear()
        unsubscribeProvider()
        unsubscribeDirect()
        try {
            direct.adapter.release()
        } finally {
            provider.adapter.release()
        }
    }
}
