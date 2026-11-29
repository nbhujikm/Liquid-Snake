import { resolveScreenLayout } from '../core/layouts.mjs';
import { setSurfaceAccessible } from './layers.mjs';

// Projection of an explicit route and layout snapshot. No media side effects.
export function renderScreen({screen,controlLayer,searchFilterMenu,videoModal},route,ui,{closingNotifications=false}={}){
  const next=resolveScreenLayout(route,ui);
  const searching=route.temporary?.id==='search',resultsShown=route.temporary?.stage==='results';
  const notificationsOpen=route.hierarchy.at(-1)==='notifications';
  const shortsModal=route.modal?.id==='shorts',videoOpen=route.modal?.id==='video'&&route.modal.phase!=='closing',videoClosing=route.modal?.id==='video'&&route.modal.phase==='closing';
  screen.dataset.screen=next.key;screen.dataset.root=route.root;
  screen.dataset.shortsOrigin=shortsModal?route.root:'shorts';
  screen.dataset.modal=route.modal?.id||'';screen.dataset.modalPhase=route.modal?.phase||'';
  controlLayer.dataset.layout=next.key;controlLayer.dataset.top=next.layout.top;controlLayer.dataset.bottom=next.layout.bottom;
  const shortsPresented=route.root==='shorts'||(route.modal?.id==='shorts'&&route.modal.phase!=='closing');
  screen.classList.toggle('is-shorts',shortsPresented);
  screen.classList.toggle('is-shorts-modal',shortsModal);
  screen.classList.toggle('is-shorts-nav-open',shortsPresented&&ui.shortsExpanded);
  screen.classList.toggle('is-searching',searching);
  screen.classList.toggle('has-search-results',resultsShown);
  screen.classList.toggle('is-search-editing',searching&&!resultsShown);
  const filtersOpen=searching&&resultsShown&&ui.searchFiltersOpen;
  screen.classList.toggle('is-search-filters-open',filtersOpen);
  searchFilterMenu.hidden=!filtersOpen;searchFilterMenu.inert=!filtersOpen;
  screen.classList.toggle('is-notifying',notificationsOpen);
  screen.classList.toggle('has-overlay',searching||notificationsOpen||closingNotifications);
  // Видимость горизонтального окна зависит только от его собственного маршрута.
  const watchActive=route.modal?.id==='video';
  if(!watchActive)setSurfaceAccessible(videoModal,false);
  videoModal.hidden=!watchActive;
  screen.classList.toggle('is-video-open',watchActive&&videoOpen);
  screen.classList.toggle('is-video-closing',watchActive&&videoClosing);
  return next;
}
