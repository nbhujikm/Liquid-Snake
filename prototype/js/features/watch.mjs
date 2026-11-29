
// Each instance owns its local state; other systems are supplied as ports.
export function createWatchFeature({videoDetails,videoModal,videoPreview,videoPip,videoPipExpand,homeVideoSamples,homePalettes,createVideoCard}){

// Метаданные и рекомендации видео.
// Подбирает три локальные рекомендации с приоритетом темы и канала.
function renderWatchRecommendations(video) {
  const list = videoDetails.querySelector('.watch-recommendation-list');
  list.replaceChildren();
  const source = homeVideoSamples.find(sample => sample.title === video.title);
  const category = video.category ?? source?.category;
  const alternatives = homeVideoSamples.filter(sample => sample.title !== video.title);
  const related = alternatives.filter(sample => category !== undefined && sample.category === category);
  const sameChannel = alternatives.filter(sample => sample.channel === video.channel && !related.includes(sample));
  const other = alternatives.filter(sample => !related.includes(sample) && !sameChannel.includes(sample));
  for (const sample of [...related, ...sameChannel, ...other].slice(0, 3)) {
    const card = createVideoCard(sample);
    // Рекомендации пока демонстрационные, без навигации.
    card.removeAttribute('role');
    card.removeAttribute('tabindex');
    card.removeAttribute('aria-label');
    // Клонирование убирает обработчики активации карточки.
    list.appendChild(card.cloneNode(true));
  }
}


function renderWatchContent(video){
  videoModal.querySelector('.video-modal-title').textContent = video.title;
  videoModal.querySelector('.video-modal-meta').textContent = video.meta;
  videoModal.querySelector('.video-modal-channel-name').textContent = video.channel;
  videoModal.querySelector('.video-modal-avatar').textContent = video.initials;
  videoModal.querySelector('.video-player-duration').textContent = video.duration;
  const colors = video.colors || homePalettes[0];
  videoPreview.style.setProperty('--preview-bg', colors[0]);
  videoPreview.style.setProperty('--preview-end', colors[1]);
  videoPreview.style.setProperty('--preview-ink', colors[2]);
  videoPip.style.setProperty('--preview-bg', colors[0]);
  videoPip.style.setProperty('--preview-end', colors[1]);
  videoPip.style.setProperty('--preview-ink', colors[2]);
  videoPip.querySelector('.video-pip-duration').textContent = video.duration;
  videoPipExpand.setAttribute('aria-label', 'Развернуть: ' + video.title);
  renderWatchRecommendations(video);
  videoDetails.scrollTop = 0;
}
  return Object.freeze({renderWatchRecommendations, renderWatchContent});
}
