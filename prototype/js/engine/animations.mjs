import {CONTROL_MOTION,CONTROL_SPRING} from './tokens.mjs';
import {controlEase,createCapsuleMergeMesh,capsuleMergeFrame,capsuleMergeEase,stepCapsuleMergeMesh,createGroupMeshTimeline} from '../core/physics.mjs';

// IDs are unique for decorative copies across engines in one document.
let controlCloneSequence=0,groupMeshSequence=0;
export function createAnimationEngine({documentRef,screen,getControlLayer,isReducedMotion,requestFrame,setTimer,supportsSpring,readStyle}){
  const toolbarAnimations=new Map();
function controlTiming(duration=CONTROL_MOTION.toolbar,extra={}){
  const supported=supportsSpring(CONTROL_SPRING);
  return {duration,easing:supported?CONTROL_SPRING:'cubic-bezier(.4,0,.2,1)',...extra};
}
function runControlFrames({duration,paint,finish=()=>{},onFrame=()=>{},easing=controlEase}){
  if(isReducedMotion()||duration<=0){paint(1,0,1);onFrame(0);finish();return 0;}
  let start=null,last=null;
  function tick(now){
    if(start===null){start=now;last=now;}
    const t=Math.max(0,Math.min(1,(now-start)/duration));
    const dt=Math.min(.05,Math.max(0,(now-last)/1000));last=now;
    paint(easing(t),dt,t);
    if(t<1)onFrame(requestFrame(tick));else{onFrame(0);finish();}
  }
  const frame=requestFrame(tick);onFrame(frame);return frame;
}
function controlRect(element){
  const r=element.getBoundingClientRect(),root=getControlLayer().getBoundingClientRect();
  return {x:r.left-root.left,y:r.top-root.top,width:r.width,height:r.height};
}
function cloneControlVisual(element){
  const copy=element.cloneNode(true),prefix='control-copy-'+(++controlCloneSequence)+'-';
  copy.removeAttribute('id');
  copy.querySelectorAll('[id]').forEach(node=>{
    const old=node.id,fresh=prefix+old;node.id=fresh;
    copy.querySelectorAll('[fill],[stroke],[clip-path],[mask],[filter]').forEach(child=>{
      for(const attr of ['fill','stroke','clip-path','mask','filter'])
        if(child.getAttribute(attr)==='url(#'+old+')')child.setAttribute(attr,'url(#'+fresh+')');
    });
  });
  copy.querySelectorAll('[aria-controls],[data-control-pressed]').forEach(node=>{
    node.removeAttribute('aria-controls');node.removeAttribute('data-control-pressed');
  });
  copy.removeAttribute('aria-controls');copy.removeAttribute('data-control-pressed');
  copy.inert=true;copy.setAttribute('aria-hidden','true');return copy;
}

// Liquid Snake — Общая геометрия капсул и индикаторов, анимации верхнего тулбара.

// Перед сменой состояния снимаем фактическую геометрию видимых капсул.
// ===== 04. ПРЕОБРАЗОВАНИЯ ВЕРХНИХ КАПСУЛ =====

// Снимает текущие координаты, ширину, цвет и тень видимой капсулы перед переходом.
function captureCapsule(element) {
  if (!element || !element.getClientRects().length) return null;
  const rect = element.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const style = readStyle(element);
  return { left: rect.left, width: rect.width, backgroundColor: style.backgroundColor, boxShadow: style.boxShadow };
}

// Останавливает предыдущие анимации капсулы перед новым переходом.
function stopCapsule(element) {
  const running = toolbarAnimations.get(element);
  if (!running) return;
  running.forEach(animation => animation.cancel());
  toolbarAnimations.delete(element);
}

// Анимирует реальные размеры и положение капсулы через Web Animations API.
function animateCapsule(element, from, duration = CONTROL_MOTION.toolbar, fadeContent = true) {
  stopCapsule(element);
  const to = captureCapsule(element);
  if (!to || isReducedMotion() || !element.animate) return;
  const origin = getControlLayer().getBoundingClientRect().left;
  // Абсолютные координаты не растягивают текст и не сдвигают весь тулбар.
  const start = from || { ...to, left: to.left + to.width / 2 - to.width * .4, width: to.width * .8 };
  const keyframe = (state) => ({
    left: (state.left - origin) + 'px',
    right: 'auto',
    width: state.width + 'px',
    transform: 'none',
    backgroundColor: state.backgroundColor,
    boxShadow: state.boxShadow
  });
  const timing = controlTiming(duration);
  const shell = element.animate([keyframe(start), keyframe(to)], timing);
  const animations = [shell];
  if (fadeContent) {
    Array.from(element.children).forEach(child => {
      if (!child.getClientRects().length || !child.animate) return;
      animations.push(child.animate([
        { opacity: 0, offset: 0 },
        { opacity: .25, offset: .28 },
        { opacity: 1, offset: 1 }
      ], timing));
    });
  }
  toolbarAnimations.set(element, animations);
  shell.onfinish = () => {
    if (toolbarAnimations.get(element) === animations) toolbarAnimations.delete(element);
  };
}

// Универсальное слияние; раздел передаёт элементы и геометрию.
function startControlMerge({source,bar,edges,finalElement,finish,duration=CONTROL_MOTION.merge,liveForeground=false,host=getControlLayer()}) {
  if (!bar.width || !bar.height) return null;
  const run={pieces:[],frame:0,timer:null};
  const mesh=createCapsuleMergeMesh();
  const ns='http://www.w3.org/2000/svg';
  const svg=documentRef.createElementNS(ns,'svg');
  svg.classList.add('control-merge-mesh');
  svg.setAttribute('aria-hidden','true');
  svg.setAttribute('viewBox','0 0 '+screen.clientWidth+' '+screen.clientHeight);
  svg.inert=true;
  const shape=documentRef.createElementNS(ns,'path');
  shape.setAttribute('fill','#fff');
  svg.append(shape);
  host.append(svg);
  run.pieces.push(svg);

  const icons=edges.map(({element,inset,background,iconHeight,color})=>{
    const copy=cloneControlVisual(element);
    copy.classList.add('control-merge-icon');
    Object.assign(copy.style,{
      position:'absolute',opacity:'1',visibility:'visible',transform:'none',
      transition:'none',background,
      boxShadow:'none',padding:'4px',pointerEvents:'none'
    });
    if(color)copy.style.color=color;
    const label=copy.querySelector('span');if(label)label.style.display='none';
    const icon=copy.querySelector('svg');if(icon)icon.style.height=iconHeight;
    host.append(copy);run.pieces.push(copy);
    return copy;
  });
  // При живом foreground меш рисует только общую оболочку. Сами кнопки
  // и индикатор остаются в настоящем баре с захватом указателя.
  // Для других сценариев сохраняется прежняя декоративная копия.
  let next=null;
  if(liveForeground){
    finalElement.classList.add('is-live-merge-foreground');
    run.disposeForeground=()=>{
      finalElement.classList.remove('is-live-merge-foreground');
      finalElement.style.removeProperty('--merge-foreground-opacity');
      finalElement.style.removeProperty('--merge-held-indicator-opacity');
    };
  }else{
    next=cloneControlVisual(finalElement);
    next.classList.add('control-merge-final');
    Object.assign(next.style,{
      position:'absolute',left:bar.x+'px',top:bar.y+'px',
      width:bar.width+'px',height:bar.height+'px',opacity:'0',
      transition:'none',boxShadow:'none',background:'transparent',pointerEvents:'none'
    });
    const selection=next.querySelector('.tab-selection');
    if(selection)selection.style.transition='none';
    host.append(next);run.pieces.push(next);
  }

  function draw(p,dt){
    const geometry=capsuleMergeFrame(source,bar,p,mesh);
    // Возбуждаем пружины только в зоне контакта, затем даём затухнуть.
    const target=capsuleMergeEase((geometry.contact-.03)/.78);
    stepCapsuleMergeMesh(mesh,target,dt);
    const frame=capsuleMergeFrame(source,bar,p,mesh);
    shape.setAttribute('d',frame.path);
    const held=liveForeground&&finalElement.classList.contains('is-selecting');
    const heldIndicator=capsuleMergeEase((p-.08)/.24);
    const fade=1-capsuleMergeEase((p-.28)/.28);
    [frame.left,frame.right].forEach((rect,i)=>{
      const old=icons[i], inset=edges[i].inset, size=rect.height-2*inset;
      Object.assign(old.style,{
        left:(i===0?rect.x+inset:rect.x+rect.width-size-inset)+'px',
        top:(rect.y+inset)+'px',width:size+'px',height:size+'px',opacity:String(i===0&&held?Math.min(fade,1-heldIndicator):fade)
      });
    });
    const foreground=capsuleMergeEase((p-.63)/.26);
    if(liveForeground){
      finalElement.style.setProperty('--merge-foreground-opacity',String(foreground));
      finalElement.style.setProperty('--merge-held-indicator-opacity',String(Math.max(foreground,heldIndicator)));
    }else next.style.opacity=String(foreground);
  }
  draw(0,0);
  runControlFrames({duration,easing:t=>t,paint:draw,onFrame:id=>{run.frame=id;},finish});
  run.timer=setTimer(finish,duration+120);
  return run;
}


/* Межслойный Zoom Transition: геометрия источника переносится только
   на временное представление. Исходный и конечный DOM не перемещаются. */
function createLayerZoom({source,destination,host,sourceCopy=null}){
  const originalVisibility=source?.style.visibility??'';
  const shell=documentRef.createElement('div');shell.className='layer-zoom-shell';
  shell.inert=true;shell.setAttribute('aria-hidden','true');
  const content=cloneControlVisual(destination);content.classList.add('layer-zoom-content');
  shell.append(content);
  const visual=sourceCopy||(source?cloneControlVisual(source):null);
  if(visual){visual.classList.add('layer-zoom-source');shell.append(visual);}
  host.append(shell);
  let disposed=false,sourceHidden=false;
  return {
    shell,content,visual,
    paint(rect,{sourceOpacity=0,contentOpacity=1,sourceHeight=rect.height,shadow='none'}={}){
      if(disposed)return;
      if(!sourceHidden&&source){source.style.visibility='hidden';sourceHidden=true;}
      Object.assign(shell.style,{left:rect.x+'px',top:rect.y+'px',width:rect.width+'px',height:rect.height+'px',borderRadius:rect.radius+'px',boxShadow:shadow});
      content.style.opacity=String(contentOpacity);
      if(visual){visual.style.height=sourceHeight+'px';visual.style.opacity=String(sourceOpacity);}
    },
    dispose(){if(disposed)return;disposed=true;shell.remove();if(sourceHidden&&source)source.style.visibility=originalVisibility;}
  };
}

// Одна SVG-оболочка для группы кнопок, с независимым слоем иконок.
// Маска исключает прямоугольные края фрагментов и просвечивание при стыке.
function buildControlGroupMesh(single,targets,{host=getControlLayer(),duration=CONTROL_MOTION.layout,axis='x',toolbar=false}={}){
  if(!single?.rect?.width||!single.rect.height||!targets.length||targets.some(t=>!t.rect.width||!t.rect.height))return null;
  const timeline=createGroupMeshTimeline(single.rect,targets.map(t=>t.rect),duration,axis);
  const ns='http://www.w3.org/2000/svg',id='group-mesh-mask-'+(++groupMeshSequence);
  const svg=documentRef.createElementNS(ns,'svg'),defs=documentRef.createElementNS(ns,'defs');
  const clip=documentRef.createElementNS(ns,'clipPath'),mask=documentRef.createElementNS(ns,'path'),shape=documentRef.createElementNS(ns,'path');
  svg.classList.add('control-group-mesh');
  if(toolbar)svg.classList.add('control-group-mesh--toolbar');
  svg.inert=true;svg.setAttribute('aria-hidden','true');
  svg.setAttribute('viewBox','0 0 '+screen.clientWidth+' '+screen.clientHeight);
  clip.setAttribute('id',id);clip.setAttribute('clipPathUnits','userSpaceOnUse');
  if(axis==='y'){shape.setAttribute('transform','matrix(0 1 1 0 0 0)');mask.setAttribute('transform','matrix(0 1 1 0 0 0)');}
  clip.append(mask);defs.append(clip);svg.append(defs,shape);
  shape.setAttribute('fill',single.background||'#fff');
  const foreground=documentRef.createElement('div');foreground.className='control-group-foreground';
  if(toolbar)foreground.classList.add('control-group-foreground--toolbar');
  foreground.inert=true;foreground.setAttribute('aria-hidden','true');
  foreground.style.clipPath='url(#'+id+')';
  const old=cloneControlVisual(single.copy);
  const place=(el,r)=>Object.assign(el.style,{left:r.x+'px',top:r.y+'px',width:r.width+'px',height:r.height+'px'});
  function prepare(copy){
    copy.classList.add('control-group-copy');
    for(const [key,value] of Object.entries({position:'absolute',inset:'auto',visibility:'visible',transform:'none',transition:'none',animation:'none',background:'transparent',boxShadow:'none',borderRadius:'0',pointerEvents:'none'})){
      copy.style[key]=value;
    }
    copy.style.setProperty('visibility','visible','important');
    copy.style.setProperty('transform','none','important');
    return copy;
  }
  prepare(old);place(old,single.rect);foreground.append(old);
  const copies=targets.map(target=>{
    const wrapper=documentRef.createElement('div');wrapper.className='control-group-item';
    const copy=prepare(cloneControlVisual(target.copy));
    Object.assign(copy.style,{inset:'0',width:'100%',height:'100%',maxWidth:'none',minWidth:'0'});
    if(target.shortButton){
      Object.assign(copy.style,{inset:'4px',width:'auto',height:'auto',background:target.accent?'#b9defe':'#eeeef0',borderRadius:'999px'});
      if(target.accent)copy.style.color='#075fa9';
      const label=copy.querySelector('span');if(label)label.style.display='none';
      const icon=copy.querySelector('svg');if(icon)icon.style.height='58%';
    }
    wrapper.append(copy);foreground.append(wrapper);return wrapper;
  });
  host.append(svg,foreground);
  function paint(mergeProgress){
    const p=Math.max(0,Math.min(1,mergeProgress)),frame=timeline.sample(p);
    shape.setAttribute('d',frame.path);mask.setAttribute('d',frame.path);
    old.style.setProperty('opacity',String(capsuleMergeEase((p-.35)/.50)),'important');
    copies.forEach((copy,i)=>{
      place(copy,frame.displayRects[i]);
      copy.style.opacity=String(1-capsuleMergeEase((p-.20)/.45));
    });
  }
  return {pieces:[svg,foreground],paint,timeline};
}

  return Object.freeze({controlTiming, runControlFrames, controlRect, cloneControlVisual, captureCapsule, stopCapsule, animateCapsule, startControlMerge, createLayerZoom, buildControlGroupMesh});
}
