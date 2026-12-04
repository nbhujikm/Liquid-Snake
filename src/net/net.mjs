const catalog = Array.from({ length: 12 }, (_, i) => Object.freeze({
  id: 'VID' + (i + 1), title: 'Видео ' + (i + 1),
}));

// Local adapter. Each async call has its own request and cancellation context.
export class Net {
  async request(source, operation, value, signal) {
    await Promise.resolve();
    signal?.throwIfAborted();
    if (source === 'FEED' && operation === 'batch') {
      const offset = (value * 3) % catalog.length;
      return catalog.slice(offset, offset + 3);
    }
    if (source === 'SEARCH' && operation === 'query') {
      const term = value.trim().toLowerCase();
      return catalog.filter(row => (row.id + ' ' + row.title).toLowerCase().includes(term));
    }
    if (source === 'MEDIA' && operation === 'stream') {
      if (!catalog.some(row => row.id === value)) throw new Error('Неизвестное видео');
      return { id: value, duration: 120 };
    }
    throw new Error('Неизвестный запрос NET');
  }
}
