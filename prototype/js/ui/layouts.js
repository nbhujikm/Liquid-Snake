// Реестр декларативных раскладок. Геометрия определяется CSS.
const SCREEN_LAYOUTS=Object.freeze({
  home:{content:'feed',top:'categories-notifications-search',bottom:'tabs',controls:['category-picker','notifications-button','top-search-button','bottom-navigation']},
  'home-compact':{content:'feed',top:'categories-notifications-search',bottom:'compact-tabs',controls:['category-picker','notifications-button','top-search-button','bottom-navigation']},
  shorts:{content:'shorts',top:'shorts-tools-search',bottom:'shorts-split',controls:['shorts-controls','top-search-button','shorts-context','bottom-navigation','shorts-audio']},
  'shorts-expanded':{content:'shorts',top:'shorts-tools-search',bottom:'tabs-accessory',controls:['shorts-controls','top-search-button','shorts-context','bottom-navigation']},
  subscriptions:{content:'section',top:'notifications-search',bottom:'tabs',controls:['notifications-button','top-search-button','bottom-navigation']},
  profile:{content:'section',top:'notifications-search',bottom:'tabs',controls:['notifications-button','top-search-button','bottom-navigation']},
  notifications:{content:'notifications',top:'back-title-sort',bottom:'hidden',controls:['notifications-back','notifications-heading','notifications-button']},
  'search-suggestions':{content:'suggestions',top:'search-cancel',bottom:'keyboard',controls:['search-layer','search-panel','top-search-button','search-keyboard']},
  'search-suggestions-no-keyboard':{content:'suggestions',top:'search-cancel',bottom:'tabs',controls:['search-layer','search-panel','top-search-button','top-search-button','bottom-navigation']},
  'search-results':{content:'results',top:'search-cancel',bottom:'tabs',controls:['search-panel','top-search-button','top-search-button','bottom-navigation']},
  video:{content:'watch',top:'player',bottom:'none',controls:[]}
});
const layoutState={shortsExpanded:false,feedCompact:false};
function resolveScreenLayout(route,ui){
  const base=route.root==='shorts'&&ui.shortsExpanded?'shorts-expanded':route.root==='home'&&ui.feedCompact?'home-compact':route.root;
  const temporary=route.temporary?.id==='search'?(route.temporary.stage==='results'?'search-results':ui.keyboardOpen?'search-suggestions':'search-suggestions-no-keyboard'):null;
  const last=route.hierarchy.at(-1);
  const key=temporary||(last==='search-results'?'search-results':last==='notifications'?'notifications':base);
  return {key,layout:SCREEN_LAYOUTS[key],base,modal:route.modal?SCREEN_LAYOUTS[route.modal.id]:null,route};
}
