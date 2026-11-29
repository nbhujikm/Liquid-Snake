// Переходный адаптер DOM-тестов. Ядро импортируется нативно.
async function runWithCore(source){
  const core=await import('../js/core/index.mjs');
  const dom=await import('../js/dom/index.mjs');
  const engine=await import('../js/engine/index.mjs');
  return new Function('LiquidSnakeCore',source)({...core,...dom,...engine});
}
module.exports={runWithCore};
