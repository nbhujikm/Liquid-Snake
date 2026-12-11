import { contextKey } from './net.mjs';

const label = x => typeof x==='string'?x:x?.simpleText??x?.content??x?.runs?.map(v=>v.text).join('')??'';
const image = x => {
  const url=[...(x?.thumbnails??x?.sources??[])].reverse().find(v=>typeof v.url==='string')?.url;
  return url?.startsWith('//')?'https:'+url:url;
};
const reelRow = (reel, details=reel.unserializedPrefetchData?.playerResponse?.videoDetails??{}) => {
  const {videoId,params,playerParams,sequenceParams}=reel;
  const context={videoId,params,playerParams,sequenceParams};
  return {id:videoId,kind:'short',title:details.title,channelName:details.author,channelId:details.channelId,thumbnail:image(reel.thumbnail)??image(details.thumbnail),playbackContext:context,collectionContext:context};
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
    thumbnail:image(video.thumbnail),channelAvatar:image(video.channelThumbnailSupportedRenderers?.channelThumbnailWithLinkRenderer?.thumbnail),playbackContext:video.navigationEndpoint?.watchEndpoint};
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
      playbackContext:action?.watchEndpoint??action?.reelWatchEndpoint,collectionContext:action?.watchEndpoint};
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
  const comment=node.commentRenderer??node.commentViewModel;
  if(comment?.commentId)return {id:comment.commentId,kind:'comment',author:label(comment.authorText),
    text:label(comment.contentText??comment.content),likes:Number(label(comment.voteCount))||0};
  return null;
}
function providerRow(row){return ['video','short'].includes(row.kind)?{...row,sequenceMode:row.kind==='short'?'shorts':'recommended'}:row;}
function rows(root){const out=[],seen=new Set();walk(root,node=>{const row=toRow(node);if(row&&!seen.has(row.id)){out.push(providerRow(row));seen.add(row.id);}});return out;}
function playbackTarget(endpoint){
  const watch=endpoint?.watchEndpoint;
  if(!/^[\w-]{11}$/.test(watch?.videoId??''))return null;
  const {videoId,playlistId,index,params,playerParams}=watch;
  const context={videoId,playlistId,index,params,playerParams};
  return {id:videoId,kind:'video',sequenceMode:'recommended',playbackContext:context,collectionContext:context};
}
function tokens(root){const out=[];walk(root,node=>{
  const endpoint=node.continuationEndpoint,token=endpoint?.continuationCommand?.token;
  if(token)out.push({value:token,endpoint:endpoint.commandMetadata?.webCommandMetadata?.apiUrl?.split('/youtubei/v1/')[1]});
  if(node.nextContinuationData?.continuation)out.push({value:node.nextContinuationData.continuation});
});return out;}
function pageToken(root){
  const lists=[];
  const add=node=>{if(Array.isArray(node))lists.push(node);};
  const visit=node=>{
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
export function normalizeCollection(response,context,{endpoint,continuation}){
  if(context.kind==='home'&&!continuation&&JSON.stringify(response.contents??{}).includes('feedNudgeRenderer'))
    throw Error('YouTube did not provide an anonymous home feed');
  if(context.kind==='subscriptions'&&!continuation&&JSON.stringify(response.contents??{}).includes('backgroundPromoRenderer'))
    throw Error('YouTube subscriptions require sign-in');
  const content=continuation?(response.onResponseReceivedActions??response.onResponseReceivedCommands??response.onResponseReceivedEndpoints??response):
    context.kind==='watch'?(response.contents?.twoColumnWatchNextResults?.secondaryResults??response):
    response.contents?.twoColumnBrowseResultsRenderer?.tabs?.find(t=>t.tabRenderer?.selected)?.tabRenderer?.content??response.contents??response;
  const list=(endpoint==='reel/reel_watch_sequence' ? (response.entries??[]).map(entry=>entry.command?.reelWatchEndpoint).filter(reel=>reel?.videoId).map(reel=>providerRow(reelRow(reel))) : rows(content)).filter(row=>context.kind==='comments'?row.kind==='comment':
    ['shorts','short_library'].includes(context.kind)?row.kind==='short':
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
    const comment=tokens(primary.find(x=>x.itemSectionRenderer?.sectionIdentifier==='comment-item-section')??{}).at(-1);
    if(comment)result.comments={count:1,preview:null,requestContext:{kind:'comments',contentId:context.contentId,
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
  return {rows:[providerRow(reelRow({...reel,videoId:id},details??{}))],continuation:typeof token==='string'&&token?{kind:context.kind,key:contextKey(context),value:token,endpoint:'reel/reel_watch_sequence'}:null};
}
export function normalizeSearch(response){return rows(response.contents??response).filter(x=>['video','short'].includes(x.kind));}
export function normalizeStream(response,id){
  const player=Array.isArray(response)?response.find(x=>x.playerResponse)?.playerResponse:response.playerResponse??response;
  if(player?.playabilityStatus?.status!=='OK')throw Error(player?.playabilityStatus?.reason||'Video unavailable');
  const formats=[...(player.streamingData?.formats??[]),...(player.streamingData?.adaptiveFormats??[])]
    .filter(x=>x.url).map(x=>({itag:x.itag,mimeType:x.mimeType,bitrate:x.bitrate,width:x.width,height:x.height,url:x.url}));
  if(!formats.length)throw Error('No directly available media formats');
  return {id,duration:Number(player.videoDetails?.lengthSeconds)||0,formats};
}
