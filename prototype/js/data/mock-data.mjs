// Liquid Snake — Демонстрационные данные, палитры и генератор тестовых кадров. Не зависит от DOM.

const sampleQueries = ['iOS обзор', 'Liquid Glass', 'SwiftUI уроки', 'разработка приложений для iPhone',
  'дизайн мобильных приложений', 'анимации интерфейса', 'настройка iPhone', 'новые функции iOS'];


// Вымышленные метаданные для четырёх категорий.
const homeVideoSamples = [
  { label: 'iOS', title: 'Обзор iOS: что нового в интерфейсе', channel: 'Tech Review', initials: 'TR', views: '124 тыс.', age: '2 дня назад', duration: '12:48', category: 0, palette: 0 },
  { label: 'Liquid Glass', title: 'Как устроен Liquid Glass', channel: 'Design Notes', initials: 'DN', views: '86 тыс.', age: '4 дня назад', duration: '18:24', category: 0, palette: 1 },
  { label: 'Музыкальная сессия', title: 'Музыка для спокойного вечера', channel: 'Music Lab', initials: 'ML', views: '53 тыс.', age: '1 день назад', duration: '48:36', category: 1, palette: 2 },
  { label: 'Игровой обзор', title: 'Что интересного в мире игр', channel: 'Game Space', initials: 'GS', views: '42 тыс.', age: '5 часов назад', duration: '22:15', category: 2, palette: 3 },
  { label: 'Новости технологий', title: 'Главные события недели в мире технологий', channel: 'Tech Review', initials: 'TR', views: '98 тыс.', age: '3 часа назад', duration: '10:32', category: 3, palette: 0 },
  { label: 'SwiftUI', title: 'Создаём интерфейс приложения для iPhone', channel: 'Code Lab', initials: 'CL', views: '17 тыс.', age: 'неделю назад', duration: '24:16', category: 0, palette: 1 },
  { label: 'Live Session', title: 'Новая студийная запись', channel: 'Music Lab', initials: 'ML', views: '28 тыс.', age: '2 дня назад', duration: '36:08', category: 1, palette: 3 },
  { label: 'Геймплей', title: 'Первое знакомство с новой игрой', channel: 'Game Space', initials: 'GS', views: '63 тыс.', age: 'вчера', duration: '32:10', category: 2, palette: 2 },
  { label: 'Дайджест', title: 'Самое важное за сегодня', channel: 'News Desk', initials: 'ND', views: '75 тыс.', age: '1 час назад', duration: '08:42', category: 3, palette: 1 }
];

const homePalettes = [
  ['#dceeff', '#a9cee9', '#254f75'],
  ['#e8e2f7', '#c9c4ec', '#51426e'],
  ['#dceee5', '#a9cfbd', '#285e4a'],
  ['#f3e6d7', '#e2c4a5', '#704e35']
];


const searchVideoSamples = [
  { channel: 'Tech Review', initials: 'TR', views: '124 тыс.', age: '2 дня назад', duration: '12:48', palette: 0 },
  { channel: 'Design Notes', initials: 'DN', views: '86 тыс.', age: '4 дня назад', duration: '18:24', palette: 1 },
  { channel: 'Liquid Studio', initials: 'LS', views: '42 тыс.', age: 'неделю назад', duration: '24:16', palette: 2 },
  { channel: 'Code Lab', initials: 'CL', views: '17 тыс.', age: '2 недели назад', duration: '16:32', palette: 3 },
  { channel: 'Tech Review', initials: 'TR', views: '63 тыс.', age: 'месяц назад', duration: '09:45', palette: 0 },
  { channel: 'Design Notes', initials: 'DN', views: '28 тыс.', age: 'месяц назад', duration: '21:08', palette: 1 },
  { channel: 'Code Lab', initials: 'CL', views: '12 тыс.', age: 'месяц назад', duration: '14:52', palette: 2 },
  { channel: 'Liquid Studio', initials: 'LS', views: '39 тыс.', age: '2 месяца назад', duration: '26:30', palette: 3 }
];


