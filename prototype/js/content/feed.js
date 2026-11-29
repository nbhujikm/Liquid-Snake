// Liquid Snake — Карточки видео, главная лента, свайпы категорий и адаптивный бар.

// ===== 19. ОБЩИЙ КОНСТРУКТОР КАРТОЧЕК И ЛОКАЛЬНЫЕ ДАННЫЕ =====

// Добавляет открытие видео мышью, касанием и клавиатурой.
function bindVideoCard(card, getVideo) {
  card.setAttribute('role', 'button');
  card.tabIndex = 0;
  card.addEventListener('click', () => openVideo(getVideo(), card));
  card.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openVideo(getVideo(), card);
    }
  });
}


// Общий конструктор обеспечивает одинаковый вид карточек.
// Общий конструктор превью, заголовка, канала и метаданных.
function createVideoCard(video) {
  const card = document.createElement('article');
  card.className = 'video-card';
  const colors = homePalettes[video.palette];
  card.style.setProperty('--preview-bg', colors[0]);
  card.style.setProperty('--preview-end', colors[1]);
  card.style.setProperty('--preview-ink', colors[2]);
  card.innerHTML = '<div class="home-thumbnail" aria-hidden="true"><div class="home-thumbnail-label"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="4"/><path d="m10 8 6 4-6 4z"/></svg><span></span></div><span class="home-duration"></span></div><div class="home-video-info"><div class="home-avatar" aria-hidden="true"></div><div class="home-video-copy"><h2></h2><p></p></div></div>';
  card.querySelector('.home-thumbnail-label span').textContent = video.label;
  card.querySelector('.home-duration').textContent = video.duration;
  card.querySelector('.home-avatar').textContent = video.initials;
  card.querySelector('h2').textContent = video.title;
  card.querySelector('p').textContent = video.channel + ' · ' + video.views + ' просмотров · ' + video.age;
  card.setAttribute('aria-label', video.title + ', ' + video.duration);
  bindVideoCard(card, () => ({
    title: video.title, channel: video.channel, initials: video.initials,
    meta: video.views + ' просмотров · ' + video.age,
    duration: video.duration, colors, category: video.category
  }));
  return card;
}


// Подборка с теми же кадрами и индексами, что и вертикальная лента Shorts.
function createShortsShelf(){
  const shelf=document.createElement('section');shelf.className='feed-shorts-shelf';
  shelf.setAttribute('aria-label','Shorts');
  const heading=document.createElement('h2');heading.textContent='Shorts';shelf.append(heading);
  const row=document.createElement('div');row.className='feed-shorts-row';shelf.append(row);
  shortsFormatOrder.forEach((format,index)=>{
    const card=document.createElement('button');card.type='button';card.className='feed-shorts-card';
    card.setAttribute('aria-label','Открыть Shorts: тестовый кадр '+format);
    const preview=document.createElement('div');preview.className='feed-shorts-preview';
    const image=document.createElement('img');image.src=makeShortsTestFrame(format);image.alt='';image.draggable=false;
    preview.append(image);card.append(preview);
    const label=document.createElement('span');label.textContent='Тестовый ролик '+format;card.append(label);
    card.addEventListener('click',()=>openShortsModal(index,card));
    row.append(card);
  });
  return shelf;
}
function appendVideos(count = 3) {
  const samples = categoryIndex === 0 ? homeVideoSamples
    : homeVideoSamples.filter(video => video.category === categoryIndex);
  const batch = document.createDocumentFragment();
  for (let i = 0; i < count; i++) {
    const video = samples[(nextVideoNumber - 1) % samples.length];
    batch.appendChild(createVideoCard(video));
    nextVideoNumber++;
    if(categoryIndex===0&&nextVideoNumber===3)batch.appendChild(createShortsShelf());
  }
  feed.appendChild(batch);
}

// Интерактивные горизонтальные переходы между категориями.
// ===== 20. ГОРИЗОНТАЛЬНЫЕ ПЕРЕХОДЫ МЕЖДУ КАТЕГОРИЯМИ =====



// Проверяет, разрешён ли свайп по главной ленте.
function categorySwipeAvailable() {
  return !feed.hidden && !feed.inert && !navigation.searching && !navigation.notificationsOpen &&
    !closingNotifications && !navigation.videoOpen && !navigation.videoClosing && !navigation.shortsModal && options.hidden;
}

