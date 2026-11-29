
// Each instance owns its local state; other systems are supplied as ports.
export function createVideoCardsFeature({document,homePalettes,openVideo}){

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
  return Object.freeze({bindVideoCard, createVideoCard});
}
