// Liquid Snake — физика управления, независимая от DOM.
// Критически затухающая пружина с точным конечным положением.
function controlEase(t){
  t=Math.max(0,Math.min(1,t));
  return (1-(1+7*t)*Math.exp(-7*t))/(1-8*Math.exp(-7));
}

function splitCapsuleGeometry(source, targets) {
  const total = targets.reduce((sum,r)=>sum+r.width,0);
  let x = source.x;
  return targets.map((target,i)=>{
    const width = i===targets.length-1 ? source.x+source.width-x : source.width*target.width/total;
    const start = {x,y:source.y,width,height:source.height};
    x += width;
    return {start,target};
  });
}


// ===== УПРУГИЙ МЕШ СЛИЯНИЯ КАПСУЛ =====
// Девять узлов поперечного контура соединены пружинами. У каждого узла
// собственные смещение и скорость; соседние узлы передают деформацию.
// Это лёгкая двумерная модель упругого контура, а не симуляция жидкости.
function createCapsuleMergeMesh() {
  return Array.from({length:9},()=>({height:0,velocity:0}));
}

function stepCapsuleMergeMesh(mesh, target, elapsed) {
  // Малый фиксированный шаг не даёт пружинам разлететься на редких кадрах.
  const steps=Math.max(1,Math.ceil(elapsed/.004));
  const dt=elapsed/steps;
  for(let step=0;step<steps;step++){
    const heights=mesh.map(node=>node.height);
    mesh.forEach((node,i)=>{
      const t=i/(mesh.length-1);
      const profile=Math.pow(Math.abs(2*t-1),2);
      const desired=target+(1-target)*profile;
      const neighbor=(heights[Math.max(0,i-1)]+heights[Math.min(mesh.length-1,i+1)])/2;
      const force=560*(desired-node.height)+180*(neighbor-node.height)-33*node.velocity;
      node.velocity+=force*dt;
      node.height+=node.velocity*dt;
      if(node.height<0 || node.height>1.045){
        node.height=Math.max(0,Math.min(1.045,node.height));
        node.velocity=0;
      }
    });
  }
}

function capsulePath(r) {
  const radius=Math.min(r.width,r.height)/2, x=r.x,y=r.y,w=r.width,h=r.height;
  return 'M '+(x+radius)+' '+y+' H '+(x+w-radius)+
    ' A '+radius+' '+radius+' 0 0 1 '+(x+w-radius)+' '+(y+h)+
    ' H '+(x+radius)+' A '+radius+' '+radius+' 0 0 1 '+(x+radius)+' '+y+' Z';
}

function capsuleMergeEase(t) {
  t=Math.max(0,Math.min(1,t));
  return t*t*(3-2*t);
}