// Удаляет временную соседнюю страницу и отменяет анимации перехода.
function cancelCategorySwipe() {
  const state = categorySwipe;
  categorySwipe = null;
  categorySwipeAnimations.forEach(animation => animation.cancel());
  categorySwipeAnimations = [];
  state?.page?.remove();
  feed.style.transform = '';
  screen.classList.remove('is-category-swiping');
  if (state && screen.hasPointerCapture(state.id)) screen.releasePointerCapture(state.id);
}

// Создаёт временную ленту соседней категории для интерактивного перехода.
function buildCategorySwipePage(index) {
  const page = document.createElement('div');
  page.className = 'content-area category-swipe-page';
  page.setAttribute('aria-hidden', 'true');
  page.inert = true;
  const samples = index === 0 ? homeVideoSamples : homeVideoSamples.filter(video => video.category === index);
  for (let i = 0; i < 6; i++) {page.appendChild(createVideoCard(samples[i % samples.length]));if(index===0&&i===1)page.appendChild(createShortsShelf());}
  screen.appendChild(page);
  return page;
}

// Сдвигает обе ленты вслед за пальцем; на границе использует сопротивление.
function paintCategorySwipe(state, dx) {
  const width = Math.max(1, screen.clientWidth);
  const direction = dx < 0 ? 1 : -1;
  const index = categoryIndex + direction;
  const valid = index >= 0 && index < categoryButtons.length;
  if (state.index !== index) {
    state.page?.remove();
    state.page = valid ? buildCategorySwipePage(index) : null;
    state.index = index;
  }
  state.direction = direction;
  state.offset = valid ? Math.max(-width, Math.min(width, dx))
    : Math.sign(dx) * Math.min(width * .12, Math.abs(dx) * .22);
  feed.style.transform = 'translateX(' + state.offset + 'px)';
  if (state.page) state.page.style.transform = 'translateX(' + (direction * width + state.offset) + 'px)';
}

// Завершает переход к соседней категории или возвращает исходную.
function settleCategorySwipe(state, complete) {
  if (categorySwipe !== state) return;
  state.settling = true;
  const width = screen.clientWidth;
  const from = state.offset || 0;
  const to = complete ? -state.direction * width : 0;
  const finish = () => {
    if (categorySwipe !== state) return;
    const index = state.index;
    cancelCategorySwipe();
    if (complete) selectCategory(index);
  };
  if (reduceMotion.matches || !feed.animate || Math.abs(to - from) < 1) {
    finish();
    return;
  }
  const timing = { duration: CATEGORY_PAGE_MS, easing: 'cubic-bezier(.2,.75,.25,1)', fill: 'forwards' };
  const outgoing = feed.animate([
    { transform: 'translateX(' + from + 'px)' },
    { transform: 'translateX(' + to + 'px)' }
  ], timing);
  categorySwipeAnimations.push(outgoing);
  if (state.page) {
    categorySwipeAnimations.push(state.page.animate([
      { transform: 'translateX(' + (state.direction * width + from) + 'px)' },
      { transform: 'translateX(' + (state.direction * width + to) + 'px)' }
    ], timing));
  }
  outgoing.onfinish = finish;
}


// Отменяет активный горизонтальный жест при потере указателя.
function abortCategoryPointer(event) {
  const state = categorySwipe;
  if (!state || state.settling || (event && state.id !== event.pointerId)) return;
  if (state.dragging) settleCategorySwipe(state, false);
  else cancelCategorySwipe();
}

// ===== АДАПТИВНЫЙ НИЖНИЙ БАР ГЛАВНОЙ ЛЕНТЫ =====
// Общая физика адаптивного бара для главной ленты и поисковой выдачи.
// Положительное изменение scrollTop означает движение контента вверх.
// Небольшой накопительный порог не даёт бару дрожать от микропрокрутки.

