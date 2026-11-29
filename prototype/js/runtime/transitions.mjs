// Presentation scenario. Dependencies and mutable domain ports are explicit.
export function createTransitionsController({bottomNavigation, navigation, renderScreenState, screen, searchKeyboard, searchLayer, searchState, setSurfaceAccessible}){
// SCENARIO_BEGIN
function paintSearchMorph(progress, keyboardProgress = searchState.searchKeyboardProgress) {
  searchState.searchMorphProgress = Math.max(0,Math.min(1,progress));
  searchState.searchKeyboardProgress = Math.max(0,Math.min(1,keyboardProgress));
  screen.style.setProperty('--search-keyboard-progress',String(searchState.searchKeyboardProgress));
  screen.classList.toggle('is-search-keyboard-visible',searchState.searchKeyboardProgress>0);
  renderScreenState();
  searchKeyboard.style.transform = 'translateY(' + ((1-searchState.searchKeyboardProgress)*100) + '%)';
  setSurfaceAccessible(searchKeyboard,searchState.searchKeyboardOpen&&navigation.searching&&!navigation.resultsShown);
}
function finishSearchMorph(target, keyboardTarget = 0) {
  paintSearchMorph(target, keyboardTarget);
  bottomNavigation.inert = navigation.notificationsOpen ||
    (navigation.searching && !navigation.resultsShown && searchState.searchKeyboardOpen);
}

// Освобождает захваченный указатель и очищает состояние свайпа.
function releaseSearchMorphDrag() {
  if (!searchState.searchMorphDrag) return;
  const id = searchState.searchMorphDrag.id;
  searchState.searchMorphDrag = null;
  if (searchLayer.hasPointerCapture(id)) searchLayer.releasePointerCapture(id);
}

function animateSearchMorph(target) {
  releaseSearchMorphDrag();
  finishSearchMorph(target,target && searchState.searchKeyboardOpen ? 1 : 0);
}
// SCENARIO_END
  return Object.freeze({paintSearchMorph,finishSearchMorph,releaseSearchMorphDrag,animateSearchMorph});
}
