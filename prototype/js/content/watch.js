// Временный адаптер. Реализация: features/watch.mjs.
const watchFeature=LiquidSnakeCore.createWatchFeature({videoDetails,videoModal,videoPreview,videoPip,videoPipExpand,homeVideoSamples,homePalettes,createVideoCard:(...args)=>createVideoCard(...args)});
function renderWatchRecommendations(...args){return watchFeature.renderWatchRecommendations(...args);}
function renderWatchContent(...args){return watchFeature.renderWatchContent(...args);}
