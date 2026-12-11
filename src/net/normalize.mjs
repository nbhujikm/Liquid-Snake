import { contextKey } from './context.mjs';

const label = x => typeof x==='string'?x:x?.simpleText??x?.content??x?.runs?.map(v=>v.text).join('')??'';
const image = x => {
  const url=[...(x?.thumbnails??x?.sources??[])].reverse().find(v=>typeof v.url==='string')?.url;
  return url?.startsWith('//')?'https:'+url:url;
};
const reelRow = (reel, details=reel.unserializedPrefetchData?.playerResponse?.videoDetails??{}) => {
  const {videoId,params,playerParams,sequenceParams}=reel;
  const context={videoId,params,playerParams,sequenceParams};
  return {id:videoId,kind:'short',title:details.title,channelName:details.author,channelId:details.channelId,thumbnail:image(reel.thumbnail)??image(details.thumbnail),collectionContext:context};
};
function walk(value,fn) {
  if(!value||typeof value!=='object')return;
  if(Array.isArray(value)){for(const item of value)walk(item,fn);return;}
  fn(value);
  for(const child of Object.values(value))if(child&&typeof child==='object')walk(child,fn);
}
function playlistTarget(watch,playlistId){
  if(!/^[\w-]{11}$/.test(watch?.videoId??'')||watch.playlistId!==playlistId)return null;
  return {videoId:watch.videoId,playlistId,index:Number.isInteger(watch.index)?watch.index:0};
}
function toRow(node){
  const video=node.videoRenderer??node.compactVideoRenderer??node.gridVideoRenderer;
  if(video?.videoId)return {id:video.videoId,kind:'video',title:label(video.title),
    channelName:label(video.ownerText??video.shortBylineText??video.longBylineText),
    channelId:video.ownerText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId??
      video.shortBylineText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId,
    thumbnail:image(video.thumbnail),channelAvatar:image(video.channelThumbnailSupportedRenderers?.channelThumbnailWithLinkRenderer?.thumbnail),collectionContext:video.navigationEndpoint?.watchEndpoint};
  const lock=node.lockupViewModel;
  const playlist=node.playlistRenderer??node.gridPlaylistRenderer??node.compactPlaylistRenderer;
  if(playlist?.playlistId)return {id:playlist.playlistId,kind:'playlist',title:label(playlist.title),
    thumbnail:image(playlist.thumbnail)??image(playlist.thumbnails?.[0]),
    videoCountText:label(playlist.videoCountText??playlist.videoCountShortText??playlist.videoCount),
    playlistLaunch:playlistTarget(playlist.navigationEndpoint?.watchEndpoint??playlist.playNavigationEndpoint?.watchEndpoint,playlist.playlistId)};
  if(lock?.contentId&&/PLAYLIST|PODCAST|SHOW/.test(lock.contentType??'')){
    const thumb=lock.contentImage?.collectionThumbnailViewModel?.primaryThumbnail?.thumbnailViewModel;
    let videoCountText='';
    walk(thumb?.overlays,node=>{if(!videoCountText&&node.thumbnailBadgeViewModel?.text)videoCountText=label(node.thumbnailBadgeViewModel.text);});
    return {id:lock.contentId,kind:'playlist',title:label(lock.metadata?.lockupMetadataViewModel?.title),
      thumbnail:image(thumb?.image)??image(lock.contentImage?.thumbnailViewModel?.image),videoCountText,
      playlistLaunch:playlistTarget(lock.rendererContext?.commandContext?.onTap?.innertubeCommand?.watchEndpoint,lock.contentId)};
  }
  const post=node.backstagePostRenderer??node.postRenderer??node.communityPostRenderer;
  if(post?.postId){
    const images=new Set();
    walk(post.backstageAttachment??post.attachment,node=>{
      const source=image(node.backstageImageRenderer?.image)??image(node.image);
      if(source)images.add(source);
    });
    return {id:post.postId,kind:'post',title:label(post.authorText),text:label(post.contentText),
      channelId:post.authorEndpoint?.browseEndpoint?.browseId??post.authorText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId,
      channelName:label(post.authorText),channelAvatar:image(post.authorThumbnail),published:label(post.publishedTimeText),
      images:[...images]};
  }
  if(lock?.contentId&&/^[\w-]{11}$/.test(lock.contentId)){
    const meta=lock.metadata?.lockupMetadataViewModel;
    const action=lock.rendererContext?.commandContext?.onTap?.innertubeCommand;
    let channelId;
    walk(meta?.image,node=>{channelId??=node.browseEndpoint?.browseId;});
    return {id:lock.contentId,kind:lock.contentType?.includes('SHORT')?'short':'video',title:label(meta?.title),
      channelName:meta?.metadata?.contentMetadataViewModel?.metadataRows?.[0]?.metadataParts?.[0]?.text?.content??'',
      channelId,
      thumbnail:image(lock.contentImage?.thumbnailViewModel?.image)??image(lock.contentImage?.collectionThumbnailViewModel?.primaryThumbnail?.thumbnailViewModel?.image),
      channelAvatar:image(meta?.image?.decoratedAvatarViewModel?.avatar?.avatarViewModel?.image)??image(meta?.image?.avatarViewModel?.image),
      collectionContext:action?.watchEndpoint??action?.reelWatchEndpoint};
  }
  const short=node.shortsLockupViewModel??node.reelItemRenderer;
  const shortEndpoint=short?.onTap?.innertubeCommand?.reelWatchEndpoint??short?.navigationEndpoint?.reelWatchEndpoint;
  if(shortEndpoint?.videoId||short?.videoId){
    const reel=shortEndpoint??{videoId:short.videoId};
    return {...reelRow(reel),title:label(short.overlayMetadata?.primaryText??short.headline),
      thumbnail:image(short.thumbnailViewModel?.thumbnailViewModel?.image)??image(short.thumbnailViewModel?.image)??image(short.thumbnail)??image(reel.thumbnail)};
  }
  const reel=node.command?.reelWatchEndpoint;
  if(reel?.videoId)return reelRow(reel);
  return null;
}
function rows(root){const out=[],seen=new Set();walk(root,node=>{const row=toRow(node);if(row&&!seen.has(row.id)){out.push(row);seen.add(row.id);}});return out;}
function playbackTarget(endpoint){
  const watch=endpoint?.watchEndpoint;
  if(!/^[\w-]{11}$/.test(watch?.videoId??''))return null;
  const {videoId,playlistId,index,params,playerParams}=watch;
  const context={videoId,playlistId,index,params,playerParams};
  return {id:videoId,kind:'video',collectionContext:context};
}
function pageToken(root){
  const lists=[];
  const add=node=>{if(Array.isArray(node))lists.push(node);};
  const visit=node=>{
    add(node?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents);
    add(node?.richGridRenderer?.contents);add(node?.sectionListRenderer?.contents);add(node?.gridRenderer?.items);
    add(node?.itemSectionRenderer?.contents);add(node?.secondaryResults?.results);
    add(node?.appendContinuationItemsAction?.continuationItems);
    add(node?.reloadContinuationItemsCommand?.continuationItems);
  };
  if(Array.isArray(root))for(const item of root)visit(item);else visit(root);
  for(let i=0;i<lists.length;i++)for(const item of lists[i]){
    if(item.itemSectionRenderer||item.gridRenderer||item.sectionListRenderer||item.richGridRenderer)visit(item);
    if(item.richItemRenderer?.content?.gridRenderer)visit(item.richItemRenderer.content);
  }
  for(const list of lists)for(const item of list){
    const endpoint=item.continuationItemRenderer?.continuationEndpoint??item.richItemRenderer?.content?.continuationItemRenderer?.continuationEndpoint;
    if(endpoint?.continuationCommand?.token)return {value:endpoint.continuationCommand.token,
      endpoint:endpoint.commandMetadata?.webCommandMetadata?.apiUrl?.split('/youtubei/v1/')[1]};
  }
  return null;
}
// YouTube's comment view models reference entities delivered in frameworkUpdates.
// Join only the entities referenced by the current top-level thread page.
function commentCount(header){
  const text=label(header?.countText);
  const match=text.match(/^([\d,]+)\s*(?:comments?)?$/i);
  return match?Number(match[1].replaceAll(',','')):null;
}
function normalizeComments(response,context,endpoint){
  const entities=new Map();
  for(const mutation of response.frameworkUpdates?.entityBatchUpdate?.mutations??[]){
    const entity=mutation.payload?.commentEntityPayload;
    if(entity)entities.set(entity.key??mutation.entityKey,entity);
  }
  const commands=[...(response.onResponseReceivedEndpoints??[]),...(response.onResponseReceivedActions??[]),...(response.onResponseReceivedCommands??[])];
  const pages=commands.map(x=>x.reloadContinuationItemsCommand??x.appendContinuationItemsAction)
    .filter(x=>x&&(!x.targetId||x.targetId==='comments-section')&&Array.isArray(x.continuationItems)).map(x=>x.continuationItems);
  const content=response.continuationContents?.itemSectionContinuation;
  if(Array.isArray(content?.contents))pages.push(content.contents);
  const rows=[],seen=new Set();
  let next=null,count=null,unresolved=0;
  for(const page of pages)for(const item of page){
    if(item.commentsHeaderRenderer)count=commentCount(item.commentsHeaderRenderer)??count;
    const cursor=item.continuationItemRenderer?.continuationEndpoint;
    if(cursor?.continuationCommand?.token)next={value:cursor.continuationCommand.token,endpoint:cursor.commandMetadata?.webCommandMetadata?.apiUrl?.split('/youtubei/v1/')[1]??endpoint};
    const thread=item.commentThreadRenderer??item;
    const legacy=thread.comment?.commentRenderer??thread.commentRenderer;
    const view=thread.commentViewModel?.commentViewModel??thread.commentViewModel;
    const entity=entities.get(view?.commentKey);
    const id=entity?.properties?.commentId??view?.commentId??legacy?.commentId;
    if(!id||seen.has(id))continue;
    const author=entity?.author?.displayName??label(legacy?.authorText);
    const text=label(entity?.properties?.content??legacy?.contentText);
    if(!author||!text){unresolved++;continue;}
    seen.add(id);
    rows.push({id,kind:'comment',author,text,likes:entity?.toolbar?.likeCountNotliked??(label(legacy?.voteCount)||'0'),
      avatar:entity?.author?.avatarThumbnailUrl??image(legacy?.authorThumbnail),
      published:entity?.properties?.publishedTime??label(legacy?.publishedTimeText)});
  }
  if(unresolved&&!rows.length)throw Error('YouTube comment entities unavailable');
  if(!pages.length)throw Error('YouTube comments response unavailable');
  if(!next&&content?.continuations?.[0]?.nextContinuationData?.continuation)next={value:content.continuations[0].nextContinuationData.continuation,endpoint};
  return {rows,continuation:next?{kind:context.kind,key:contextKey(context),...next}:null,...(count!==null?{count}:{})};
}
// Validate the collection envelope, not every individual renderer: a recognized
// page can legitimately contain ads, channels or other unsupported items.
const collectionList=node=>Array.isArray(node?.sectionListRenderer?.contents)||
  Array.isArray(node?.richGridRenderer?.contents)||Array.isArray(node?.gridRenderer?.items)||
  Array.isArray(node?.itemSectionRenderer?.contents);
