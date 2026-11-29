// Общая механика компактного бара. Не знает о DOM, маршрутах или типе ленты.
function nextAdaptiveNavState(state,y,enabled,threshold=12){
  y=Math.max(0,Number.isFinite(y)?y:0);
  const delta=y-state.lastY;
  if(!enabled)return {...state,lastY:y,travel:0};
  if(y<=1)return {compact:false,lastY:y,travel:0};
  if(!delta)return state;
  const travel=Math.sign(delta)===Math.sign(state.travel)?state.travel+delta:delta;
  return Math.abs(travel)<threshold?{...state,lastY:y,travel}:{compact:travel>0,lastY:y,travel:0};
}
function createAdaptiveNavigation(readCompact,writeCompact,{threshold=12}={}){
  let lastY=0,travel=0;
  function rebase(y){lastY=Math.max(0,Number.isFinite(y)?y:0);travel=0;}
  return Object.freeze({
    rebase,
    reset(y){rebase(y);if(readCompact())writeCompact(false);},
    update(y,enabled){
      const compact=readCompact(),next=nextAdaptiveNavState({compact,lastY,travel},y,enabled,threshold);
      lastY=next.lastY;travel=next.travel;
      if(enabled&&compact!==next.compact)writeCompact(next.compact);
      return next;
    }
  });
}

export { nextAdaptiveNavState, createAdaptiveNavigation };