function resetFeedNavigation() {
  setLayoutState({feedCompact:false});
  feedNavLastY = Math.max(0, feed.scrollTop);
  feedNavTravel = 0;
}
function nextFeedNavState(state, y, enabled) {
  const delta = y - state.lastY;
  if (!enabled) return { ...state, lastY: y, travel: 0 };
  if (y <= 1) return { compact: false, lastY: y, travel: 0 };
  if (!delta) return state;
  const travel = Math.sign(delta) === Math.sign(state.travel) ? state.travel + delta : delta;
  if (Math.abs(travel) < FEED_NAV_THRESHOLD)
    return { ...state, lastY: y, travel };
  return { compact: travel > 0, lastY: y, travel: 0 };
}
function updateFeedNavigation() {
  const y = Math.max(0, feed.scrollTop);
  const enabled = !feed.hidden && !navigation.searching && !navigation.notificationsOpen && !closingNotifications &&
    !navigation.videoOpen && !navigation.videoClosing && !navigation.shortsModal && !tabGesture && !categorySwipe?.dragging;
  const next = nextFeedNavState({
    compact: screen.classList.contains('is-feed-nav-compact'),
    lastY: feedNavLastY, travel: feedNavTravel
  }, y, enabled);
  feedNavLastY = next.lastY;
  feedNavTravel = next.travel;
  if (enabled&&layoutState.feedCompact!==next.compact) setLayoutState({feedCompact:next.compact});
}


// Подключается из app.js в исходном порядке инициализации.
function initFeedSwipe() {
  screen.addEventListener('pointerdown', event => {
    // Жест начинается на ленте или боковой зоне, но не на кнопках.
    if (!event.isPrimary || event.button !== 0 || !categorySwipeAvailable()) return;
    const hit = event.target;
    if(hit.closest('.feed-shorts-shelf'))return;
    if (!feed.contains(hit) && !hit.closest('.touch-shield--left, .touch-shield--right')) return;
    if (categorySwipe?.settling) return;
    if (categorySwipe) return;
    suppressCategoryClick = false;
    categorySwipe = { id: event.pointerId, x: event.clientX, y: event.clientY,
      start: performance.now(), dragging: false, settling: false, page: null, index: categoryIndex, offset: 0 };
  });

  screen.addEventListener('pointermove', event => {
    const state = categorySwipe;
    if (!state || state.id !== event.pointerId || state.settling) return;
    const dx = event.clientX - state.x;
    const dy = event.clientY - state.y;
    if (!state.dragging) {
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
        cancelCategorySwipe();
        return;
      }
      if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy) * 1.25) return;
      state.dragging = true;
      suppressCategoryClick = true;
      screen.classList.add('is-category-swiping');
      screen.setPointerCapture(event.pointerId);
    }
    if (event.cancelable) event.preventDefault();
    paintCategorySwipe(state, dx);
  });

  screen.addEventListener('pointerup', event => {
    const state = categorySwipe;
    if (!state || state.id !== event.pointerId || state.settling) return;
    if (!state.dragging) { cancelCategorySwipe(); return; }
    const dx = event.clientX - state.x;
    const distance = Math.abs(dx);
    const width = screen.clientWidth;
    const speed = distance / Math.max(1, performance.now() - state.start);
    paintCategorySwipe(state, dx);
    const complete = !!state.page && (distance >= width * .25 || (distance >= 35 && speed >= .5));
    settleCategorySwipe(state, complete);
  });

}

// Подключается из app.js в исходном порядке инициализации.
function initFeedSwipeCleanupAndInitialCards() {
  screen.addEventListener('pointercancel', abortCategoryPointer);
  screen.addEventListener('lostpointercapture', abortCategoryPointer);
  screen.addEventListener('pointerleave', event => {
    if (categorySwipe && !categorySwipe.dragging && !categorySwipe.settling) abortCategoryPointer(event);
  });
  window.addEventListener('blur', () => cancelCategorySwipe());
  window.addEventListener('resize', () => cancelCategorySwipe());
  screen.addEventListener('click', event => {
    if (suppressCategoryClick && event.detail !== 0) {
      suppressCategoryClick = false;
      if (feed.contains(event.target) || event.target === screen) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }
  }, true);
  // Новое касание не относится к синтетическому click после свайпа.
  screen.addEventListener('pointerdown', () => { suppressCategoryClick = false; }, true);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') cancelCategorySwipe();
  });

  // Начальная лента и подгрузка используют общий конструктор.
  appendVideos(6);

}

// Подключается из app.js в исходном порядке инициализации.
function initFeedScroll() {
  feed.addEventListener('scroll', () => {
    updateFeedNavigation();
    if (feed.hidden || navigation.shortsModal || categorySwipe?.dragging) return;
    const remaining = feed.scrollHeight - feed.scrollTop - feed.clientHeight;

    // Добавляем следующую порцию до достижения конца списка.
    if (remaining <= feed.clientHeight / 3) {
      appendVideos();
    }
  }, { passive: true });


}
