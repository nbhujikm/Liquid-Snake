import { createApplication } from '../src/application.mjs';
import { mountUI } from '../src/ui/browser.mjs';

const labels = {
  HOME: 'Главная', SUBSCRIPTIONS: 'Подписки', LOAD_MORE: 'Подгрузить', REFRESH: 'Обновить', SHORTS: 'Shorts', SEARCH: 'Открыть поиск', SETTINGS: 'Настройки',
  OPEN_COMMENTS: 'Открыть комментарии', CLOSE_COMMENTS: 'Закрыть комментарии', LOAD_MORE_COMMENTS: 'Ещё комментарии', RETRY_COMMENTS: 'Повторить загрузку комментариев',
  NEXT: 'Следующий ролик', PREVIOUS: 'Предыдущий ролик',
  RETRY_STREAM: 'Повторить загрузку потока', BACK: 'Назад', PAUSE: 'Пауза', RESUME: 'Продолжить', STOP: 'Остановить',
  EXPAND: 'Развернуть плеер', RESTORE: 'Вернуть предыдущее видео',
};

async function start() {
  const { control, feed, media, search, supervisor, registry } = await createApplication(localStorage);
  function describe(command) {
    switch (command.action) {
      case 'PLAY': {
        const data = feed.metadata(command.contentId);
        return { label: data.title + ' · ' + command.contentId, channelId: data.channelId,
          channelName: data.channelName, kind: data.kind, href: '#video-' + command.contentId };
      }
      case 'NEXT':
      case 'PREVIOUS':
        return {label:media.session?.kind==='short'?(command.action==='NEXT'?'Следующий Shorts':'Предыдущий Shorts'):labels[command.action]};
      case 'OPEN_CHANNEL':
        return {label: feed.channelInfo(command.contentId)?.name ?? command.contentId};
      case 'QUERY':
        return { label: 'Найти', field: { label: 'Поиск по названию или ID', type: 'search', value: search.query } };
      case 'SEEK':
        return { label: 'Перейти', field: { label: 'Позиция в секундах', type: 'number', value: media.session.position } };
      case 'PIP_ENABLED':
        return {label:media.config.pip?'Отключить мини-плеер':'Включить мини-плеер',parameters:!media.config.pip};
      case 'BACKGROUND':
        return { label: media.config.background ? 'Отключить фоновое воспроизведение' : 'Включить фоновое воспроизведение',
          parameters: !media.config.background };
      default:
        return { label: labels[command.action] ?? command.action };
    }
  }

  function sessionView() {
    const session = media.session;
    if (!session) return null;
    return { ...session, playbackError: media.playbackError, title: feed.metadata(session.id)?.title ?? session.id };
  }
  registry.register('UI', mountUI(control, {
    context: document.querySelector('#context'), commands: document.querySelector('#commands'),
    result: document.querySelector('#result'), player: document.querySelector('#player'),
  }, describe, sessionView, () => feed.activeContainer, () => {
    const id = feed.collection()?.requestContext.contentId;
    return id ? { id, title: (feed.metadata(id)?.title ?? id) + ' · ' + id,
      sessionId: media.session?.id, comments: feed.comments(), channelId: feed.metadata(id)?.channelId, channelName: feed.metadata(id)?.channelName } : null;
  }, () => feed.channel(), () => feed.shortsView(), () => feed.sectionMenus()));
  const updateVisibility = () => supervisor.lifecycle(!document.hidden);
  updateVisibility();
  document.addEventListener('visibilitychange', updateVisibility);
}

start().catch(error => { document.querySelector('#result').textContent = 'Ошибка запуска: ' + error.message; });
