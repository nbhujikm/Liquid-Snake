const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const dir=path.join(__dirname,'..'),html=fs.readFileSync(path.join(dir,'index.html'),'utf8');

 // All permanent input elements must have unique, nonempty IDs and names.
 const inputIds=new Set(),inputNames=new Set();
 for(const [tag] of html.matchAll(/<input\b[^>]*>/g)){
   const id=tag.match(/\bid="([^"]+)"/)?.[1],name=tag.match(/\bname="([^"]+)"/)?.[1];
   if(!id||!name||inputIds.has(id)||inputNames.has(name))throw Error('Missing or duplicate input identity: '+tag);
   if([...html.matchAll(/\bid="([^"]+)"/g)].filter(m=>m[1]===id).length!==1)throw Error('Duplicate DOM ID: '+id);
   inputIds.add(id);inputNames.add(name);
 }

const voids=new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']);
const root={children:[]},stack=[root];
for(const token of html.matchAll(/<!--[\s\S]*?-->|<\/?[a-zA-Z][^>]*>/g)){
 const tag=token[0];if(tag.startsWith('<!--'))continue;
 const name=tag.match(/^<\/?([\w-]+)/)[1].toLowerCase();
 if(tag.startsWith('</')){if(stack.at(-1).name===name)stack.pop();continue;}
 const node={name,tag,parent:stack.at(-1),children:[]};node.parent.children.push(node);
 if(!voids.has(name)&&!tag.endsWith('/>'))stack.push(node);
}
const walk=(n,p)=>p(n)?n:n.children.map(c=>walk(c,p)).find(Boolean);
const findClass=c=>walk(root,n=>new RegExp('class="[^"]*\\b'+c+'\\b').test(n.tag||''));
const screen=findClass('screen'),controls=findClass('control-layer'),shortsModal=findClass('shorts-modal');
assert(screen&&controls&&shortsModal);
for(const c of ['content-area','section-panel','search-layer','search-results-page','notifications-layer','shorts-player'])assert.equal(findClass(c).parent,screen,c);
for(const c of ['bottom-navigation','shorts-controls','shorts-context','shorts-search','video-pip','search-panel','search-keyboard','search-filter-menu','category-picker','notifications-button','notifications-back','notifications-heading'])assert.equal(findClass(c).parent,controls,c);
assert.equal(findClass('shorts-modal-controls').parent,shortsModal);
for(const c of ['video-player','video-modal-content'])assert.equal(findClass(c).parent,findClass('video-modal'));
for(const child of screen.children)assert.match(child.tag,/data-layer="(?:content|controls|modal|system)"/);
const styles=[...html.matchAll(/<link rel="stylesheet" href="\.\/([^"]+)"/g)].map(m=>m[1]);
assert.equal(styles.at(-1),'controls.css');styles.forEach(p=>assert(fs.existsSync(path.join(dir,p)),p));
(async()=>{
const layers=await import('../js/dom/layers.mjs');
console.log(new Function('layers', 'const {lockBackgroundLayers,restoreBackgroundLayers,mountLayerElements,restoreLayerElements}=layers;\n'+"\nconst assert=(v,s)=>{if(!v)throw Error(s)};\nconst item=(layer,inert=false)=>({dataset:{layer},inert});\nconst feed=item('content'),controls=item('controls'),watch=item('modal',true),shorts=item('modal',true),system=item('system');\nconst root={children:[feed,controls,watch,shorts,system]};\nconst locked=lockBackgroundLayers(root,shorts);\nassert(feed.inert&&controls.inert&&watch.inert,'background locked');\nassert(shorts.inert&&!system.inert,'active modal and system untouched');\nrestoreBackgroundLayers(locked);assert(!feed.inert&&!controls.inert&&watch.inert,'previous inert restored');\nconst original={children:[]},host={children:[],append(el){el.parentNode.children.splice(el.parentNode.children.indexOf(el),1);this.children.push(el);el.parentNode=this;}};\nconst document={createComment(){return {parentNode:null,replaceWith(el){const i=this.parentNode.children.indexOf(this);el.parentNode.children.splice(el.parentNode.children.indexOf(el),1);this.parentNode.children[i]=el;el.parentNode=this.parentNode;this.parentNode=null;}}}};\nconst element={parentNode:original,before(marker){original.children.splice(original.children.indexOf(this),0,marker);marker.parentNode=original;}};\noriginal.children.push(element);const mounts=mountLayerElements([[element,host]],document);\nassert(element.parentNode===host,'mount into own host');restoreLayerElements(mounts);restoreLayerElements(mounts);\nassert(element.parentNode===original&&original.children.length===1&&!host.children.length,'exact idempotent restore');\nreturn 'physical ownership, background locks and reversible mount passed';")(layers));
console.log('HTML layer and stylesheet contract passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
