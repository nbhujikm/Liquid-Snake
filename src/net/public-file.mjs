import { realpath } from 'node:fs/promises';
import { resolve, relative, isAbsolute, extname, sep } from 'node:path';

const fail=(status,message)=>Object.assign(new Error(message),{status});
const inside=(base,path)=>{const rel=relative(base,path);return !!rel&&!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep);};
export async function publicFile(root,encoded){
  let path;try{path=decodeURIComponent(encoded);}catch{throw fail(400,'Invalid path');}
  if(path==='/'||path==='/index.html'){
    const actual=await realpath(resolve(root,'index.html'));
    if(actual!==resolve(await realpath(root),'index.html'))throw fail(403,'Forbidden');
    return actual;
  }
  if(path.includes('\\')||path.includes('\0')||path.split('/').some(p=>p==='.'||p==='..'||p.startsWith('.')))throw fail(403,'Forbidden');
  const prefix=path.startsWith('/src/')?'src':path==='/demo/main.mjs'?'demo':null;
  if(!prefix||!['.mjs','.js','.css'].includes(extname(path)))throw fail(404,'Not found');
  const base=await realpath(resolve(root,prefix));
  if(!inside(await realpath(root),base))throw fail(403,'Forbidden');
  const file=resolve(root,'.'+path);
  if(!inside(resolve(root,prefix),file))throw fail(403,'Forbidden');
  const actual=await realpath(file);
  if(!inside(base,actual)||!['.mjs','.js','.css'].includes(extname(actual)))throw fail(403,'Forbidden');
  return actual;
}
