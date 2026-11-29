// Source-level regression harness only. Production uses native controller factories.
// The older focused scenarios inject local doubles into the exact native function bodies.
// New integration tests should import the public factories instead.
const fs=require('node:fs'),path=require('node:path');
const aliases={
  "ui/physics.js": "// Временный адаптер классических скриптов. Реализация: core/physics.mjs.\nconst { controlEase, splitCapsuleGeometry, createCapsuleMergeMesh, stepCapsuleMergeMesh, capsulePath, capsuleMergeEase, capsuleMergeFrame, pipFlightGeometry, capsuleGroupFrame, watchDetachTiming, watchFlightEase, watchDetachGeometry, watchBarTiming, watchBarGeometry, watchReturnBarGeometry, capsuleMeshBridge, meshCapsulePath, groupMeshGeometry, groupMeshFrame, createGroupMeshTimeline }=LiquidSnakeCore;\n",
  "ui/layouts.js": "// Временный адаптер классических скриптов. Реализация: core/layouts.mjs.\nconst { SCREEN_LAYOUTS, createLayoutState, resolveScreenLayout }=LiquidSnakeCore;\nconst layoutState=createLayoutState();\n",
  "ui/adaptive-navigation.js": "// Временный адаптер классических скриптов. Реализация: core/adaptive-navigation.mjs.\nconst { nextAdaptiveNavState, createAdaptiveNavigation }=LiquidSnakeCore;\n",
  "media/session.js": "// Временный адаптер классических скриптов. Реализация: core/media.mjs.\nconst { createMediaSession, createPlaybackCoordinator }=LiquidSnakeCore;\nconst mediaSession=createMediaSession();\nconst playbackCoordinator=createPlaybackCoordinator(mediaSession);\n",
  "ui/layers.js": "// Временный адаптер к dom/layers.mjs.\nconst { releaseSurfaceFocus, setSurfaceAccessible, lockBackgroundLayers, restoreBackgroundLayers, mountLayerElements, restoreLayerElements, collectLayerErrors }=LiquidSnakeCore;\nfunction reportLayerErrors(){return layerController.validate();}\n",
  "navigation/router.js": "const {createNavigation,resolveBackAction}=LiquidSnakeCore;\nconst navigation=createNavigation();\n"
};
const names={
  "ui/renderer.js": "renderer",
  "ui/indicators.js": "indicators",
  "ui/transitions.js": "transitions",
  "ui/watch-transitions.js": "watchTransitions",
  "ui/components.js": "components",
  "navigation/modal.js": "watchModal",
  "navigation/shorts-modal.js": "shortsModal",
  "ui/gestures.js": "gestures",
  "ui/interaction.js": "interaction",
  "media/presentation.js": "mediaPresentation"
};
function loadScenario(file){
  if(Object.hasOwn(aliases,file))return aliases[file];
  const name=names[file];
  if(!name)throw Error('Unknown test scenario '+file);
  // Normalize checkout line endings before matching scenario markers.
  const source=fs.readFileSync(path.join(__dirname,'..','js','runtime',name+'.mjs'),'utf8').replace(/\r\n?/g,'\n');
  let body=source.split('// SCENARIO_BEGIN\n')[1]?.split('\n// SCENARIO_END')[0];
  if(body===undefined)throw Error('Missing scenario boundaries: '+file);
  body=body.replace(/\b(?:searchState|gestureState|watchState|shortsState)\./g,'')
    .replaceAll('controlLayer:layerController.activeControls','controlLayer')
    .replaceAll('layerController.activeControls','controlLayer');
  if(name==='renderer')body='const {renderScreen}=LiquidSnakeCore;\n'+body;
  if(name==='indicators')body='const gestureMath=LiquidSnakeCore.gestureMath;\n'+body;
  return body;
}
module.exports={loadScenario};
