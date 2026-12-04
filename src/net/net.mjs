const catalog = Array.from({ length: 12 }, (_, i) => Object.freeze({
  id: 'VID' + (i + 1), title: 'Видео ' + (i + 1), kind: 'video',
}));
const shorts = Array.from({ length: 12 }, (_, i) => Object.freeze({
  id: 'SHORT' + (i + 1), title: 'Shorts ' + (i + 1), kind: 'short',
}));
const all = [...catalog, ...shorts];

function collection(context) {
  switch (context.kind) {
    case 'home': return catalog;
    case 'subscriptions': return [...catalog].reverse();
    case 'shorts': return shorts;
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
  const prefix = context.kind + ':' + (context.contentId ?? '') + ':';
  let offset = 0;
  if (continuation !== undefined) {
    if (typeof continuation !== 'string' || !continuation.startsWith(prefix)) throw new Error('Invalid continuation context');
    offset = Number(continuation.slice(prefix.length));
    if (!Number.isInteger(offset) || offset < 0 || offset >= rows.length) throw new Error('Invalid continuation offset');
  }
  const next = offset + 3;
  return { rows: rows.slice(offset, next), continuation: next < rows.length ? prefix + next : null };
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
