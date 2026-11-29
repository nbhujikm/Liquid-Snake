// Временный адаптер классических скриптов. Реализация: core/navigation.mjs.
const { createNavigation, resolveBackAction }=LiquidSnakeCore;
const navigation=createNavigation();

function initGlobalEscape(...args){return routeController.initGlobalEscape(...args);}
function currentBackAction(...args){return routeController.currentBackAction(...args);}
function performBackAction(...args){return routeController.performBackAction(...args);}