// Скруглённые торцы существуют в каждом кадре. Меш создаёт только
// дополнительную перемычку и не заменяет внутренние торцы прямыми гранями.
function capsuleMergeFrame(source, bar, progress, mesh) {
  const p=capsuleMergeEase(progress/.72);
  const r=bar.height/2, cy=bar.y+r;
  // Площадь капсулы служит визуальной массой. Большая сохраняет опору,
  // получает более длинную долю общего контура и начинает расширение раньше.
  // При равных площадях остаётся прежняя симметричная анимация.
  const area=rect=>{const radius=Math.min(rect.width,rect.height)/2;
    return rect.width*rect.height-(4-Math.PI)*radius*radius;};
  const leftArea=area(source.left),rightArea=area(source.right);
  const share=leftArea/Math.max(1,leftArea+rightArea);
  const bias=Math.max(-1,Math.min(1,(share-.5)*2));
  const weight=Math.min(.36,Math.max(-.36,bias*.6));
  const seam=bar.width*(.5+weight);
  const leftTarget=Math.min(bar.width,Math.max(bar.height,seam+r));
  const rightTarget=bar.width-leftTarget+2*r;
  const lerp=(a,b,t)=>a+(b-a)*t;
  const lead=Math.abs(bias)*.18;
  const lp=bias>0?capsuleMergeEase(progress/(.72-lead)):bias<0?capsuleMergeEase((progress-lead*.55)/(.72-lead*.55)):p;
  const rp=bias<0?capsuleMergeEase(progress/(.72-lead)):bias>0?capsuleMergeEase((progress-lead*.55)/(.72-lead*.55)):p;
  // Меньшая капсула дополнительно смещается к ведущей в фазе сближения.
  // Смещение затухает к концу, чтобы финальный силуэт точно совпал с баром.
  const initialGap=Math.max(0,source.right.x-source.left.x-source.left.width);
  const pull=initialGap*Math.abs(bias)*.22*4*p*(1-p);
  const left={x:lerp(source.left.x,bar.x,lp)+(bias<0?pull:0),y:lerp(source.left.y,bar.y,lp),
    width:lerp(source.left.width,leftTarget,lp),height:lerp(source.left.height,bar.height,lp)};
  const rightWidth=lerp(source.right.width,rightTarget,rp);
  const right={x:lerp(source.right.x+source.right.width,bar.x+bar.width,rp)-rightWidth-(bias>0?pull:0),
    y:lerp(source.right.y,bar.y,rp),width:rightWidth,height:lerp(source.right.height,bar.height,rp)};
  const gap=right.x-left.x-left.width;
  const contact=capsuleMergeEase((r*.42-gap)/(r*1.65));
  let path=capsulePath(left)+' '+capsulePath(right);
  if(contact>0 && progress<1){
    const mid=(left.x+left.width+right.x)/2;
    const lx=Math.min(left.x+left.width-left.height/2,mid-r*.12);
    const rx=Math.max(right.x+right.height/2,mid+r*.12);
    // Привязка к центрам внутренних скруглений, плавный сплайн между
    // узлами. Внешние точки скрыты внутри самих капсул.
    path+=capsuleMeshBridge(mesh,contact,lx,rx,cy,r);
  }
  // Последний кадр точно совпадает с реальным баром: без скачка размеров.
  if(progress>=1)path=capsulePath(bar);
  return {left,right,gap,contact,path,settle:capsuleMergeEase((progress-.82)/.18)};
}

function pipFlightGeometry(source,dock,progress,offset,point=null,bounds=null){
  const p=Math.max(0,Math.min(1,progress)),q=1-p;
  const width=source.width*p+dock.width*q,height=source.height*p+dock.height*q;
  const baseX=source.x*p+dock.x*q,baseY=source.y*p+dock.y*q;
  let x=baseX+offset.x,y=baseY+offset.y;
  if(point&&bounds){x=Math.max(0,Math.min(bounds.width-width,point.x-point.grabX*width));y=Math.max(0,Math.min(bounds.height-height,point.y-point.grabY*height));}
  return {x,y,width,height,p,q,offset:{x:x-baseX,y:y-baseY}};
}

// Переход группы капсул: исходный контур разделяется пропорционально
// целевым размерам. В обратном направлении используем те же кадры.
function capsuleGroupFrame(single,targets,progress){
  const t=Math.max(0,Math.min(1,progress)),mix=(a,b)=>a+(b-a)*t;
  return splitCapsuleGeometry(single,targets).map(({start,target},i)=>{
    const r=single.height/2,finalRadius=Math.min(target.width,target.height)/2;
    const startRadii=[i===0?r:0,i===targets.length-1?r:0,i===targets.length-1?r:0,i===0?r:0];
    const rect=Object.fromEntries(['x','y','width','height'].map(key=>[key,mix(start[key],target[key])]));
    return {start,target,rect,radii:startRadii.map(radius=>mix(radius,finalRadius))};
  });
}

