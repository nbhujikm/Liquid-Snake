const assert=require('node:assert/strict');
(async()=>{
 const {createApplication}=await import('../js/application.mjs');
 const {createApplicationState}=await import('../js/runtime/state.mjs');
 const a=createApplicationState(),b=createApplicationState();
 a.searchState.searchKeyboardOpen=true;a.gestureState.categoryIndex=3;a.watchState.pipPosition={x:1,y:1};a.shortsState.shortsElapsed=12;
 assert.equal(b.searchState.searchKeyboardOpen,false);
 assert.equal(b.gestureState.categoryIndex,0);
 assert.equal(b.watchState.pipPosition,null);
 assert.equal(b.shortsState.shortsElapsed,0);
 // Minimal DOM for composition and initialization. This does not simulate browser painting.
 function fixture(){
   const document={activeElement:null,hidden:false,handlers:{},addEventListener(k,fn){(this.handlers[k]??=[]).push(fn)},querySelectorAll(){return []}};
   function node(){
     const classes=new Set(),attrs=new Map(),queries=new Map();
     const el={ownerDocument:document,children:[],dataset:{},style:{setProperty(){}},classList:{add(...k){k.forEach(x=>classes.add(x))},remove(...k){k.forEach(x=>classes.delete(x))},toggle(k,v){v?classes.add(k):classes.delete(k)},contains:k=>classes.has(k)},
       handlers:{},hidden:false,inert:false,scrollTop:0,scrollLeft:0,clientWidth:420,clientHeight:910,scrollHeight:1000,value:'',
       setAttribute(k,v){attrs.set(k,v)},getAttribute:k=>attrs.get(k)||null,removeAttribute(k){attrs.delete(k)},
       addEventListener(k,fn){(this.handlers[k]??=[]).push(fn)},querySelector(k){if(!queries.has(k))queries.set(k,node());return queries.get(k)},querySelectorAll(){return []},
       append(...els){for(const x of els){this.children.push(x);x.parentElement=this;}},appendChild(x){this.append(x);return x;},replaceChildren(...els){this.children=[];this.append(...els);},
       getClientRects(){return [];},getBoundingClientRect(){return {left:20,top:20,width:80,height:48,right:100,bottom:68}},getAnimations(){return []},
       hasPointerCapture(){return false},setPointerCapture(){},releasePointerCapture(){},focus(){document.activeElement=this},blur(){if(document.activeElement===this)document.activeElement=null},
       contains(x){return x===this||this.children.some(n=>n.contains?.(x))},remove(){},toggleAttribute(){}};
     return el;
   }
   document.createElement=()=>node();document.createDocumentFragment=()=>node();
   const screen=node(),tabButtons=['home','shorts','settings','search'].map(id=>{const n=node();n.dataset.tab=id;n.textContent=id;return n;});
   tabButtons[0].setAttribute('aria-current','page');
   const domKeys=["feed","sectionPanel","sectionTitle","picker","trigger","options","categorySelection","rootControlLayer","shortsModal","shortsModalControls","searchLayer","notificationButton","notificationsLayer","notificationsList","notificationsBack","notificationsHeading","bottomNavigation","searchPanel","searchInput","searchSuggestions","searchKeyboard","keyboardRows","keyboardHide","searchResultsPage","searchResults","searchFilterMenu","tabBar","tabSelection","videoModal","videoPlayer","videoPreview","videoDetails","videoPip","videoPipExpand","shortsPlayer","shortsControls","shortsSearch","shortsContext","shortsProgress","shortsTrack","shortsFill","shortsFeedback","shortsSubscribe","shortsFeedTrack"];
   const dom=Object.fromEntries(domKeys.map(k=>[k,node()]));
   Object.assign(dom,{screen,tabButtons,shortsTab:tabButtons[1],searchTab:tabButtons[3],categoryButtons:[node(),node()],shortsFilters:[node()]});
   dom.options.hidden=true;dom.tabBar.querySelector=()=>tabButtons.find(t=>t.getAttribute('aria-current')==='page')||null;
   const selectors={'#home-feed':dom.feed,'#section-panel':dom.sectionPanel,'#search-layer':dom.searchLayer,'#search-results-page':dom.searchResultsPage,'#notifications-layer':dom.notificationsLayer,'.video-modal':dom.videoModal,'.shorts-modal':dom.shortsModal,'.system-home-indicator':node(),'#shorts-player':dom.shortsPlayer,'.bottom-navigation':dom.bottomNavigation,'.shorts-controls':dom.shortsControls,'.shorts-context':dom.shortsContext,'.shorts-search':dom.shortsSearch,'#video-pip':dom.videoPip,'.search-panel':dom.searchPanel,'.search-keyboard':dom.searchKeyboard,'.search-filter-menu':dom.searchFilterMenu,'.category-picker':dom.picker,'.notifications-button':dom.notificationButton,'.notifications-back':dom.notificationsBack,'.notifications-heading':dom.notificationsHeading,'.shorts-modal-controls':dom.shortsModalControls};
   for(const [k,n] of Object.entries(selectors)){
     if(k==='.shorts-modal-controls')dom.shortsModal.append(n);
     else if(['#home-feed','#section-panel','#search-layer','#search-results-page','#notifications-layer','.video-modal','.shorts-modal','.system-home-indicator','#shorts-player'].includes(k)){n.dataset.layer=k.includes('modal')?'modal':k.includes('system')?'system':'content';screen.append(n);}
     else dom.rootControlLayer.append(n);
   }
   dom.rootControlLayer.dataset.layer='controls';screen.append(dom.rootControlLayer);
   screen.querySelector=k=>k===':scope > [data-layer="controls"]'?dom.rootControlLayer:k===':scope > .shorts-modal'?dom.shortsModal:selectors[k]||node();
   screen.querySelectorAll=k=>selectors[k]?[selectors[k]]:[];
   dom.shortsModal.querySelector=k=>k===':scope > [data-layer="modal-controls"]'?dom.shortsModalControls:node();
   const window={performance:{now:()=>0},matchMedia:()=>({matches:true}),requestAnimationFrame:()=>1,cancelAnimationFrame(){},setTimeout:()=>1,clearTimeout(){},getComputedStyle:()=>({}),addEventListener(){}};
   return {documentRef:document,windowRef:window,domReferences:dom};
 }
 const first=fixture(),second=fixture(),app=createApplication(first),other=createApplication(second);
 assert.deepEqual(app.snapshot(),other.snapshot());
 app.start();const before=first.domReferences.feed.children.length;
 assert(before>0,'initial feed created');assert.equal(first.domReferences.shortsFeedTrack.children.length,6);
 app.start();assert.equal(first.domReferences.feed.children.length,before,'start is idempotent');
 other.start();assert.equal(second.domReferences.feed.children.length,before);
 assert.equal(first.domReferences.screen.dataset.mediaOwner,'none');
 // Real controllers wired through composition; synthetic keyboard clicks, animations disabled.
 const click=node=>node.handlers.click.forEach(fn=>fn({detail:0}));
 const [home,shorts,settings,search]=first.domReferences.tabButtons;
 click(settings);assert.equal(app.snapshot().route.root,'settings');assert.equal(other.snapshot().route.root,'home');
 click(search);assert.equal(app.snapshot().route.temporary.id,'search');
 click(settings);assert.equal(app.snapshot().route.temporary,null);assert.equal(app.snapshot().route.root,'settings');
 click(home);assert.equal(app.snapshot().route.root,'home');
 click(first.domReferences.notificationButton);assert.equal(app.snapshot().route.hierarchy.at(-1),'notifications');
 click(first.domReferences.notificationsBack);assert.equal(app.snapshot().route.hierarchy.length,0);
 click(shorts);assert.equal(app.snapshot().route.root,'shorts');assert.equal(first.domReferences.screen.dataset.mediaOwner,'shorts');
 click(first.domReferences.shortsSearch);
 assert.equal(app.snapshot().route.temporary.id,'search');
 click(home);assert.equal(app.snapshot().route.temporary,null);
 assert.equal(first.domReferences.feed.inert,false);
 assert.equal(first.domReferences.searchPanel.hidden,true);
 click(shorts);assert.equal(app.snapshot().route.root,'shorts');
 click(home);assert.equal(app.snapshot().route.root,'home');assert.equal(first.domReferences.screen.dataset.mediaOwner,'none');

 assert.equal(globalThis.LiquidSnakeCore,undefined);
 console.log('native application composition, isolated state and startup passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
