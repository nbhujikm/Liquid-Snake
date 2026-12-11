import { mountUI } from './browser.mjs';

const labels = {
  HOME: 'Главная', SUBSCRIPTIONS: 'Подписки', LOAD_MORE: 'Подгрузить', REFRESH: 'Обновить', SHORTS: 'Shorts', SEARCH: 'Поиск', SETTINGS: 'Настройки',
  OPEN_COMMENTS: 'Открыть комментарии', CLOSE_COMMENTS: 'Закрыть комментарии', LOAD_MORE_COMMENTS: 'Ещё комментарии', RETRY_COMMENTS: 'Повторить загрузку комментариев',
  PLAY_PLAYLIST: 'Воспроизвести плейлист', NEXT: 'Следующий ролик', PREVIOUS: 'Предыдущий ролик',
  RETRY_STREAM: 'Повторить загрузку потока', BACK: 'Назад', PAUSE: 'Пауза', RESUME: 'Продолжить', STOP: 'Остановить',
  EXPAND: 'Развернуть плеер', RESTORE: 'Вернуть предыдущее видео',
};

export class BrowserUI {
  connect(registry) {
    this.control = registry.get('CONTROL');
    this.feed = registry.get('FEED');
    this.media = registry.get('MEDIA');
    this.search = registry.get('SEARCH');
    this.net = registry.get('NET');
    this.supervisor = registry.get('SUPERVISOR');
  }

  init() {
    const {control, feed, media, search,net} = this;
    this.main = document.querySelector('main');
    this.template = this.main.cloneNode(true);
    function describe(command) {
      switch (command.action) {
        case 'PLAY': {
          const data = feed.metadata(command.contentId);
          return { label: data?.title || 'Видео', channelId: data.channelId,
            channelName: data.channelName, channelAvatar:feed.channelInfo(data.channelId)?.avatar, kind: data.kind, thumbnail: data.thumbnail, href: '#video-' + command.contentId };
        }
        case 'NEXT':
        case 'PREVIOUS':
          return {label:media.session?.kind==='short'?(command.action==='NEXT'?'Следующий Shorts':'Предыдущий Shorts'):labels[command.action]};
        case 'OPEN_CHANNEL': {
          const channel=feed.channelInfo(command.contentId),row=feed.metadata(command.contentId);
          return {label:channel?.name??row?.title??'Канал',kind:row?.kind,channelAvatar:channel?.avatar};
        }
        case 'AUTH_LOGIN': return {label:net.session?.configured?'Войти через Google':'Войти через Google (требуется настройка OAuth)'};
        case 'AUTH_LOGOUT': return {label:'Выйти из Google · '+(net.session?.account?.name??'Аккаунт')};
        case 'QUERY':
          return { label: 'Найти', field: { label: 'Поиск по названию или ID', type: 'search', value: search.query } };
        case 'SEEK':
          return { label: 'Перейти', field: { label: 'Позиция в секундах', type: 'number', value: media.session.position } };
        case 'AUTOPLAY':
          return {label:media.config.autoplay?'Отключить автовоспроизведение рекомендаций':'Включить автовоспроизведение рекомендаций',parameters:!media.config.autoplay};
        case 'PIP_ENABLED':
          return {label:media.config.pip?'Отключить мини-плеер':'Включить мини-плеер',parameters:!media.config.pip};
        default:
          return { label: labels[command.action] ?? command.action };
      }
    }

    function sessionView() {
      const session = media.session;
      if (!session) return media.playbackError && {id:media.playbackError.contentId, state:'ERROR', playbackError:media.playbackError};
      return { ...session, playbackError: media.playbackError, title: feed.metadata(session.id)?.title || 'Видео' };
    }
    this.ui = mountUI(control, {
      context: document.querySelector('#context'), commands: document.querySelector('#commands'),
      result: document.querySelector('#result'), player: document.querySelector('#player'),
    }, describe, sessionView, () => feed.activeContainer, () => {
      const id = feed.collection()?.requestContext.contentId;
      return id ? { id, title: feed.metadata(id)?.title || 'Видео',
        sessionId: media.session?.id, comments: feed.comments(), channelId: feed.metadata(id)?.channelId, channelName: feed.metadata(id)?.channelName, channelAvatar:feed.channelInfo(feed.metadata(id)?.channelId)?.avatar } : null;
    }, () => feed.channel(), () => feed.shortsView(), () => feed.sectionMenus());
    media.attachSurface(this.ui.mediaSurface);
    this.unsubscribeMedia = media.subscribeSession(event => {
      if (event.type === 'position') this.ui?.refreshPosition();
      else this.ui?.refresh();
    }, error => this.supervisor.report('UI', error));
  }

  lifecycle(visible) { this.ui?.lifecycle(visible); }

  dispose() {
    this.unsubscribeMedia?.();
    this.media?.detachSurface();
    this.ui?.dispose();
    if (this.template) this.main.replaceWith(this.template);
    this.ui = this.main = this.template = null;
  }
}
