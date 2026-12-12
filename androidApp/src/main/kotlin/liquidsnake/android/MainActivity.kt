package liquidsnake.android

import android.os.Bundle
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import coil.compose.AsyncImage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import liquidsnake.Action
import liquidsnake.Address
import liquidsnake.Command
import liquidsnake.ContentKind
import liquidsnake.ContentRow
import liquidsnake.Group
import liquidsnake.Input
import liquidsnake.LoadState
import liquidsnake.MediaView
import liquidsnake.PlayerSurface
import liquidsnake.Rejected
import liquidsnake.Ui

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val host = application as LiquidSnakeHost
        setContent {
            MaterialTheme {
                var ui by remember { mutableStateOf<Ui?>(null) }
                var failure by remember { mutableStateOf(false) }
                LaunchedEffect(host) {
                    try {
                        ui = host.ui()
                    } catch (error: CancellationException) {
                        throw error
                    } catch (_: Exception) {
                        failure = true
                    }
                }
                val display = ui
                if (display != null) LiquidSnake(display, host.surface)
                else Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    if (failure) Text("Не удалось запустить Liquid Snake") else CircularProgressIndicator()
                }
            }
        }
    }
}

private val roots = listOf("HOME", "SHORTS", "SUBSCRIPTIONS", "SEARCH", "SETTINGS")
private val rootLabels = listOf("Главная", "Shorts", "Подписки", "Поиск", "Настройки")