// ===== РЕФЕРЕНСНЫЕ ВИДЕОКАДРЫ =====
// Размеры SVG соответствуют исходным пропорциям, object-fit:contain сохраняет границы.
const shortsFormats = {'9:16':[1080,1920],'9:19.5':[1080,2340],'3:4':[1080,1440],'4:5':[1080,1350],'1:1':[1080,1080],'16:9':[1920,1080]};

function makeShortsTestFrame(format) {
  const [w,h] = shortsFormats[format];
  const unit = Math.min(w,h), line = unit*.006, pad = unit*.045, font = unit*.045;
  let grid = '';
  for (let n=1;n<4;n++) grid += '<path d="M'+(w*n/4)+' 0V'+h+'M0 '+(h*n/4)+'H'+w+'" stroke="#fff" stroke-opacity=".24" stroke-width="'+line*.55+'"/>';
  const marks = [[pad,pad,'start','ЛВ'],[w-pad,pad,'end','ПВ'],[pad,h-pad,'start','ЛН'],[w-pad,h-pad,'end','ПН']]
    .map(([x,y,anchor,label],i)=>'<text x="'+x+'" y="'+(y+(i<2?font:0))+'" text-anchor="'+anchor+'" fill="#fff" font-size="'+font*.65+'" font-weight="600">'+label+'</text>').join('');
  const image = '<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+'" viewBox="0 0 '+w+' '+h+'">'+
    '<defs><linearGradient id="sky" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#395b82"/><stop offset=".5" stop-color="#759ab1"/><stop offset="1" stop-color="#c9a384"/></linearGradient></defs>'+
    '<rect width="'+w+'" height="'+h+'" fill="url(#sky)"/><circle cx="'+w*.73+'" cy="'+h*.29+'" r="'+unit*.11+'" fill="#ffe3a9" opacity=".88"/>'+
    '<path d="M0 '+h*.73+'L'+w*.24+' '+h*.46+' '+w*.42+' '+h*.66+' '+w*.69+' '+h*.40+' '+w+' '+h*.72+'V'+h+'H0Z" fill="#436477"/>'+
    '<path d="M0 '+h*.82+'L'+w*.32+' '+h*.62+' '+w*.61+' '+h*.83+' '+w*.81+' '+h*.58+' '+w+' '+h*.72+'V'+h+'H0Z" fill="#26434c"/>'+grid+
    '<circle cx="'+w/2+'" cy="'+h/2+'" r="'+unit*.19+'" fill="none" stroke="#fff" stroke-opacity=".65" stroke-width="'+line+'"/>'+
    '<path d="M'+(w/2-unit*.24)+' '+h/2+'H'+(w/2+unit*.24)+'M'+w/2+' '+(h/2-unit*.24)+'V'+(h/2+unit*.24)+'" stroke="#fff" stroke-opacity=".45" stroke-width="'+line*.6+'"/>'+
    '<rect x="'+line/2+'" y="'+line/2+'" width="'+(w-line)+'" height="'+(h-line)+'" fill="none" stroke="#f6d76d" stroke-width="'+line+'"/>'+
    '<g font-family="Arial,sans-serif">'+marks+'<rect x="'+(w/2-unit*.25)+'" y="'+(h/2-unit*.095)+'" width="'+unit*.5+'" height="'+unit*.19+'" rx="'+unit*.025+'" fill="#14232e" fill-opacity=".8"/>'+
    '<text x="'+w/2+'" y="'+(h/2-unit*.007)+'" text-anchor="middle" font-size="'+font*1.3+'" font-weight="700" fill="white">'+format+'</text>'+
    '<text x="'+w/2+'" y="'+(h/2+unit*.055)+'" text-anchor="middle" font-size="'+font*.65+'" fill="white">'+w+' × '+h+'</text></g></svg>';
  return 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(image);
}

export {sampleQueries,homeVideoSamples,homePalettes,searchVideoSamples,shortsFormats,makeShortsTestFrame};
