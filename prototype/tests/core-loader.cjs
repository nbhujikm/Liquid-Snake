// Переходный адаптер DOM-тестов. Ядро импортируется нативно.
async function runWithCore(source){
  const core=await import('../js/core/index.mjs');
  const dom=await import('../js/dom/index.mjs');
  const engine=await import('../js/engine/index.mjs');
  const features=await import('../js/features/index.mjs');
  const {createRouteController}=await import('../js/navigation/controller.mjs');
  return new Function('LiquidSnakeCore',source)({...core,...dom,...engine,...features,createRouteController});
}
module.exports={runWithCore};
