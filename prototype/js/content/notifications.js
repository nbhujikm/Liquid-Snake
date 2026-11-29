// Временный адаптер. Реализация: features/notifications.mjs.
const notificationsFeature=LiquidSnakeCore.createNotificationsFeature({screen,notificationButton,notificationsList,notificationsBack,navigation,layoutState,isClosingNotifications:()=>isClosingNotifications(),setSearchFiltersOpen:(...args)=>setSearchFiltersOpen(...args),cancelSearchEditing:(...args)=>cancelSearchEditing(...args),setNotifications:(...args)=>setNotifications(...args)});
function syncSortButton(...args){return notificationsFeature.syncSortButton(...args);}
function toggleNotificationSort(...args){return notificationsFeature.toggleNotificationSort(...args);}
function initNotifications(...args){return notificationsFeature.initNotifications(...args);}
