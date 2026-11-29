// Временный адаптер к dom/layers.mjs.
const { releaseSurfaceFocus, setSurfaceAccessible, lockBackgroundLayers, restoreBackgroundLayers, mountLayerElements, restoreLayerElements, collectLayerErrors }=LiquidSnakeCore;
function reportLayerErrors(){return layerController.validate();}
