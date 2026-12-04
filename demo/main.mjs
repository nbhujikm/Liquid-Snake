import { createApplication } from '../src/application.mjs';
import { mountUI } from '../src/ui/browser.mjs';

const labels = {
  HOME: 'Главная', SUBSCRIPTIONS: 'Подписки', LOAD_MORE: 'Подгрузить', REFRESH: 'Обновить', SHORTS: 'Shorts', SEARCH: 'Открыть поиск', SETTINGS: 'Настройки',
  BACK: 'Назад', PAUSE: 'Пауза', RESUME: 'Продолжить', STOP: 'Остановить',
  PIP: 'Свернуть в PiP', EXPAND: 'Развернуть плеер', RESTORE: 'Вернуть предыдущее видео',
};

async function start() {
  const { control, feed, media, search, supervisor, registry } = await createApplication(localStorage);
  function describe(command) {
    switch (command.action) {
      case 'PLAY':
        return { label: feed.metadata(command.contentId).title + ' · ' + command.contentId,
          href: '#video-' + command.contentId };
      case 'QUERY':
        return { label: 'Найти', field: { label: 'Поиск по названию или ID', type: 'search', value: search.query } };
      case 'SEEK':
        return { label: 'Перейти', field: { label: 'Позиция в секундах', type: 'number', value: media.session.position } };
      case 'BACKGROUND':
        return { label: media.config.background ? 'Отключить фоновое воспроизведение' : 'Включить фоновое воспроизведение',
          parameters: !media.config.background };
      default:
        return { label: labels[command.action] ?? command.action };
    }
  }

  function sessionView() {
    const session = media.session;
    if (!session) return '';
    const state = session.state === 'PAUSED' ? 'Пауза' : 'Воспроизведение';
    return `Тестовый плеер · ${session.id} · ${state} · ${session.position} / ${session.duration} с`;
  }
  registry.register('UI', mountUI(control, {
    context: document.querySelector('#context'), commands: document.querySelector('#commands'),
    result: document.querySelector('#result'), player: document.querySelector('#player'),
  }, describe, sessionView, () => feed.activeContainer, () => {
    const id = feed.collection()?.requestContext.contentId;
    return id ? { id, title: (feed.metadata(id)?.title ?? id) + ' · ' + id,
      sessionId: media.session?.id } : null;
  }));
  const updateVisibility = () => supervisor.lifecycle(!document.hidden);
  updateVisibility();
  document.addEventListener('visibilitychange', updateVisibility);
}

start().catch(error => { document.querySelector('#result').textContent = 'Ошибка запуска: ' + error.message; });