// Геометрия исходного открытия видео (0.0.105): без изменения кривых.
const VIDEO_ASCENT_MIN_MS=180,VIDEO_ASCENT_EXTRA_MS=140;
function watchDetachTiming(g) {
  const clamp = value => Math.max(0, Math.min(1, value));
  const start = g.underToolbar ? g.escapeY : g.y;
  const distance = Math.abs(start - g.safe);
  const range = Math.max(1, g.h * .8);
  const fraction = clamp(distance / range);
  const ascent = VIDEO_ASCENT_MIN_MS + VIDEO_ASCENT_EXTRA_MS * fraction;
  const escape = g.underToolbar
    ? 90 + 65 * clamp(Math.abs(g.escapeY - g.y) / Math.max(1, g.h * .3))
    : 0;
  return { duration: ascent + escape, split: escape / (ascent + escape),
    bias: .60 + .18 * fraction };
}

// Кривая Безье шестой степени: нулевая скорость и ускорение на концах.
// Вычисляет кривую Безье шестой степени с нулевой скоростью на концах.
function watchFlightEase(t, bias) {
  const u = Math.max(0, Math.min(1, t)), v = 1 - u;
  return 20 * v**3 * u**3 * bias + 15 * v**2 * u**4 + 6 * v * u**5 + u**6;
}

// Возвращает прямоугольник плеера; при перекрытии сначала освобождает верхние кнопки.
function watchDetachGeometry(g, progress, timing = watchDetachTiming(g)) {
  const t = Math.max(0, Math.min(1, progress));
  const split = timing.split;
  const lerp = (a, b, p) => a + (b - a) * p;
  if (split && t < split) {
    return { x: g.x, y: lerp(g.y, g.escapeY, watchFlightEase(t / split, .58)),
      width: g.width, height: g.height, safe: 0, under: true };
  }
  const p = watchFlightEase((t - split) / (1 - split), timing.bias);
  return { x: lerp(g.x, 0, p), y: lerp(g.underToolbar ? g.escapeY : g.y, g.safe, p),
    width: lerp(g.width, g.w, p), height: lerp(g.height, g.w * 9 / 16, p),
    safe: g.safe * p, under: false };
}

// Бар начинает расширяться после освобождения его верхнего края.
// Однократно находит момент освобождения бара двоичным поиском и рассчитывает длительность.
function watchBarTiming(g) {
  const flight = watchDetachTiming(g);
  if (!g.bar) return { flight: flight.duration, flightTiming: flight, start: 0, duration: 0, total: flight.duration, bias: .56 };
  const clamp = v => Math.max(0, Math.min(1, v));
  const top = g.bar.y, startBottom = g.y + g.height;
  let start = g.underToolbar ? flight.duration * flight.split : 0;
  const bottomAt = ms => {
    const r = watchDetachGeometry(g, ms / flight.duration, flight);
    return r.y + r.height;
  };
  if (bottomAt(start) > top - 4) {
    let lo = start, hi = flight.duration;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (bottomAt(mid) <= top - 4) hi = mid; else lo = mid;
    }
    start = hi;
  }
  const gap = Math.max(0, top - startBottom);
  const fraction = clamp(gap / Math.max(1, g.h * .65));
  // Чем дальше плеер, тем быстрее расширение; время самого плеера сохраняется.
  const duration = Math.max(flight.duration - start, 310 - 120 * fraction);
  return { flight: flight.duration, flightTiming: flight, start, duration, total: start + duration,
    bias: .48 + .30 * fraction };
}

// Вычисляет положение плеера и расширяемой контекстной области без пересечения.
function watchBarGeometry(g, elapsed, timing = watchBarTiming(g)) {
  const player = watchDetachGeometry(g, elapsed / timing.flight, timing.flightTiming);
  if (!g.bar) return { player, active: false, underBottom: false, timing };
  const bar = g.bar, clamp = v => Math.max(0, Math.min(1, v));
  const p = watchFlightEase(clamp((elapsed - timing.start) / timing.duration), timing.bias);
  const active = elapsed >= timing.start;
  const targetTop = g.safe + g.w * 9 / 16;
  // Движущаяся граница не позволяет контекстной области пересечь плеер.
  const boundary = Math.max(targetTop, player.y + player.height);
  const y = bar.y + (boundary - bar.y) * p;
  const bottom = bar.y + bar.height + (g.h - bar.y - bar.height) * p;
  return { player, active, underBottom: !active && player.y + player.height > bar.y - 4,
    p, x: bar.x * (1 - p), y, width: bar.width + (g.w - bar.width) * p,
    height: Math.max(0, bottom - y), radius: bar.height / 2 * (1 - p), timing };
}


