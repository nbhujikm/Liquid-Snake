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
  // В конце капсулы перекрываются на один радиус: внешние края остаются
  // закреплёнными, а внутренние дуги плавно поглощаются общим силуэтом.
  const width=bar.width/2+r;
  const lerp=(a,b,t)=>a+(b-a)*t;
  const left={x:lerp(source.left.x,bar.x,p),y:lerp(source.left.y,bar.y,p),
    width:lerp(source.left.width,width,p),height:lerp(source.left.height,bar.height,p)};
  const rightWidth=lerp(source.right.width,width,p);
  const right={x:lerp(source.right.x+source.right.width,bar.x+bar.width,p)-rightWidth,
    y:lerp(source.right.y,bar.y,p),width:rightWidth,height:lerp(source.right.height,bar.height,p)};
  const gap=right.x-left.x-left.width;
  const contact=capsuleMergeEase((r*.42-gap)/(r*1.65));
  let path=capsulePath(left)+' '+capsulePath(right);
  if(contact>0 && progress<1){
    const mid=(left.x+left.width+right.x)/2;
    const lx=Math.min(left.x+left.width-left.height/2,mid-r*.12);
    const rx=Math.max(right.x+right.height/2,mid+r*.12);
    // Привязка к центрам внутренних скруглений, плавный сплайн между
    // узлами. Внешние точки скрыты внутри самих капсул.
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
    path+=' M '+top[0].x+' '+top[0].y+curve(top)+' L '+bottom[0].x+' '+bottom[0].y+curve(bottom)+' Z';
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
