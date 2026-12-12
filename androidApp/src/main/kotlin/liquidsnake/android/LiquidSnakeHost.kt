package liquidsnake.android

import android.app.Application as AndroidApplication
import android.content.Context
import android.widget.FrameLayout
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import liquidsnake.Application
import liquidsnake.HttpsReply
import liquidsnake.LifecycleSource
import liquidsnake.NetworkTransport
import liquidsnake.PlayerSurface
import liquidsnake.Storage
import liquidsnake.Ui
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

internal class LiquidSnakeHost : AndroidApplication() {
    private val hostScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    internal lateinit var surface: PlayerSurface<FrameLayout>
        private set
    private lateinit var startup: kotlinx.coroutines.Deferred<Application>

    override fun onCreate() {
        super.onCreate()
        val player = YouTubePlayer(this)
        surface = PlayerSurface(player::attachSurface, player::detachSurface)
        startup = hostScope.async {
            Application.create(Dispatchers.Main.immediate, AndroidStorage(this@LiquidSnakeHost),
                YouTubeHttps(), player, ProcessVisibility())
        }
    }

    suspend fun ui(): Ui = startup.await().ui

    override fun onTerminate() {
        hostScope.async {
            try { startup.await().close() } finally { hostScope.cancel() }
        }
        super.onTerminate()
    }
}

private class AndroidStorage(context: Context) : Storage {
    private val data = context.getSharedPreferences("settings", Context.MODE_PRIVATE)

    override suspend fun read(key: String): String? = withContext(Dispatchers.IO) { data.getString(key, null) }

    override suspend fun write(key: String, value: String) = withContext(Dispatchers.IO) {
        if (!data.edit().putString(key, value).commit()) throw IOException("Settings write failed")
    }
}

private class ProcessVisibility : LifecycleSource {
    override fun subscribe(listener: (Boolean) -> Unit): () -> Unit {
        val lifecycle = ProcessLifecycleOwner.get().lifecycle
        val observer = object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) { listener(true) }
            override fun onStop(owner: LifecycleOwner) { listener(false) }
        }
        lifecycle.addObserver(observer)
        if (!lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) listener(false)
        return { lifecycle.removeObserver(observer) }
    }
}

internal class YouTubeHttps : NetworkTransport {
    private val client = OkHttpClient.Builder().callTimeout(20, TimeUnit.SECONDS).build()

    override suspend fun request(url: String, headers: Map<String, String>, body: String?): HttpsReply =
        suspendCancellableCoroutine { continuation ->
            val request = Request.Builder().url(url).apply {
                headers.forEach { (key, value) -> header(key, value) }
                if (body != null) post(body.toRequestBody("application/json".toMediaType()))
            }.build()
            val call = client.newCall(request)
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) { continuation.resumeWithException(e) }
                override fun onResponse(call: Call, response: Response) {
                    val reply = try {
                        response.use { HttpsReply(it.code, it.body?.string().orEmpty()) }
                    } catch (e: IOException) {
                        continuation.resumeWithException(e)
                        return
                    }
                    continuation.resume(reply)
                }
            })
        }

    override fun release() {
        client.dispatcher.cancelAll()
        client.connectionPool.evictAll()
        client.dispatcher.executorService.shutdown()
    }
}
