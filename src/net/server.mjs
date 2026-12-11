import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { publicFile } from './public-file.mjs';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { upstream } from './innertube-transport.mjs';
const port=Number(process.env.PORT)||8080;

const root=resolve(fileURLToPath(new URL('../../',import.meta.url)));
const allowed=new Set(['browse','search','next','reel/reel_item_watch','reel/reel_watch_sequence','navigation/resolve_url']);
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8'};
const server=createServer(async(req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname;
  try {
    if(!['localhost:'+port,'127.0.0.1:'+port].includes(req.headers.host)){res.writeHead(403);res.end();return;}
    if(path.startsWith('/api/net/')){
      const endpoint=path.slice('/api/net/'.length);
      if(req.method!=='POST'||!allowed.has(endpoint)){res.writeHead(404);res.end();return;}
      let raw='';for await(const part of req){raw+=part;if(raw.length>65536)throw Error('Request too large');}
      const body=JSON.parse(raw);
      const signal=AbortSignal.timeout(20000);
      const result=await upstream(endpoint,body,signal);
      res.writeHead(200,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});
      res.end(JSON.stringify(result));return;
    }
    if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405);res.end();return;}
    const file=await publicFile(root,path);
    const data=await readFile(file);
    res.writeHead(200,{'content-type':types[extname(file)]??'application/octet-stream'});res.end(req.method==='HEAD'?undefined:data);
  } catch(error){
    const code=error.status??(error.code==='ENOENT'?404:502);
    res.writeHead(code,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});
    res.end(JSON.stringify({error:code===404?'Not found':error.message}));
  }
});
server.listen(port,'127.0.0.1',()=>console.log(`Liquid Snake: http://localhost:${port}`));
