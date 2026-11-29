// Временный адаптер классических скриптов. Реализация: core/media.mjs.
const { createMediaSession, createPlaybackCoordinator }=LiquidSnakeCore;
const mediaSession=createMediaSession();
const playbackCoordinator=createPlaybackCoordinator(mediaSession);