/* Обратная геометрия Zoom: контекст и видеокадр имеют независимые траектории.
   Прогресс 1 = полное окно, 0 = точный прямоугольник нижней навигации. */
function watchReturnBarGeometry(surface,player,progress,profile=null){
  const {bar,panel}=surface;
  if(!bar)return null;
  const p=Math.max(0,Math.min(1,progress)),start=profile?.start??0,bias=profile?.bias??.56;
  const phase=watchFlightEase((p-start)/Math.max(.001,1-start),bias);
  const mix=(a,b)=>a+(b-a)*phase;
  const x=mix(bar.x,panel.x),width=mix(bar.width,panel.width);
  const desiredTop=mix(bar.y,panel.y),bottom=mix(bar.y+bar.height,panel.y+panel.height);
  const overlaps=player.x<x+width&&player.x+player.width>x;
  // При уходе плеера вниз не позволяем верхней границе контекста
  // подниматься сквозь него; у самого бара приоритет остаётся у PiP.
  const y=phase===1?panel.y:phase===0?bar.y:
    Math.min(bar.y,Math.max(desiredTop,overlaps?player.y+player.height:desiredTop));
  return {x,y,width,height:Math.max(0,bottom-y),radius:bar.height/2*(1-phase),p:phase};
}

function capsuleMeshBridge(mesh,contact,lx,rx,cy,r){
  const lerp=(a,b,t)=>a+(b-a)*t;
    const nodes=mesh.map((node,i)=>{
      const t=i/(mesh.length-1);
      const edge=Math.pow(Math.abs(2*t-1),2);
      const h=r*Math.min(1.025,Math.max(.002,node.height*contact+edge*(1-contact)*.30));
      return {x:lerp(lx,rx,t),h};
    });
    const top=nodes.map(n=>({x:n.x,y:cy-n.h}));
    const bottom=nodes.slice().reverse().map(n=>({x:n.x,y:cy+n.h}));
    function curve(points){
      let d='';
      for(let i=0;i<points.length-1;i++){
        const a=points[i],b=points[i+1];
        const prev=points[Math.max(0,i-1)],next=points[Math.min(points.length-1,i+2)];
        d+=' C '+(a.x+(b.x-prev.x)/6)+' '+(a.y+(b.y-prev.y)/6)+' '+
          (b.x-(next.x-a.x)/6)+' '+(b.y-(next.y-a.y)/6)+' '+b.x+' '+b.y;
      }
      return d;
    }
    return ' M '+top[0].x+' '+top[0].y+curve(top)+' L '+bottom[0].x+' '+bottom[0].y+curve(bottom)+' Z';
}

/* Один движок для группы капсул. Каждая соседняя пара имеет собственные
   девять пружин. Кадры рассчитываются заранее, чтобы обратный ход был
   точно той же траекторией, а не новой симуляцией с другой скоростью. */
