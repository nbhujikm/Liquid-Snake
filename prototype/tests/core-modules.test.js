// Нативные ES-модули: проверяем публичный контракт и изоляцию экземпляров.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
(async()=>{
 const nav=await import('../js/core/navigation.mjs'),media=await import('../js/core/media.mjs'),
   layouts=await import('../js/core/layouts.mjs'),physics=await import('../js/core/physics.mjs'),
   adaptive=await import('../js/core/adaptive-navigation.mjs');
 const a=nav.createNavigation(),b=nav.createNavigation();
 a.selectRoot('shorts');assert.equal(b.root,'home');
 a.presentModal('video');assert.equal(b.snapshot().modal,null);
 assert.equal(nav.resolveBackAction(a.snapshot()),'video');
 const m=media.createMediaSession(),n=media.createMediaSession();
 m.load({title:'test'});m.seek(42);assert.equal(n.snapshot().video,null);
 const c=media.createPlaybackCoordinator(m),d=media.createPlaybackCoordinator(n);
 c.requestPip(true);assert.equal(c.resolve(b.snapshot()).pipVisible,true);
 assert.equal(d.resolve(b.snapshot()).pipRequested,false);
 const first=layouts.createLayoutState(),second=layouts.createLayoutState();
 first.feedCompact=true;assert.equal(second.feedCompact,false);
 assert.equal(layouts.resolveScreenLayout(b.snapshot(),first).key,'home-compact');
 assert(!layouts.SCREEN_LAYOUTS['search-suggestions'].controls.includes('search-layer'));
 assert.equal(physics.controlEase(0),0);assert.equal(physics.controlEase(1),1);
 const state={compact:false,lastY:0,travel:0};
 assert.equal(adaptive.nextAdaptiveNavState(state,20,true).compact,true);
 assert.equal(state.compact,false);
 assert.equal(globalThis.LiquidSnakeCore,undefined);
 const root=path.join(__dirname,'..');
 const js=path.join(root,'js');
 const walk=dir=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(dir,e.name)):[path.join(dir,e.name)]);
 assert(walk(js).every(file=>file.endsWith('.mjs')),'production contains only native modules');
 for(const file of walk(js))assert(!/\bLiquidSnakeCore\b|legacy-manifest|loadLegacyScript/.test(fs.readFileSync(file,'utf8')),file+' must not depend on legacy bootstrap');
 const entry=fs.readFileSync(path.join(js,'main.mjs'),'utf8');
 assert.match(entry,/import \{createApplication\} from '\.\/application\.mjs'/);
 assert(!entry.includes("createElement('script')"));
 const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
 assert.match(html,/<script type="module" src="\.\/js\/main\.mjs"><\/script>/);
 assert.equal([...html.matchAll(/<script\b/g)].length,1);
 console.log('native ES module exports, independent instances and module-only production passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
