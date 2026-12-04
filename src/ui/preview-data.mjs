// UI-only fixtures. Not FEED metadata, not NET responses or real YouTube comments.
const channels = ['Горизонт', 'ТехноЛаб', 'Мастерская', 'Кадр', 'Орбита', 'Север'];

export function previewMetadata(id) {
  const n = Number(String(id ?? '').match(/\d+$/)?.[0] ?? 0);
  if (!n) return { channel: 'Канал не указан', initials: '—' };
  const index = (n - 1) % channels.length;
  const channel = channels[index];
  return {
    channel, initials: channel.slice(0, 2).toUpperCase(),
  };
}