function collectionContent(response,context,endpoint,continuation){
  const invalid=()=>{throw Error('Unrecognized YouTube collection response: '+context.kind);};
  if(endpoint==='reel/reel_watch_sequence'){
    if(!Array.isArray(response.entries))invalid();
    return response;
  }
  if(continuation){
    const pages=[response.onResponseReceivedActions,response.onResponseReceivedCommands,response.onResponseReceivedEndpoints]
      .filter(Array.isArray).flat().filter(command=>
        Array.isArray(command?.appendContinuationItemsAction?.continuationItems)||
        Array.isArray(command?.reloadContinuationItemsCommand?.continuationItems));
    if(!pages.length)invalid();
    return pages;
  }
  const contents=response.contents;
  if(context.kind==='search'){
    const primary=contents?.twoColumnSearchResultsRenderer?.primaryContents;
    if(!collectionList(primary))invalid();
    return contents;
  }
  if(context.kind==='watch'){
    const watch=contents?.twoColumnWatchNextResults;
    const secondary=watch?.secondaryResults;
    if(Array.isArray(secondary?.secondaryResults?.results))return secondary;
    if(secondary==null&&Array.isArray(watch?.results?.results?.contents))return {sectionListRenderer:{contents:[]}};
    invalid();
  }
  if(['home','home_tab','subscriptions','channel','channel_tab'].includes(context.kind)){
    const tabs=contents?.twoColumnBrowseResultsRenderer?.tabs;
    if(Array.isArray(tabs)){
      const tab=tabs.find(t=>t.tabRenderer?.selected)?.tabRenderer;
      if(collectionList(tab?.content))return tab.content;
      invalid();
    }
    if(collectionList(contents))return contents;
    invalid();
  }
  invalid();
}
export function normalizeCollection(response,context,{endpoint,continuation}){
  if(!response||typeof response!=='object'||Array.isArray(response))throw Error('Unrecognized YouTube collection response');
  if(context.kind==='comments')return normalizeComments(response,context,endpoint);
  if(context.kind==='home'&&!continuation&&JSON.stringify(response.contents??{}).includes('feedNudgeRenderer'))
    throw Error('YouTube did not provide an anonymous home feed');
  if(context.kind==='subscriptions'&&!continuation&&JSON.stringify(response.contents??{}).includes('backgroundPromoRenderer'))
    throw Error('YouTube subscriptions require sign-in');
  const content=collectionContent(response,context,endpoint,continuation);
  const list=(endpoint==='reel/reel_watch_sequence' ? (response.entries??[]).map(entry=>entry.command?.reelWatchEndpoint).filter(reel=>reel?.videoId).map(reel=>reelRow(reel)) : rows(content)).filter(row=>['shorts','short_library'].includes(context.kind)?row.kind==='short':
    context.kind==='search'?['video','short'].includes(row.kind):
    context.kind==='channel_tab'&&context.section==='playlists'?row.kind==='playlist':
    context.kind==='channel_tab'&&['posts','community'].includes(context.section)?row.kind==='post':row.kind!=='comment');
  const next=endpoint==='reel/reel_watch_sequence' ? (response.continuationEndpoint?.continuationCommand?.token ? {value:response.continuationEndpoint.continuationCommand.token,endpoint} : null) : pageToken(content);
  const result={rows:list,continuation:next?{kind:context.kind,key:contextKey(context),value:next.value,endpoint:next.endpoint??endpoint}:null};
  if(context.kind==='channel'&&!continuation){
    const metadata=response.metadata?.channelMetadataRenderer;
    result.channel={id:context.channelId,name:label(metadata?.title??response.header?.c4TabbedHeaderRenderer?.title),
      avatar:image(metadata?.avatar)??image(response.header?.pageHeaderRenderer?.content?.pageHeaderViewModel?.image?.decoratedAvatarViewModel?.avatar?.avatarViewModel?.image),description:metadata?.description};
    const tabs=response.contents?.twoColumnBrowseResultsRenderer?.tabs??[];
    const available=tabs.map(x=>x.tabRenderer).filter(x=>x?.title&&x?.endpoint?.browseEndpoint);
    const selected=available.find(t=>t.selected)??available[0];
    result.sections=available.map(tab=>{
      const slug=tab.endpoint.commandMetadata?.webCommandMetadata?.url?.split('?')[0].split('/').at(-1);
      const id=['featured','home'].includes(slug)?'home':(['videos','shorts','streams','playlists','posts','community','shows','podcasts','releases','courses'].includes(slug)?slug:tab.title.toLowerCase());
      return {id,label:tab.title,presentation:id==='shorts'?'shorts':null,
        requestContext:tab===selected?{kind:'channel',channelId:context.channelId}:{kind:'channel_tab',channelId:context.channelId,section:id,params:tab.endpoint.browseEndpoint.params}};
    });
    result.defaultSection=result.sections[available.indexOf(selected)]?.id;
  }
  if(context.kind==='watch'&&!continuation){
    const watch=response.contents?.twoColumnWatchNextResults;
    const autoplay=watch?.autoplay?.autoplay;
    const set=autoplay?.sets?.find(x=>x.mode==='NORMAL')??autoplay?.sets?.[0];
    result.playback={next:playbackTarget(set?.autoplayVideo??set?.nextButtonVideo),previous:playbackTarget(set?.previousButtonVideo),delaySeconds:Number.isFinite(autoplay?.countDownSecs)?Math.max(0,autoplay.countDownSecs):null};
    const primary=watch?.results?.results?.contents??[];
    const info=primary.find(x=>x.videoPrimaryInfoRenderer)?.videoPrimaryInfoRenderer;
    const owner=primary.find(x=>x.videoSecondaryInfoRenderer)?.videoSecondaryInfoRenderer?.owner?.videoOwnerRenderer;
    if(info||owner)result.current={id:context.contentId,kind:'video',title:label(info?.title),channelName:label(owner?.title),channelId:owner?.navigationEndpoint?.browseEndpoint?.browseId??owner?.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId,channelAvatar:image(owner?.thumbnail)};
    const section=primary.find(x=>x.itemSectionRenderer?.sectionIdentifier==='comment-item-section')?.itemSectionRenderer;
    const comment=pageToken({itemSectionRenderer:section});
    if(comment)result.comments={count:commentCount(section?.header?.commentsHeaderRenderer),preview:null,requestContext:{kind:'comments',contentId:context.contentId,
      initialToken:comment.value,endpoint:comment.endpoint??'next'}};
  }
  return result;
}
export function normalizeShortSeed(response,context){
  const reel=response.replacementEndpoint?.reelWatchEndpoint;
  const details=response.playerResponse?.videoDetails;
  const id=reel?.videoId??details?.videoId;
  if(!/^[\w-]{11}$/.test(id??''))throw Error('YouTube did not provide an initial Short');
  const token=response.sequenceContinuation;
  return {rows:[reelRow({...reel,videoId:id},details??{})],continuation:typeof token==='string'&&token?{kind:context.kind,key:contextKey(context),value:token,endpoint:'reel/reel_watch_sequence'}:null};
}
