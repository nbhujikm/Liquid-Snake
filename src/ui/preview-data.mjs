// UI-only fixtures. Not FEED metadata, not NET responses or real YouTube comments.
const channels = ['Горизонт', 'ТехноЛаб', 'Мастерская', 'Кадр', 'Орбита', 'Север'];
const authors = ['Анна', 'Илья', 'Мария', 'Денис', 'Ольга', 'Артём'];
const messages = ['Интересный выпуск!', 'Спасибо за объяснение.', 'Хорошая подборка.', 'Хочу увидеть продолжение.', 'Отличная работа.', 'Сохранил на потом.'];

export function previewMetadata(id) {
  const n = Number(String(id ?? '').match(/\d+$/)?.[0] ?? 0);
  if (!n) return { channel: 'Канал не указан', initials: '—', comments: [] };
  const index = (n - 1) % channels.length;
  const channel = channels[index];
  return {
    channel, initials: channel.slice(0, 2).toUpperCase(),
    comments: [0, 1].map(offset => ({
      author: authors[(index + offset) % authors.length],
      text: messages[(index + offset * 2) % messages.length] + ' · ' + id,
    })),
  };
}
