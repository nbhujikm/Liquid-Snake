import { UI } from './ui.mjs';

const names = { SHORT_VIEW:'Shorts', HOME: 'Главная', SUBSCRIPTIONS: 'Подписки', SHORTS: 'Shorts', SETTINGS: 'Настройки', SEARCH: 'Поиск', WATCH: 'Видео' };
const roots = ['HOME', 'SHORTS', 'SUBSCRIPTIONS', 'SETTINGS'];
const paths = {
  HOME: 'M3 10 12 3l9 7v11h-6v-7H9v7H3z',
  SHORTS: 'M10 3 19 8a4 4 0 0 1 0 7l-9 6a4 4 0 0 1-6-4V7a4 4 0 0 1 6-4z M10 8l5 4-5 4z',
  SUBSCRIPTIONS: 'M3 6h18v15H3z M7 3h10 M10 10l5 3-5 3z',
  SETTINGS: 'M4 6h16M4 12h16M4 18h16M8 3v6M15 9v6M10 15v6',
  SEARCH: 'M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0z',
  BACK: 'M15 4l-8 8 8 8',
  NEXT: 'M5 9l7 7 7-7', PREVIOUS: 'M5 15l7-7 7 7',
  OPEN_COMMENTS: 'M9 5l7 7-7 7',
  PLAY: 'M8 4l13 8-13 8z',
  PAUSE: 'M9 5v14M15 5v14',
  RESUME: 'M8 4l13 8-13 8z',
  STOP: 'M6 6l12 12M18 6 6 18',
  EXPAND: 'M8 3H3v5M16 3h5v5M3 16v5h5M21 16v5h-5',
  RETRY_STREAM: 'M3 10a9 9 0 1 1 2 8M3 4v6h6',
  RESTORE: 'M3 10a9 9 0 1 1 2 8M3 4v6h6',
};

function isPlayerCommand(command) {
  return command.provider === 'MEDIA' ||
    (command.provider === 'FEED' && command.action === 'EXPAND');
}

function element(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function icon(action) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', paths[action] ?? paths.PLAY);
  svg.append(path);
  return svg;
}

function loadStyles() {
  const href = new URL('./styles.css', import.meta.url).href;
  if (Array.from(document.querySelectorAll('link[rel="stylesheet"]')).some(link => link.href === href)) return;
  const link = element('link');
  link.rel = 'stylesheet';
  link.href = href;
  document.head.append(link);
}

