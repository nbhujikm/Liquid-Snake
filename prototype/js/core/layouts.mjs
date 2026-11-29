// Реестр декларативных раскладок. Геометрия определяется CSS.
const SCREEN_LAYOUTS=Object.freeze({
  home:{content:'feed',top:'categories-notifications',bottom:'tabs',controls:['category-picker','notifications-button','bottom-navigation']},
  'home-compact':{content:'feed',top:'categories-notifications',bottom:'compact-tabs',controls:['category-picker','notifications-button','bottom-navigation']},
  shorts:{content:'shorts',top:'shorts-tools',bottom:'shorts-split',controls:['shorts-controls','shorts-context','bottom-navigation','shorts-search']},
  'shorts-expanded':{content:'shorts',top:'shorts-tools',bottom:'tabs-accessory',controls:['shorts-controls','shorts-context','bottom-navigation']},
  settings:{content:'section',top:'notifications',bottom:'tabs',controls:['notifications-button','bottom-navigation']},
  notifications:{content:'notifications',top:'back-title-sort',bottom:'hidden',controls:['notifications-back','notifications-heading','notifications-button']},
  'search-suggestions':{content:'suggestions',top:'search-cancel',bottom:'keyboard',controls:['search-panel','notifications-button','search-keyboard']},
  'search-suggestions-no-keyboard':{content:'suggestions',top:'search-cancel',bottom:'tabs',controls:['search-panel','notifications-button','bottom-navigation']},
  'search-results':{content:'results',top:'search-filters',bottom:'tabs',controls:['search-panel','notifications-button','bottom-navigation']},
  'search-filters':{content:'results',top:'search-filters',bottom:'tabs',controls:['search-panel','notifications-button','search-filter-menu','bottom-navigation']},
  'search-results-compact':{content:'results',top:'search-filters',bottom:'compact-tabs',controls:['search-panel','notifications-button','bottom-navigation']},
  'search-filters-compact':{content:'results',top:'search-filters',bottom:'compact-tabs',controls:['search-panel','notifications-button','search-filter-menu','bottom-navigation']},
  video:{content:'watch',top:'player',bottom:'none',controls:[]}
});
function createLayoutState(){return {shortsExpanded:false,feedCompact:false,searchCompact:false,searchFiltersOpen:false};}
function resolveScreenLayout(route,ui){
  const base=route.root==='shorts'&&ui.shortsExpanded?'shorts-expanded':route.root==='home'&&ui.feedCompact?'home-compact':route.root;
  const shortsModal=route.modal?.id==='shorts';
  const shortsPresented=shortsModal&&route.modal.phase!=='closing';
  const temporary=route.temporary?.id==='search'?(route.temporary.stage==='results'?(ui.searchFiltersOpen?(ui.searchCompact?'search-filters-compact':'search-filters'):(ui.searchCompact?'search-results-compact':'search-results')):ui.keyboardOpen?'search-suggestions':'search-suggestions-no-keyboard'):null;
  const key=shortsPresented?(ui.shortsExpanded?'shorts-expanded':'shorts'):temporary||(route.hierarchy.at(-1)==='notifications'?'notifications':base);
  return {key,layout:SCREEN_LAYOUTS[key],base,modal:route.modal?SCREEN_LAYOUTS[shortsModal?(ui.shortsExpanded?'shorts-expanded':'shorts'):route.modal.id]:null,route};
}

export { SCREEN_LAYOUTS, createLayoutState, resolveScreenLayout };