@Composable
private fun LiquidSnake(ui: Ui, surface: PlayerSurface<FrameLayout>) {
    val control by ui.navigation.collectAsState()
    val feed by ui.collections.collectAsState()
    val media by ui.playback.collectAsState()
    val search by ui.query.collectAsState()
    val nav = control.navigation
    val commands = control.commands
    val screen = rememberCoroutineScope()
    var result by remember(nav.scope) { mutableStateOf<String?>(null) }
    var activation by remember { mutableStateOf(0L) }
    var draft by rememberSaveable { mutableStateOf("") }
    fun activate(command: Command, input: Input? = null) {
        val current = ++activation
        result = null
        screen.launch {
            val outcome = ui.activate(command, input)
            if (current == activation) result = (outcome as? Rejected)?.reason
        }
    }
    val back = commands.find { it.offer.action == Action.BACK }
    BackHandler(enabled = back != null) { back?.let { activate(it) } }
    val navItems = commands.filter { it.offer.group == Group.NAV_BAR }
    val c = feed.collection
    val playerActions = commands.filter { it.offer.group == Group.PLAYER }
    val commentActions = commands.filter { it.offer.action in commentControls }
    val collectionActions = commands.filter { it.offer.action in collectionControls }
    val title = when (nav.context) {
        "WATCH" -> feed.current?.title?.ifBlank { null } ?: "Видео"
        "SHORT_VIEW" -> "Shorts"
        else -> c?.channel?.name?.ifBlank { null } ?: rootLabels.getOrElse(roots.indexOf(nav.root)) { "Liquid Snake" }
    }
    Scaffold(bottomBar = {
        if (nav.modal == null) {
            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 8.dp)) {
                roots.forEachIndexed { index, root ->
                    val command = navItems.find { it.offer.contentId == root }
                    TextButton(onClick = { command?.let { activate(it) } }, enabled = command != null) {
                        Text(rootLabels[index])
                    }
                }
            }
        }
    }) { padding ->
        Column(Modifier.fillMaxSize().padding(padding).padding(horizontal = 12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                back?.let { TextButton(onClick = { activate(it) }) { Text("Назад") } }
                Text(title, style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(vertical = 8.dp))
            }
            if (nav.context == "SEARCH") {
                val query = commands.find { it.offer.action == Action.QUERY }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(draft, { draft = it }, Modifier.weight(1f), label = { Text("Запрос") }, singleLine = true)
                    Button(onClick = { query?.let { activate(it, Input.Text(draft)) } }, enabled = query != null) { Text("Найти") }
                }
                search.pending?.let { Text("Поиск «$it»") }
                if (search.query.isNotEmpty()) Text("Результаты для «${search.query}»")
                search.error?.let { ErrorText(it) }
            }
            if (nav.context == "SETTINGS") {
                val settings by ui.settings.collectAsState()
                commands.filter { it.offer.group == Group.SETTINGS }.forEach { command ->
                    val enabled = (settings[command] as? Input.Toggle)?.enabled ?: return@forEach
                    val label = when {
                        command.offer.binding?.owner != Address.MEDIA -> command.offer.action.name
                        command.offer.action == Action.PIP_ENABLED -> "Мини-плеер"
                        command.offer.action == Action.AUTOPLAY -> "Автовоспроизведение"
                        else -> command.offer.action.name
                    }
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text(label)
                        Switch(enabled, { activate(command, Input.Toggle(it)) })
                    }
                }
            }
            val showPlayer = nav.modal != null || media.active != null || media.pendingId != null
            if (showPlayer) {
                AndroidView(
                    factory = { context -> FrameLayout(context).also(surface::attach) },
                    modifier = Modifier.fillMaxWidth().height(if (nav.modal != null || feed.shortsIndex != null) 220.dp else 200.dp),
                    onReset = null,
                    onRelease = surface::detach,
                    update = surface::attach,
                )
                PlayerControls(ui, media, playerActions, { activate(it) }, { command, position -> activate(command, Input.Position(position)) })
            }
            if (feed.shortsIndex != null && feed.shortsCount > 0) Text("Shorts ${feed.shortsIndex!! + 1} / ${feed.shortsCount}")
            c?.menus?.forEach { menu ->
                Row(Modifier.horizontalScroll(rememberScrollState())) {
                    menu.sections.forEach { section ->
                        val command = commands.find { it.offer.action == Action.SELECT_SECTION && it.offer.contentId == section.id }
                        TextButton(onClick = { command?.let { activate(it) } }, enabled = command != null) { Text(section.label) }
                    }
                }
            }
            if (c?.state == LoadState.LOADING || feed.comments?.state == LoadState.LOADING) {
                CircularProgressIndicator(Modifier.padding(6.dp).size(22.dp))
            }
            c?.error?.let { ErrorText(it) }
            feed.comments?.error?.let { ErrorText(it) }
            media.error?.let { ErrorText(it) }
            result?.takeUnless { it == c?.error || it == media.error || it == search.error }?.let { ErrorText(it) }
            val rows = feed.comments?.rows ?: if (feed.shortsIndex != null) {
                listOfNotNull(c?.rows?.getOrNull(feed.shortsIndex ?: 0))
            } else c?.rows.orEmpty()
            val actionsByContent = remember(commands) { commands.filter { it.offer.contentId != null }.groupBy { it.offer.contentId } }
            LazyColumn(Modifier.fillMaxWidth().weight(1f)) {
                if (!showPlayer || nav.context == "WATCH") {
                    c?.channel?.description?.takeIf { it.isNotBlank() }?.let { description ->
                        item { Text(description, Modifier.padding(vertical = 8.dp)) }
                    }
                }
                if (nav.context == "WATCH") {
                    feed.current?.channelId?.let { id ->
                        val channel = actionsByContent[id]?.find { it.offer.action == Action.OPEN_CHANNEL }
                        if (channel != null) item {
                            TextButton(onClick = { activate(channel) }) { Text(feed.current?.channelName.orEmpty().ifBlank { "Канал" }) }
                        }
                    }
                }
                if (commentActions.isNotEmpty()) {
                    item {
                        Row(Modifier.horizontalScroll(rememberScrollState())) {
                            commentActions.filter { it.offer.action in setOf(Action.OPEN_COMMENTS, Action.CLOSE_COMMENTS) }.forEach {
                                val count = feed.commentsCount
                                ActionButton(it, { activate(it) }, if (it.offer.action == Action.OPEN_COMMENTS && count != null)
                                    "Комментарии ($count)" else null)
                            }
                        }
                    }
                }
                items(rows, key = { it.id }) { item ->
                    val select = actionsByContent[item.id]?.find { it.offer.action in setOf(Action.PLAY, Action.PLAY_PLAYLIST) }
                    val author = actionsByContent[item.channelId]?.find { it.offer.action == Action.OPEN_CHANNEL }
                    RowContent(item, select?.let { { activate(it) } }, author?.let { { activate(it) } })
                }
                item {
                    Row(Modifier.horizontalScroll(rememberScrollState())) {
                        if (feed.comments == null) collectionActions.forEach { ActionButton(it, { activate(it) }) }
                        else commentActions.filter { it.offer.action !in setOf(Action.OPEN_COMMENTS, Action.CLOSE_COMMENTS) }
                            .forEach { ActionButton(it, { activate(it) }) }
                    }
                }
            }
        }
    }
}

