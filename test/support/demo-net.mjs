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
  id: 'SHORT' + (i + 1), title: 'Shorts ' + (i + 1), kind: 'short', ...author(i % 2 === 0 ? 0 : 2),
}));
const all = [...catalog, ...shorts];

// The adapter supplies available tabs and their request contexts, not the UI.
function channelSections(channelId) {
  if (!channels.some(c => c.id === channelId)) throw Error('Unknown channel context');
  const available = channelId === 'CHANNEL1' ? ['home','videos','shorts','playlists','posts'] :
    channelId === 'CHANNEL2' ? ['home','videos','playlists'] : ['home','videos','shorts'];
  const labels = {home:'Главная', videos:'Видео', shorts:'Shorts', playlists:'Плейлисты', posts:'Записи'};
  return available.map(id => ({id, label: labels[id], presentation:id==='shorts'?'shorts':null, requestContext: id === 'home' ?
    {kind:'channel',channelId} : {kind:'channel_tab',channelId,section:id}}));
}
function channelTab(context) {
  const {channelId,section} = context;
  if (!channelSections(channelId).some(tab => tab.id === section && section !== 'home'))
    throw Error('Unknown channel section');
  const videos = catalog.filter(row => row.channelId === channelId);
  if (section === 'videos') return videos;
  if (section === 'shorts') return shorts.filter(row => row.channelId === channelId);
  if (section === 'playlists') return Array.from({length:2}, (_,i) => ({
    id: channelId + ':PLAYLIST:' + (i+1), kind:'playlist', title:'Подборка ' + (i+1),
    channelId, videoCount:2, channelName:channels.find(c=>c.id===channelId).name
  }));
  if (section === 'posts') return Array.from({length:4}, (_,i) => ({
    id: channelId + ':POST:' + (i+1), kind:'post', title:'Запись ' + (i+1),
    text:['Новый выпуск готовится.','Спасибо за поддержку!','Какие темы вам интересны?','Скоро новая подборка.'][i],
    channelId, channelName:channels.find(c=>c.id===channelId).name
  }));
  return [];
}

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

function searchRows(query) {
  const term = query.trim().toLowerCase();
  return all.filter(row => (row.id + ' ' + row.title).toLowerCase().includes(term));
}

function collection(context) {
  switch (context.kind) {
    case 'home': return catalog;
    case 'home_tab': return context.section==='discover'?catalog.filter((_,i)=>i%2===0):[];
    case 'subscriptions': return [...catalog].reverse();
    case 'shorts': return shorts;
    case 'short_library': {
      const current = shorts.find(item => item.id === context.contentId);
      if (!current) throw Error('Unknown Shorts library context');
      const source = context.sourceContext;
      let rows = [current];
      if (source?.kind === 'shorts') rows = shorts;
      if (source?.kind === 'channel_tab') rows = channelTab(source).filter(row => row.kind === 'short');
      if (source?.kind === 'search') rows = searchRows(source.query).filter(row => row.kind === 'short');
      const index = rows.findIndex(row => row.id === current.id);
      return index < 0 ? [current] : [...rows.slice(index), ...rows.slice(0, index)];
    }
    case 'comments': return commentsFor(context.contentId);
    case 'channel_tab': return channelTab(context);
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
  const prefix = context.kind + ':' + (context.contentId ?? context.channelId ?? '') + ':' + (context.section ? context.section + ':' : '');
  let offset = 0;
  if (continuation !== undefined) {
    if (typeof continuation !== 'string' || !continuation.startsWith(prefix)) throw new Error('Invalid continuation context');
    offset = Number(continuation.slice(prefix.length));
    if (!Number.isInteger(offset) || offset < 0 || offset >= rows.length) throw new Error('Invalid continuation offset');
  }
  const next = offset + 3;
  const result = { rows: rows.slice(offset, next), continuation: next < rows.length ? prefix + next : null };
  if(context.kind==='home' && continuation===undefined){
    result.sections=[{id:'all',label:'Все',requestContext:{kind:'home'}},
      {id:'discover',label:'Подборка',requestContext:{kind:'home_tab',section:'discover'}}];
    result.defaultSection='all';
  }
  if (context.kind === 'channel' && continuation === undefined) {
    result.channel = channels.find(c => c.id === context.channelId);
    result.sections = channelSections(context.channelId);
    result.defaultSection = result.sections[0].id;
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
      return searchRows(value);
    }
    if (source === 'MEDIA' && operation === 'stream') {
      const id = typeof value === 'string' ? value : value.id;
      if (!all.some(row => row.id === id)) throw new Error('Неизвестное видео');
      return { id, duration: 120 };
    }
    throw new Error('Неизвестный запрос NET');
  }
}
