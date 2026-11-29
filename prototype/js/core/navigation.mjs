// Liquid Snake — маршруты и состояние навигации, независимо от DOM.
function createNavigation(){
  const roots=['home','shorts','settings'];
  let root='home',temporary=null,modal=null,suspendedSearch=null;
  const stacks=Object.fromEntries(roots.map(id=>[id,[]]));
  return Object.freeze({
    snapshot(){return {root,hierarchy:[...stacks[root]],temporary:temporary&&{...temporary},modal:modal&&{...modal}};},
    get root(){return root;},
    // Search never owns a root; its origin remains the selected root.
    get shortsOrigin(){return modal?.id==='shorts'?root:'shorts';},
    get searching(){return temporary?.id==='search';},
    get resultsShown(){return temporary?.stage==='results';},
    get notificationsOpen(){return stacks[root].at(-1)==='notifications';},
    get shortsModal(){return modal?.id==='shorts';},
    get shortsModalTransitioning(){return modal?.id==='shorts'&&modal.phase!=='open';},
    get shortsActive(){return root==='shorts'||modal?.id==='shorts';},
    get videoOpen(){return modal?.id==='video'&&modal.phase!=='closing';},
    get videoOpening(){return modal?.id==='video'&&modal.phase==='opening';},
    get videoClosing(){return modal?.id==='video'&&modal.phase==='closing';},
    // Explicit destination: commit the root and discard the temporary route atomically.
    // Never restore an origin as an intermediate step of root selection.
    selectRoot(id){if(!roots.includes(id))throw Error('Unknown root '+id);root=id;temporary=null;suspendedSearch=null;},
    push(id){if(stacks[root].at(-1)!==id)stacks[root].push(id);},
    pop(id){if(stacks[root].at(-1)===id)stacks[root].pop();},
    beginSearch(){temporary={id:'search',stage:'results'};},
    setSearchStage(stage){if(temporary&&['suggestions','results'].includes(stage))temporary={id:'search',stage};},
    endSearch(){temporary=null;},
    presentModal(id){if(modal)throw Error('Modal already active');if(id==='shorts'){suspendedSearch=temporary;temporary=null;}modal={id,phase:'opening'};},
    setModalPhase(phase){if(!modal||!['opening','open','closing'].includes(phase))throw Error('Invalid modal phase');modal={...modal,phase};if(modal.id==='shorts'&&phase==='closing'&&suspendedSearch){temporary=suspendedSearch;suspendedSearch=null;}},
    dismissModal({restoreSearch=true}={}){if(restoreSearch&&suspendedSearch)temporary=suspendedSearch;suspendedSearch=null;modal=null;}
  });
}
function resolveBackAction(route,{filtersOpen=false,categoryOpen=false}={}){
  if(route.modal)return route.modal.phase==='closing'?null:route.modal.id==='shorts'?'shorts-modal':route.modal.id==='video'?'video':null;
  if(route.temporary?.id==='search')return filtersOpen?'search-filters':route.temporary.stage==='suggestions'?'search-edit':'search';
  if(route.hierarchy.at(-1)==='notifications')return 'notifications';
  if(categoryOpen)return 'category';
  // Корневые разделы равноправны: жест назад не переключает вкладки.
  return null;
}

export { createNavigation, resolveBackAction };
