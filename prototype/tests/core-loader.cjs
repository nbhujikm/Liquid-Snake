// Переходный адаптер DOM-тестов. Ядро импортируется нативно.
async function runWithCore(source){
  const core=await import('../js/core/index.mjs');
  return new Function('LiquidSnakeCore',source)(core);
}
module.exports={runWithCore};