export function mountUI(control, elements, describe, sessionView = () => null, containerView = () => null, watchView = () => null, channelView = () => null, shortsView = () => null, sectionsView = () => null) {
  loadStyles();
  const { context, commands, result, player } = elements;
  const main = commands.closest('main') ?? commands.parentElement;
  main.classList.add('ls-screen');
  const header = element('header', 'ls-header');
  const topControls = element('div', 'ls-top-controls');
  const heading = element('div', 'ls-heading');
  heading.append(context);
  const searchControls = element('div', 'ls-search-controls');
  header.append(topControls, heading, searchControls);
  const body = element('section', 'ls-body');
  const content = element('section', 'ls-content');
  content.setAttribute('aria-label', 'Содержимое раздела');
  const playerPanel = element('section', 'ls-player');
  playerPanel.setAttribute('aria-label', 'Плеер YouTube');
  const surface = element('div', 'ls-player-surface');
  const engineHost = element('div', 'ls-player-engine');
  const engineSlot = element('div', 'ls-player-engine-slot');
  engineHost.append(engineSlot);
  const playerTop = element('div', 'ls-player-top');
  const playerInfo = element('div', 'ls-player-info');
  const playerTitle = element('strong', 'ls-player-title');
  const playerBadge = element('span', 'ls-player-badge', 'YouTube');
  playerInfo.append(playerTitle, playerBadge);
  const playerActions = element('div', 'ls-player-actions');
  playerTop.append(playerInfo, playerActions);
  const playerCenter = element('div', 'ls-player-center');
  const playerBottom = element('div', 'ls-player-bottom');
  const playerTime = element('span', 'ls-player-time');
  const playerTrack = element('div', 'ls-player-track');
  playerBottom.append(playerTime, playerTrack);
  const shortsControls=element('div','ls-shorts-controls');
  const shortsCaption=element('div','ls-shorts-caption');
  const shortsNav=element('div','ls-shorts-nav');
  shortsControls.append(shortsCaption,shortsNav);
  shortsControls.hidden=true;
  surface.append(playerTop, engineHost, playerCenter, shortsControls, playerBottom);
  playerPanel.append(surface);
  if (player) {
    player.className = 'ls-player-status';
    player.setAttribute('role', 'status');
    playerPanel.append(player);
  }
  const watchDetails = element('section', 'ls-watch-details');
  watchDetails.hidden = true;
  const watchTitle = element('h1', 'ls-watch-title');
  const watchChannel = element('button', 'ls-watch-channel');
  watchChannel.type = 'button';
  const watchAvatar = element('span', 'ls-avatar');
  const channelName = element('strong');
  const channelNote = element('small', 'ls-watch-note');
  channelNote.textContent = 'Открыть канал';
  const channelCopy = element('div', 'ls-video-copy');
  channelCopy.append(channelName, channelNote);
  watchChannel.append(watchAvatar, channelCopy, icon('OPEN_COMMENTS'));
  const comments = element('section', 'ls-comments');
  comments.setAttribute('aria-label', 'Комментарии');
  const commentsPreview = element('div', 'ls-comments-preview');
  const commentsPanel = element('section', 'ls-comments-panel');
  const commentsHeader = element('div', 'ls-comments-header');
  const commentsList = element('ul', 'ls-comment-list');
  const commentsActions = element('div', 'ls-comments-actions');
  commentsPanel.append(commentsHeader, element('p', 'ls-watch-note', 'Популярные · демонстрационные данные'), commentsList, commentsActions);
  comments.append(commentsPreview, commentsPanel);
  watchDetails.append(watchTitle, watchChannel, comments);
  const recommended = element('h2', 'ls-section-title ls-recommended-title', 'Рекомендованные видео');
  recommended.hidden = true;
  commands.className = 'ls-list';
  const channelHeader = element('section', 'ls-channel-page');
  channelHeader.hidden = true;
  const genericTabs=element('div','ls-channel-tabs ls-generic-tabs');
  genericTabs.hidden=true;
  content.append(watchDetails, channelHeader,genericTabs, recommended, commands);
  body.append(content);
  const nav = element('nav', 'ls-nav');
  nav.setAttribute('aria-label', 'Корневые разделы');
  const footer = element('footer', 'ls-footer');
  result.className = 'ls-result';
  footer.append(result, nav, element('div', 'ls-home-indicator'));
  main.replaceChildren(header, body, playerPanel, footer);

  let latestClick = 0;
  let activeContext;
  let activeCollection;
  const scrollPositions = new Map();
  let activeRoot;
  let viewVersion = 0;
  let ui;
  const drafts = new Map();
  let gesture=null, lastWheel=0, shortsActive=false, shortsSequenceActive=false;
  function moveShort(action) {
    if (!shortsActive||!shortsSequenceActive) return false;
    const command=ui?.view.commands.find(c=>isPlayerCommand(c)&&c.action===action);
    if (!command) return false;
    void activate(command);
    return true;
  }
  surface.addEventListener('pointerdown',event=>{
    if (!shortsActive || !event.isPrimary || event.button!==0 || event.target.closest('button,input,a')) return;
    gesture={id:event.pointerId,x:event.clientX,y:event.clientY};
    surface.setPointerCapture?.(event.pointerId);
  });
  surface.addEventListener('pointerup',event=>{
    if (!gesture || gesture.id!==event.pointerId) return;
    const dx=event.clientX-gesture.x,dy=event.clientY-gesture.y;
    gesture=null;
    if (Math.abs(dy)>=45 && Math.abs(dy)>Math.abs(dx)) moveShort(dy<0?'NEXT':'PREVIOUS');
  });
  surface.addEventListener('pointercancel',()=>{gesture=null;});
  surface.addEventListener('wheel',event=>{
    if (!shortsActive || event.target.closest('input')) return;
    if (Math.abs(event.deltaY)<=Math.abs(event.deltaX) || Math.abs(event.deltaY)<4) return;
    event.preventDefault();
    const now=performance.now();
    if (now-lastWheel<350) return;
    if (moveShort(event.deltaY>0?'NEXT':'PREVIOUS')) lastWheel=now;
  },{passive:false});
  surface.addEventListener('keydown',event=>{
    if (event.target.closest('input')) return;
    const action=event.key==='ArrowDown'?'NEXT':event.key==='ArrowUp'?'PREVIOUS':null;
    if (action && moveShort(action)) event.preventDefault();
  });

  function makeTrigger(command, descriptor, className = 'ls-button', withIcon = false) {
    const { label, href } = descriptor;
    const trigger = element(href ? 'a' : 'button', className);
    if (href) trigger.href = href;
    else trigger.type = 'button';
    if (withIcon) trigger.append(icon(command.action));
    trigger.append(element('span', '', label));
    return trigger;
  }

  async function activate(command, parameters) {
    const click = ++latestClick;
    const version = viewVersion;
    try {
      const response = await ui.activate(command, parameters);
      if (click === latestClick && version === viewVersion) {
        result.textContent = response.message ?? (response.accepted ? '' : response.reason);
      }
    } catch (error) {
      if (click === latestClick && version === viewVersion) result.textContent = error.message;
    }
  }

  function button(command, className, withIcon = true) {
    const descriptor = describe(command);
    const trigger = makeTrigger(command, descriptor, className, withIcon);
    trigger.addEventListener('click', event => {
      event.preventDefault();
      void activate(command, descriptor.parameters);
    });
    return trigger;
  }

  function playerButton(command, className = '') {
    const descriptor = describe(command);
    const trigger = element('button', 'ls-player-button ' + className);
    trigger.type = 'button';
    trigger.setAttribute('aria-label', descriptor.label);
    trigger.title = descriptor.label;
    trigger.append(icon(command.action));
    trigger.addEventListener('click', () => { void activate(command, descriptor.parameters); });
    return trigger;
  }

  function clock(seconds) {
    const value = Math.max(0, Math.floor(seconds || 0));
    return Math.floor(value / 60) + ':' + String(value % 60).padStart(2, '0');
  }

  function renderPlayer(session, mediaCommands, isWatch, details) {
    const find = action => mediaCommands.find(c => c.action === action);
    const waiting = isWatch && details && session?.id !== details.id;
    const current = session?.position ?? 0;
    const duration = session?.duration ?? 0;
    playerTitle.textContent = waiting ? details.title : (session?.title ?? details?.title ?? 'Видео');
    playerBadge.textContent = waiting ? 'Загрузка видео' : session?.state === 'BUFFERING' ? 'Буферизация' : 'YouTube';
    if (player) player.textContent = waiting ? 'Ожидание медиасессии · ' + details.id :
      session ? 'YouTube · ' + session.id + ' · ' + session.state + ' · ' + current + ' / ' + duration + ' с' : '';
    const actions = ['EXPAND','RESTORE','STOP'].map(find).filter(Boolean);
    playerActions.replaceChildren(...actions.map(command => playerButton(command)));
    const playback = find('PAUSE') ?? find('RESUME');
    playerCenter.replaceChildren(...(playback ? [playerButton(playback, 'ls-player-playback')] : []));
    playerTime.textContent = clock(current) + ' / ' + clock(duration);
    const seek = find('SEEK');
    playerTrack.replaceChildren();
    if (seek && duration > 0) {
      const slider = element('input', 'ls-player-range');
      slider.type = 'range';
      slider.min = '0';
      slider.max = String(duration);
      slider.step = 'any';
      slider.value = String(current);
      slider.setAttribute('aria-label', 'Позиция воспроизведения');
      const preview = () => {
        const position = slider.valueAsNumber;
        slider.style.setProperty('--progress', (position / duration * 100) + '%');
        slider.setAttribute('aria-valuetext', clock(position) + ' из ' + clock(duration));
        playerTime.textContent = clock(position) + ' / ' + clock(duration);
      };
      slider.addEventListener('input', () => { slider.dataset.editing = 'true'; preview(); });
      slider.addEventListener('blur', () => { delete slider.dataset.editing; });
      slider.addEventListener('change', () => { delete slider.dataset.editing; void activate(seek, slider.valueAsNumber); });
      preview();
      playerTrack.append(slider);
    } else {
      playerTrack.append(element('div', 'ls-player-empty-track'));
    }
    const handled = new Set(['EXPAND','RESTORE','STOP','PAUSE','RESUME','SEEK']);
    playerActions.append(...mediaCommands.filter(c => !handled.has(c.action)).map(c => playerButton(c)));
  }

  function field(command, className) {
    const descriptor = describe(command);
    const form = element('form', className);
    const caption = element('label', 'ls-field-label', descriptor.field.label);
    const input = element('input');
    const key = command.action;
    input.type = descriptor.field.type;
    input.name = key.toLowerCase();
    input.value = drafts.get(key) ?? descriptor.field.value ?? '';
    if (input.type === 'search') input.placeholder = 'Поиск по названию или ID';
    if (input.type === 'number') { input.min = '0'; input.step = 'any'; }
    input.addEventListener('input', () => drafts.set(key, input.value));
    caption.append(input);
    const submit = element('button', 'ls-button ls-primary', descriptor.label);
    submit.type = 'submit';
    form.append(caption, submit);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const value = input.type === 'number' ? input.valueAsNumber : input.value;
      drafts.delete(key);
      void activate(command, value);
    });
    return form;
  }

  function card(command, index, channelCommands) {
    const descriptor = describe(command);
    const item = element('li', 'ls-video-card' + (descriptor.kind === 'short' ? ' ls-short-card' : ''));
    const link = makeTrigger(command, descriptor, 'ls-video-link');
    link.replaceChildren();
    const preview = element('div', 'ls-thumbnail');
    preview.dataset.palette = String(index % 3);
    preview.append(icon('PLAY'), element('span', '', descriptor.label));
    if (descriptor.thumbnail) {
      let url;
      try { url = new URL(descriptor.thumbnail, location.origin); } catch {}
      if (url && url.protocol === 'https:') {
        const image = element('img', 'ls-thumbnail-image');
        image.alt = ''; image.loading = 'lazy'; image.decoding = 'async';
        image.addEventListener('error', () => image.remove(), {once:true});
        image.src = url.href; preview.append(image);
      }
    }
    const info = element('div', 'ls-video-info');
    const channelName = descriptor.channelName ?? 'Канал не указан';
    const channelCommand = channelCommands.get(descriptor.channelId);
    const author = element(channelCommand ? 'button' : 'span', 'ls-card-author');
    if (channelCommand) {
      author.type = 'button';
      author.setAttribute('aria-label', 'Открыть канал ' + channelName);
      author.addEventListener('click', () => { void activate(channelCommand); });
    }
    author.append(element('span', 'ls-avatar', channelName.slice(0,2).toUpperCase()));
    const copy = element('div', 'ls-video-copy');
    const titleLink = makeTrigger(command, descriptor, 'ls-video-title-link');
    titleLink.addEventListener('click', event => { event.preventDefault(); void activate(command, descriptor.parameters); });
    copy.append(titleLink);
    const authorName = element(channelCommand ? 'button' : 'small', 'ls-card-channel-name', channelName);
    if (channelCommand) {
      authorName.type = 'button';
      authorName.addEventListener('click', () => { void activate(channelCommand); });
    }
    copy.append(authorName);
    info.append(author, copy);
    link.append(preview);
    link.addEventListener('click', event => {
      event.preventDefault();
      void activate(command, descriptor.parameters);
    });
    item.append(link, info);
    return item;
  }

  ui = new UI(control, view => {
    const collection = containerView() ?? view.context;
    const changed = view.context !== activeContext || view.root !== activeRoot || collection !== activeCollection;
    const previousScroll = body.scrollTop;
    if (changed) {
      result.textContent = '';
      drafts.clear();
      if (activeCollection) scrollPositions.set(activeCollection, previousScroll);
      viewVersion++;
    }
    activeCollection = collection;
    activeContext = view.context;
    activeRoot = view.root;
    const isChannel = view.context.startsWith('CHANNEL:');
    main.dataset.context = isChannel ? 'channel' : view.context.toLowerCase();
    const isWatch = view.context === 'WATCH';
    const short=shortsView();
    const isShorts=short!==null;
    shortsActive=isShorts;shortsSequenceActive=!!short?.active;
    const details = isWatch ? watchView() : null;
    // CSS changes the visual order; reparenting an iframe can reload playback.
    watchDetails.hidden = !isWatch;
    recommended.hidden = !isWatch;
    if (isWatch) {
      const name = details?.channelName ?? 'Канал не указан';
      watchTitle.textContent = details?.title ?? 'Видео';
      watchAvatar.textContent = name.slice(0,2).toUpperCase();
      channelName.textContent = name;

    }
    context.textContent = isChannel ? 'Канал' : names[view.context] ?? view.context;
    const all = view.commands;
    const channelCommands = new Map(all.filter(c => c.action === 'OPEN_CHANNEL').map(c => [c.contentId,c]));
    const authorCommand = channelCommands.get(details?.channelId);
    watchChannel.disabled = !authorCommand;
    watchChannel.setAttribute('aria-label', 'Открыть канал ' + (details?.channelName ?? ''));
    watchChannel.onclick = authorCommand ? () => { void activate(authorCommand); } : null;
    channelHeader.hidden = !isChannel;
    if (isChannel) {
      const data = channelView();
      const name = data?.name ?? 'Канал';
      const hero = element('div', 'ls-channel-hero');
      const avatar = element('span', 'ls-avatar ls-channel-avatar', name.slice(0,2).toUpperCase());
      const info = element('div', 'ls-channel-copy');
      info.append(element('h1','ls-watch-title',name), element('p','ls-watch-note',data?.handle ?? ''),
        element('p','ls-watch-note',data?.subscribers == null ? '' : data.subscribers.toLocaleString('ru-RU') + ' подписчиков · заглушка'));
      hero.append(avatar,info);
      channelHeader.replaceChildren(element('div','ls-channel-banner'),hero);
      if (data?.description) channelHeader.append(element('p','ls-channel-description',data.description));
      if (data?.loadState === 'LOADING') channelHeader.append(element('p','ls-watch-note','Загрузка канала…'));
      if (data?.loadState === 'ERROR') channelHeader.append(element('p','ls-watch-note','Не удалось загрузить канал. Используйте обновление.'));
      const tabs = element('div','ls-channel-tabs');
      tabs.setAttribute('role','group');
      tabs.setAttribute('aria-label','Разделы канала');
      const tabCommands = new Map(all.filter(c=>c.action==='SELECT_CHANNEL_TAB').map(c=>[c.contentId,c]));
      for (const section of data?.sections ?? []) {
        const selected = section.id === data.activeSection;
        const tab = tabCommands.get(section.id);
        const trigger = element('button','ls-channel-tab'+(selected?' ls-channel-tab-active':''),section.label);
        trigger.type='button';
        trigger.setAttribute('aria-pressed',String(selected));
        trigger.disabled=!tab;
        if (tab) trigger.addEventListener('click',()=>{void activate(tab);});
        tabs.append(trigger);
      }
      if (tabs.childElementCount) channelHeader.append(tabs);
      const items = data?.items ?? [];
      for (const item of items) {
        const panel = element('article','ls-channel-item');
        panel.append(element('strong','',item.title));
        if (item.kind==='playlist') panel.append(element('p','ls-watch-note',item.videoCount+' видео · демонстрационный плейлист'));
        if (item.kind==='post') panel.append(element('p','',item.text));
        channelHeader.append(panel);
      }
    }
    const sectionMenus=sectionsView()?.filter(menu=>menu.action!=='SELECT_CHANNEL_TAB')??[];
    genericTabs.replaceChildren();
    genericTabs.hidden=!sectionMenus.length;
    for(const menu of sectionMenus){
      const bar=element('div','ls-channel-tabs ls-generic-tab-row');
      const sectionCommands=new Map(all.filter(c=>c.action===menu.action&&c.group===menu.ownerId).map(c=>[c.contentId,c]));
      for(const section of menu.sections){
        const selected=section.id===menu.activeSection, command=sectionCommands.get(section.id);
        const trigger=element('button','ls-channel-tab'+(selected?' ls-channel-tab-active':''),section.label);
        trigger.type='button';trigger.disabled=!command;trigger.setAttribute('aria-pressed',String(selected));
        if(command)trigger.onclick=()=>{void activate(command);};
        bar.append(trigger);
      }
      genericTabs.append(bar);
    }
    const commentActions = ['OPEN_COMMENTS','CLOSE_COMMENTS','LOAD_MORE_COMMENTS','RETRY_COMMENTS'];
    const findComment = action => all.find(c => c.action === action);
    const commentData = details?.comments;
    const openComments = findComment('OPEN_COMMENTS');
    const closeComments = findComment('CLOSE_COMMENTS');
    const expandedComments = Boolean(isWatch && commentData?.open && closeComments);
    comments.hidden = !isWatch || (!openComments && !closeComments);
    commentsPreview.hidden = !openComments;
    commentsPanel.hidden = !expandedComments;
    commentsPreview.replaceChildren();
    if (openComments && commentData) {
      const preview = commentData.preview;
      const trigger = element('button', 'ls-comments-card');
      trigger.type = 'button';
      trigger.setAttribute('aria-label', 'Открыть комментарии');
      const header = element('div', 'ls-comments-card-header');
      header.append(element('strong', '', 'Комментарии'), element('span', 'ls-comment-count', String(commentData.count)), icon('OPEN_COMMENTS'));
      trigger.append(header);
      if (preview) {
        const snippet = element('div', 'ls-comments-snippet');
        snippet.append(element('span', 'ls-avatar ls-comment-avatar', preview.author.slice(0,1)), element('span', 'ls-comment-teaser', preview.text));
        trigger.append(snippet);
      }
      trigger.addEventListener('click', () => { void activate(openComments); });
      commentsPreview.append(trigger);
    }
    if (expandedComments) {
      commentsHeader.replaceChildren(element('h2', 'ls-section-title', 'Комментарии · ' + commentData.count), button(closeComments, 'ls-button', false));
      commentsList.replaceChildren(...commentData.rows.map(comment => {
        const item = element('li', 'ls-comment');
        const avatar = element('span', 'ls-avatar ls-comment-avatar', comment.author.slice(0,1));
        const copy = element('div', 'ls-comment-copy');
        copy.append(element('strong', '', comment.author), element('p', '', comment.text), element('small', 'ls-watch-note', 'Нравится: ' + comment.likes));
        item.append(avatar, copy);
        return item;
      }));
      commentsActions.replaceChildren();
      if (commentData.loadState === 'LOADING') commentsActions.append(element('p', 'ls-watch-note', 'Загрузка комментариев…'));
      if (commentData.loadState === 'ERROR') commentsActions.append(element('p', 'ls-watch-note', 'Не удалось загрузить комментарии.'));
      for (const action of ['LOAD_MORE_COMMENTS','RETRY_COMMENTS']) {
        const command = findComment(action);
        if (command) commentsActions.append(button(command, 'ls-button', false));
      }
    }
    recommended.hidden = !isWatch || expandedComments;
    commands.hidden = expandedComments || isShorts;
    body.hidden=isShorts&&(!isChannel&&!sectionMenus.length||view.context==='SHORT_VIEW');
    main.classList.toggle('ls-shorts-active',isShorts);
    const navigation = all.filter(command => command.group === 'NAV');
    const find = action => navigation.find(command => command.action === action);
    const back = find('BACK');
    const search = find('SEARCH');
    topControls.replaceChildren(...(back ? [button(back, 'ls-button ls-circle')] : []));
    searchControls.replaceChildren(...(search ? [button(search, 'ls-button ls-circle')] : []));
    const query = all.find(command => command.action === 'QUERY');
    if (query) searchControls.append(field(query, 'ls-search-form'));

    const tabItems = roots.flatMap(root => {
      const command = find(root);
      if (command) return [button(command, 'ls-tab')];
      if (root !== view.root) return [];
      const current = element('span', 'ls-tab ls-active');
      current.setAttribute('aria-current', 'page');
      current.append(icon(root), element('span', '', names[root]));
      return [current];
    });
    nav.replaceChildren(...tabItems);
    nav.hidden = !navigation.some(command => roots.includes(command.action));

    const plays = all.filter(command => command.action === 'PLAY');
    const sectionCommands = all.filter(command => command.group !== 'NAV' &&
      !isPlayerCommand(command) && command.action !== 'PLAY' && command.action !== 'QUERY' && !commentActions.includes(command.action) && command.action !== 'OPEN_CHANNEL' && command.action !== 'SELECT_CHANNEL_TAB' && command.action !== 'SELECT_SECTION');
    commands.replaceChildren(...(isShorts?[]:plays.map((command,index)=>card(command,index,channelCommands))), ...sectionCommands.map(command => {
      const item = element('li', 'ls-setting');
      item.append(describe(command).field ? field(command, 'ls-field') : button(command, 'ls-setting-button', false));
      return item;
    }));
    if (!plays.length && !sectionCommands.length) {
      const message = view.context === 'SEARCH' ? 'Введите запрос для поиска видео.' :
        view.context === 'WATCH' ? 'Управление воспроизведением находится в плеере.' : 'Нет доступного содержимого.';
      commands.append(element('li', 'ls-empty', message));
    }
    body.scrollTop = changed ? (scrollPositions.get(collection) ?? 0) : previousScroll;
    const actualSession=sessionView();
    const session=actualSession?.kind==='short'&&!isShorts?null:actualSession;
    const mediaCommands = all.filter(command => isPlayerCommand(command) && (actualSession?.kind!=='short'||isShorts) && (!isShorts || !['NEXT','PREVIOUS'].includes(command.action)));
    playerPanel.hidden = !isWatch && !isShorts && !session && !mediaCommands.length;
    playerPanel.classList.toggle('ls-pip', !isWatch && !isShorts && session?.kind==='video' && mediaCommands.some(command => command.action === 'EXPAND'));
    playerPanel.classList.toggle('ls-watch', isWatch);
    playerPanel.classList.toggle('ls-shorts-player',isShorts);
    surface.tabIndex=isShorts?0:-1;
    shortsControls.hidden=!isShorts;
    renderPlayer(session, mediaCommands, isWatch, details);
    if (isShorts) {
      const matching=session?.kind==='short' && session.id===short.id;
      if (!matching) {
        playerTitle.textContent=short.title || 'Shorts';
        playerBadge.textContent=(short.loading || short.selecting)?'Загрузка видео':'YouTube';
        playerCenter.replaceChildren();
        playerTrack.replaceChildren(element('div','ls-player-empty-track'));
        playerTime.textContent='0:00 / —';
        // A restored ordinary video can still be expanded using its existing command.
      }
      const author=channelCommands.get(short.channelId);
      const name=element(author?'button':'span','ls-shorts-author',short.channelName || '');
      if(author){name.type='button';name.addEventListener('click',()=>{void activate(author);});}
      shortsCaption.replaceChildren(name,element('strong','ls-shorts-title',short.title || 'Нет роликов'),
        element('small','',short.count ? (short.index+1)+' / '+short.count+(short.continuation?' +':''):''));
      if(short.error) shortsCaption.append(element('p','',short.error));
      if(short.loading) shortsCaption.append(element('small','','Загрузка…'));
      shortsNav.replaceChildren();
      for(const action of ['PREVIOUS','NEXT']){
        const command=all.find(c=>isPlayerCommand(c)&&c.action===action);
        if(command && short.active) shortsNav.append(playerButton(command,'ls-shorts-arrow'));
      }
      const refresh=all.find(c=>c.action==='REFRESH');
      if(refresh) shortsCaption.append(button(refresh,'ls-shorts-refresh',false));
      if(!matching && !short.loading && !short.selecting && short.id){
        const play=plays.find(c=>c.contentId===short.id);
        if(play){
          const resume=element('button','ls-player-button ls-player-playback');
          resume.type='button';resume.setAttribute('aria-label','Воспроизвести Shorts');resume.append(icon('PLAY'));
          resume.addEventListener('click',()=>{void activate(play);});playerCenter.append(resume);
        }
      }
    }
    if (session?.playbackError) {
      const {contentId, message} = session.playbackError;
      playerBadge.textContent = 'Не удалось запустить ' + contentId + ' · ' + message;
      if (player) player.textContent = playerBadge.textContent;
    }
  });
  ui.refreshPosition = () => {
    if (document.hidden) return;
    const session = sessionView();
    if (!session || session.playbackError || (session.kind === 'short' && !shortsActive)) return;
    const slider = playerTrack.querySelector('.ls-player-range');
    if (!slider && session.duration > 0) { ui.refresh(); return; }
    if (player) player.textContent = 'YouTube · ' + session.id + ' · ' + session.state + ' · ' + session.position + ' / ' + session.duration + ' с';
    if (!slider || slider.matches(':active') || document.activeElement === slider && slider.dataset.editing === 'true') return;
    slider.max = String(session.duration);
    slider.value = String(session.position);
    slider.style.setProperty('--progress', (session.duration ? session.position/session.duration*100 : 0) + '%');
    slider.setAttribute('aria-valuetext', clock(session.position) + ' из ' + clock(session.duration));
    playerTime.textContent = clock(session.position) + ' / ' + clock(session.duration);
  };
  ui.mediaSurface = engineSlot;
  return ui;
}
