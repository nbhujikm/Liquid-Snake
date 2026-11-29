// Временная точка импорта для адаптера. Новые компоненты импортируют нужный модуль напрямую.
export { createNavigation, resolveBackAction } from './navigation.mjs';
export { controlEase, splitCapsuleGeometry, createCapsuleMergeMesh, stepCapsuleMergeMesh, capsulePath, capsuleMergeEase, capsuleMergeFrame, pipFlightGeometry, capsuleGroupFrame, watchDetachTiming, watchFlightEase, watchDetachGeometry, watchBarTiming, watchBarGeometry, watchReturnBarGeometry, capsuleMeshBridge, meshCapsulePath, groupMeshGeometry, groupMeshFrame, createGroupMeshTimeline } from './physics.mjs';
export { SCREEN_LAYOUTS, createLayoutState, resolveScreenLayout } from './layouts.mjs';
export { createMediaSession, createPlaybackCoordinator } from './media.mjs';
export { nextAdaptiveNavState, createAdaptiveNavigation } from './adaptive-navigation.mjs';
