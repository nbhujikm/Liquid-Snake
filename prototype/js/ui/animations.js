// Временный адаптер. Реализация: engine/animations.mjs.
const {CONTROL_MOTION,GESTURE_TOKENS,PRESENTATION_MOTION,createAnimationEngine}=LiquidSnakeCore;
function controlTiming(...args){return animationEngine.controlTiming(...args);}
function runControlFrames(...args){return animationEngine.runControlFrames(...args);}
function controlRect(...args){return animationEngine.controlRect(...args);}
function cloneControlVisual(...args){return animationEngine.cloneControlVisual(...args);}
function captureCapsule(...args){return animationEngine.captureCapsule(...args);}
function stopCapsule(...args){return animationEngine.stopCapsule(...args);}
function animateCapsule(...args){return animationEngine.animateCapsule(...args);}
function startControlMerge(...args){return animationEngine.startControlMerge(...args);}
function createLayerZoom(...args){return animationEngine.createLayerZoom(...args);}
function buildControlGroupMesh(...args){return animationEngine.buildControlGroupMesh(...args);}
