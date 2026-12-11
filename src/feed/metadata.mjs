import {immutableData} from '../infrastructure/runtime.mjs';
// Internal FEED cache. Provider request contexts remain on collection occurrences.
const intrinsic=['title','channelId','channelName','description','duration','thumbnail','videoCount','videoCountText','text','published','images'];
const present=([,value])=>value!=null&&value!=='';

export class MetadataCache {
  #items=new Map();
  #channels=new Map();

  get(id){return this.#items.get(id);}
  channel(id){const data=this.#channels.get(id);return data??null;}
  mergeChannel(data){
    this.#channels.set(data.id,immutableData({...this.#channels.get(data.id),...Object.fromEntries(Object.entries(data).filter(present))}));
  }
  store(row,kind){
    const item=kind==='comment'?{...row}:{...row,kind};
    if(kind!=='comment'){
      const metadata={id:row.id,kind};
      for(const key of intrinsic)if(Object.hasOwn(row,key)){
        if(row[key]!=null&&row[key]!=='')metadata[key]=row[key];
        delete item[key];
      }
      this.#items.set(row.id,immutableData({...this.#items.get(row.id),...metadata}));
    }
    if(row.channelId&&(row.channelName||row.channelAvatar))this.mergeChannel({id:row.channelId,name:row.channelName,avatar:row.channelAvatar});
    return immutableData(item);
  }
  retain(ids,channels=new Set()){
    for(const id of this.#items.keys())if(!ids.has(id))this.#items.delete(id);
    for(const item of this.#items.values())if(item.channelId)channels.add(item.channelId);
    for(const id of this.#channels.keys())if(!channels.has(id))this.#channels.delete(id);
  }
  clear(){this.#items.clear();this.#channels.clear();}
}
