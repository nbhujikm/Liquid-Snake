import { UI } from './ui.mjs';

const names = { HOME: 'Главная', SUBSCRIPTIONS: 'Подписки', SHORTS: 'Shorts', SETTINGS: 'Настройки', SEARCH: 'Поиск', WATCH: 'Видео' };
const roots = ['HOME', 'SHORTS', 'SUBSCRIPTIONS', 'SETTINGS'];
const paths = {
  HOME: 'M3 10 12 3l9 7v11h-6v-7H9v7H3z',
  SHORTS: 'M10 3 19 8a4 4 0 0 1 0 7l-9 6a4 4 0 0 1-6-4V7a4 4 0 0 1 6-4z M10 8l5 4-5 4z',
  SUBSCRIPTIONS: 'M3 6h18v15H3z M7 3h10 M10 10l5 3-5 3z',
  SETTINGS: 'M4 6h16M4 12h16M4 18h16M8 3v6M15 9v6M10 15v6',
  SEARCH: 'M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0z',
  BACK: 'M15 4l-8 8 8 8',
  PLAY: 'M8 4l13 8-13 8z',
  PAUSE: 'M9 5v14M15 5v14',
  RESUME: 'M8 4l13 8-13 8z',
  STOP: 'M6 6h12v12H6z',
  PIP: 'M3 4h18v16H3z M12 11h7v7h-7z',
  EXPAND: 'M8 3H3v5M16 3h5v5M3 16v5h5M21 16v5h-5',
  RESTORE: 'M3 10a9 9 0 1 1 2 8M3 4v6h6',
};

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

export function mountUI(control, elements, describe, sessionView = () => '', containerView = () => null) {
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
  playerPanel.setAttribute('aria-label', 'Тестовый плеер');
  const surface = element('div', 'ls-player-surface');
  surface.append(icon('PLAY'), element('span', '', 'Медиаплеер · заглушка'));
  const playerControls = element('div', 'ls-player-controls');
  playerPanel.append(surface);
  if (player) playerPanel.append(player);
  playerPanel.append(playerControls);
  commands.className = 'ls-list';
  content.append(commands);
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

  function card(command, index) {
    const descriptor = describe(command);
    const item = element('li', 'ls-video-card');
    const link = makeTrigger(command, descriptor, 'ls-video-link');
    link.replaceChildren();
    const preview = element('div', 'ls-thumbnail');
    preview.dataset.palette = String(index % 3);
    preview.append(icon('PLAY'), element('span', '', descriptor.label));
    const info = element('div', 'ls-video-info');
    info.append(element('span', 'ls-avatar', 'LS'));
    const copy = element('div', 'ls-video-copy');
    copy.append(element('strong', '', descriptor.label), element('small', '', 'Локальная заглушка'));
    info.append(copy);
    link.append(preview, info);
    link.addEventListener('click', event => {
      event.preventDefault();
      void activate(command, descriptor.parameters);
    });
    item.append(link);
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
    main.dataset.context = view.context.toLowerCase();
    context.textContent = names[view.context] ?? view.context;
    const all = view.commands;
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
      command.group !== 'PLAYER' && command.action !== 'PLAY' && command.action !== 'QUERY');
    commands.replaceChildren(...plays.map(card), ...sectionCommands.map(command => {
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
    const session = sessionView();
    if (player) player.textContent = session;
    const mediaCommands = all.filter(command => command.group === 'PLAYER');
    playerPanel.hidden = !session && !mediaCommands.length;
    playerPanel.classList.toggle('ls-pip', mediaCommands.some(command => command.action === 'EXPAND'));
    playerPanel.classList.toggle('ls-watch', view.context === 'WATCH');
    playerControls.replaceChildren(...mediaCommands.map(command =>
      describe(command).field ? field(command, 'ls-field ls-seek') : button(command, 'ls-button ls-media-button')));
  });
  return ui;
}