function meshCapsulePath(rect){
  const {x,y,width:w,height:h}=rect,r=Math.min(w,h)/2;
  return 'M '+(x+r)+' '+y+' H '+(x+w-r)+' A '+r+' '+r+' 0 0 1 '+(x+w)+' '+(y+r)+
    ' V '+(y+h-r)+' A '+r+' '+r+' 0 0 1 '+(x+w-r)+' '+(y+h)+
    ' H '+(x+r)+' A '+r+' '+r+' 0 0 1 '+x+' '+(y+h-r)+
    ' V '+(y+r)+' A '+r+' '+r+' 0 0 1 '+(x+r)+' '+y+' Z';
}
function groupMeshGeometry(single,targets,progress,axis='x'){
  const transpose=r=>axis==='y'?{x:r.y,y:r.x,width:r.height,height:r.width}:r;
  const bar=transpose(single),pieces=targets.map(transpose);
  const t=Math.max(0,Math.min(1,progress)),p=capsuleMergeEase(t/.72);
  const mix=(a,b)=>a+(b-a)*p,r=Math.min(bar.width,bar.height)/2;
  const rects=splitCapsuleGeometry(bar,pieces).map(({start,target})=>{
    const x=Math.max(bar.x,start.x-r),right=Math.min(bar.x+bar.width,start.x+start.width+r);
    return {x:mix(target.x,x),y:mix(target.y,bar.y),width:mix(target.width,right-x),height:mix(target.height,bar.height)};
  });
  const links=rects.slice(0,-1).map((a,i)=>{
    const b=rects[i+1],gap=b.x-a.x-a.width,rad=Math.max(.01,Math.min(a.width,a.height,b.width,b.height,bar.width,bar.height)/2);
    return {contact:capsuleMergeEase((rad*.42-gap)/(rad*1.65)),a,b,rad};
  });
  return {bar,rects,links,displayRects:rects.map(transpose)};
}
function groupMeshFrame(single,targets,progress,meshes,axis='x'){
  const g=groupMeshGeometry(single,targets,progress,axis);
  if(progress>=1)return {...g,path:meshCapsulePath(g.bar)};
  let path=g.rects.map(meshCapsulePath).join(' ');
  const settle=capsuleMergeEase((progress-.72)/.25);
  g.links.forEach(({a,b,rad,contact},i)=>{
    if(contact<=0)return;
    const mid=(a.x+a.width+b.x)/2;
    const lx=Math.min(a.x+a.width-Math.min(a.width,a.height)/2,mid-rad*.12);
    const rx=Math.max(b.x+Math.min(b.width,b.height)/2,mid+rad*.12);
    const cy=(a.y+a.height/2+b.y+b.height/2)/2;
    // В конце перемычки точно заполняют промежутки общего контура.
    const fullRadius=axis==='x'?g.bar.height/2:rad;
    const radius=rad+(fullRadius-rad)*settle;
    const nodes=meshes[i].map(n=>({height:n.height+(1-n.height)*settle,velocity:n.velocity}));
    path+=capsuleMeshBridge(nodes,contact,lx,rx,cy,radius);
  });
  return {...g,path};
}
function createGroupMeshTimeline(single,targets,duration,axis='x'){
  const count=100,meshes=targets.slice(1).map(()=>createCapsuleMergeMesh()),samples=[];
  for(let i=0;i<=count;i++){
    const p=i/count,g=groupMeshGeometry(single,targets,p,axis);
    if(i)g.links.forEach((link,j)=>stepCapsuleMergeMesh(meshes[j],capsuleMergeEase((link.contact-.03)/.78),duration/count/1000));
    samples.push(meshes.map(mesh=>mesh.map(node=>({...node}))));
  }
  return {sample(progress){
    const p=Math.max(0,Math.min(1,progress)),v=p*count,i=Math.min(count-1,Math.floor(v)),t=v-i;
    const nodes=samples[i].map((mesh,j)=>mesh.map((n,k)=>({height:n.height+(samples[i+1][j][k].height-n.height)*t,velocity:0})));
    return groupMeshFrame(single,targets,p,nodes,axis);
  },seams:meshes.length};
}

/* Визуальная логика 0.0.89: капсула раскрывается, вкладки исчезают
   в начале, содержимое появляется позже. Для выдачи конечная поверхность
   совпадает с её реальной полноэкранной раскладкой, а не с панелью подсказок. */
function searchResultZoomGeometry(bar,page,progress){
  const p=Math.max(0,Math.min(1,progress)),mix=(a,b)=>a+(b-a)*p;
  return {x:mix(bar.x,page.x),y:mix(bar.y,page.y),width:mix(bar.width,page.width),
    height:mix(bar.height,page.height),radius:mix(Math.min(bar.width,bar.height)/2,0),
    tabsOpacity:Math.max(0,1-p*3.5),
    contentOpacity:Math.max(0,Math.min(1,(p-.16)/.68))};
}
