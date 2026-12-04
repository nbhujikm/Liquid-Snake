const channels = ['Горизонт', 'ТехноЛаб', 'Мастерская'].map((name, i) => Object.freeze({
  id: 'CHANNEL' + (i + 1), name, handle: '@channel' + (i + 1),
  description: 'Демонстрационный канал ' + name, subscribers: (i + 1) * 1200,
}));
function author(index) {
  const channel = channels[index % channels.length];
  return { channelId: channel.id, channelName: channel.name };
}
const catalog = Array.from({ length: 12 }, (_, i) => Object.freeze({
  id: 'VID' + (i + 1), title: 'Видео ' + (i + 1), kind: 'video', ...author(i),
}));
const shorts = Array.from({ length: 12 }, (_, i) => Object.freeze({
  id: 'SHORT' + (i + 1), title: 'Shorts ' + (i + 1), kind: 'short', ...author(i),
}));
const all = [...catalog, ...shorts];

// Local TOP fixture: ordered by likes for this prototype, not a real YouTube ranking.
const authors = ['Анна','Илья','Мария','Денис','Ольга','Артём'];
const messages = ['Интересный выпуск!','Спасибо за объяснение.','Хорошая подборка.','Хочу увидеть продолжение.','Отличная работа.','Сохранил на потом.'];
function commentsFor(id) {
  const index = catalog.findIndex(row => row.id === id);
  if (index < 0) throw new Error('Unknown comments context');
  return Array.from({length: 6}, (_, i) => ({
    id: id + ':COMMENT:' + (i + 1), author: authors[(index + i) % authors.length],
    text: messages[(index + i * 2) % messages.length] + ' · ' + id,
    likes: (6 - i) * 17 + index,
  }));
}

function collection(context) {
  switch (context.kind) {
    case 'home': return catalog;
    case 'subscriptions': return [...catalog].reverse();
    case 'shorts': return shorts;
    case 'comments': return commentsFor(context.contentId);
    case 'channel': {
      if (!channels.some(c => c.id === context.channelId)) throw Error('Unknown channel context');
      return catalog.filter(row => row.channelId === context.channelId);
    }
    case 'watch': {
      const at = catalog.findIndex(row => row.id === context.contentId);
      if (at < 0) throw new Error('Unknown recommendation context');
      return [...catalog.slice(at + 1), ...catalog.slice(0, at)];
    }
    default: throw new Error('Unknown collection context');
  }
}

function page(context, continuation) {
  const rows = collection(context);
  const prefix = context.kind + ':' + (context.contentId ?? context.channelId ?? '') + ':';
  let offset = 0;
  if (continuation !== undefined) {
    if (typeof continuation !== 'string' || !continuation.startsWith(prefix)) throw new Error('Invalid continuation context');
    offset = Number(continuation.slice(prefix.length));
    if (!Number.isInteger(offset) || offset < 0 || offset >= rows.length) throw new Error('Invalid continuation offset');
  }
  const next = offset + 3;
  const result = { rows: rows.slice(offset, next), continuation: next < rows.length ? prefix + next : null };
  if (context.kind === 'channel' && continuation === undefined) {
    result.channel = channels.find(c => c.id === context.channelId);
  }
  if (context.kind === 'watch' && continuation === undefined) {
    const comments = commentsFor(context.contentId);
    result.comments = { count: comments.length, preview: comments[0],
      requestContext: { kind: 'comments', contentId: context.contentId, sort: 'TOP' } };
  }
  return result;
}

// Local adapter: no external service, authentication or media stream.
export class Net {
  async request(source, operation, value, signal) {
    await Promise.resolve();
    signal?.throwIfAborted();
    if (source === 'FEED' && operation === 'collection') return page(value.context);
    if (source === 'FEED' && operation === 'continuation') return page(value.context, value.continuation);
    if (source === 'SEARCH' && operation === 'query') {
      const term = value.trim().toLowerCase();
      return all.filter(row => (row.id + ' ' + row.title).toLowerCase().includes(term));
    }
    if (source === 'MEDIA' && operation === 'stream') {
      const id = typeof value === 'string' ? value : value.id;
      if (!all.some(row => row.id === id)) throw new Error('Неизвестное видео');
      return { id, duration: 120 };
    }
    throw new Error('Неизвестный запрос NET');
  }
}