@Composable
private fun PlayerControls(ui: Ui, media: MediaView, actions: List<Command>, activate: (Command) -> Unit,
                           seek: (Command, Long) -> Unit) {
    val session = media.active
    val seekCommand = actions.find { it.offer.action == Action.SEEK }
    if (session != null) {
        Text(session.state.name, Modifier.testTag("playback-state"))
        if (session.duration > 0) Timeline(ui, session.sessionId, session.duration, seekCommand, seek)
    }
    if (media.pendingId != null) Text("Загрузка видео")
    Row(Modifier.horizontalScroll(rememberScrollState())) {
        actions.filter { it.offer.action != Action.SEEK }.forEach { ActionButton(it, { activate(it) }) }
    }
}

@Composable
private fun Timeline(ui: Ui, session: Long, duration: Long, command: Command?, seek: (Command, Long) -> Unit) {
    val position by ui.positions.collectAsState()
    var draft by remember(session) { mutableStateOf<Float?>(null) }
    val value = position.takeIf { it.sessionId == session }?.milliseconds ?: 0
    Slider(value = (draft ?: value.toFloat()).coerceIn(0f, duration.toFloat()),
        onValueChange = { draft = it }, onValueChangeFinished = {
            if (draft != null && command != null) seek(command, draft!!.toLong())
            draft = null
        }, enabled = command != null, valueRange = 0f..duration.toFloat())
    Text("${formatTime(value)} / ${formatTime(duration)}", Modifier.testTag("playback-position"))
}

private fun formatTime(milliseconds: Long): String {
    val seconds = milliseconds / 1_000
    return "${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}"
}

@Composable
private fun RowContent(row: ContentRow, play: (() -> Unit)?, openChannel: (() -> Unit)?) {
    val label = row.title.ifBlank { if (row.kind == ContentKind.COMMENT) row.author else row.id }
    Column(Modifier.fillMaxWidth().padding(vertical = 6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            row.thumbnail?.let {
                AsyncImage(model = it, contentDescription = null, modifier = Modifier.width(92.dp).height(56.dp),
                    contentScale = ContentScale.Crop)
            }
            if (play != null) TextButton(onClick = play) { Text(label) }
            else Text(label, Modifier.padding(horizontal = 6.dp))
        }
        if (row.channelName.isNotBlank()) {
            if (openChannel != null) TextButton(onClick = openChannel) { Text(row.channelName) }
            else Text(row.channelName)
        }
        if (row.text.isNotBlank()) Text(row.text)
        if (row.countText.isNotBlank()) Text(row.countText)
        if (row.published.isNotBlank()) Text(row.published)
        row.images.forEach {
            AsyncImage(model = it, contentDescription = null, modifier = Modifier.fillMaxWidth().height(160.dp),
                contentScale = ContentScale.Fit)
        }
    }
    HorizontalDivider()
}

private val commentControls = setOf(Action.OPEN_COMMENTS, Action.CLOSE_COMMENTS, Action.MORE_COMMENTS, Action.RETRY_COMMENTS)
private val collectionControls = setOf(Action.REFRESH, Action.LOAD_MORE, Action.RETRY, Action.START_SHORTS)

@Composable
private fun ActionButton(command: Command, click: () -> Unit, label: String? = null) {
    val text = label ?: when (command.offer.action) {
        Action.REFRESH -> "Обновить"
        Action.LOAD_MORE, Action.MORE_COMMENTS -> "Ещё"
        Action.RETRY, Action.RETRY_COMMENTS, Action.RETRY_PLAYBACK -> "Повторить"
        Action.START_SHORTS -> "Смотреть Shorts"
        Action.OPEN_COMMENTS -> "Комментарии"
        Action.CLOSE_COMMENTS -> "Закрыть комментарии"
        Action.EXPAND -> "Развернуть"
        Action.PAUSE -> "Пауза"
        Action.RESUME -> "Продолжить"
        Action.STOP -> "Стоп"
        Action.RESTORE -> "Вернуть видео"
        Action.NEXT -> "Следующее"
        Action.PREVIOUS -> "Предыдущее"
        else -> command.offer.action.name
    }
    TextButton(onClick = click) { Text(text) }
}

@Composable
private fun ErrorText(error: String) = Text(error, color = MaterialTheme.colorScheme.error)
