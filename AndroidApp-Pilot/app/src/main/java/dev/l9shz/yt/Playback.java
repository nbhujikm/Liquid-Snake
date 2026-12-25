package dev.l9shz.yt;

import android.app.PendingIntent;
import android.content.Intent;
import android.os.*;
import androidx.media3.session.*;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.*;
import androidx.media3.common.*;
import java.util.concurrent.*;

public class Playback extends MediaSessionService implements Player.Listener {
    static volatile Playback current;
    final ExecutorService worker=Executors.newSingleThreadExecutor();
    final Handler main=new Handler(Looper.getMainLooper());
    MediaSession session;
    ExoPlayer player;
    DefaultMediaSourceFactory factory;
    Streams streams;
    String id="",title="",status="";
    int selected; volatile int job;
    boolean loading;
    long start;
    final Runnable checkpoint=new Runnable(){
        public void run(){save();main.postDelayed(this,5000);}
    };
    @Override public void onCreate(){
        super.onCreate();
        factory=new DefaultMediaSourceFactory(this);
        player=new ExoPlayer.Builder(this).setSeekBackIncrementMs(10000).setSeekForwardIncrementMs(10000).build();
        player.setAudioAttributes(AudioAttributes.DEFAULT,true);
        player.setHandleAudioBecomingNoisy(true);
        player.setWakeMode(C.WAKE_MODE_NETWORK);
        player.addListener(this);
        Intent open=new Intent(this,Main.class).setAction("dev.l9shz.yt.NOW")
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP|Intent.FLAG_ACTIVITY_CLEAR_TOP);
        session=new MediaSession.Builder(this,player).setSessionActivity(PendingIntent.getActivity(this,0,open,
            PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT)).build();
        current=this;
        main.post(checkpoint);
    }
    void save(){
        if(id.isEmpty()||player.isCurrentMediaItemLive()||player.getCurrentMediaItem()==null)return;
        int state=player.getPlaybackState();
        if(state!=Player.STATE_READY&&state!=Player.STATE_ENDED)return;
        int pos=VideoTime.bookmark(state==Player.STATE_ENDED?0:1,(int)(player.getCurrentPosition()/1000),
            (int)(player.getDuration()/1000));
        if(pos<0)return;
        var edit=getSharedPreferences("continue",MODE_PRIVATE).edit();
        if(pos==0)edit.remove(id);else edit.putInt(id,pos);
        edit.apply();
    }
    void clear(){
        save();job++;loading=false;id="";streams=null;status="";
        player.stop();player.clearMediaItems();
    }
    void open(String key,String name,int explicit,boolean force){
        if(!force&&key.equals(id)){
            if(explicit>=0){start=explicit*1000L;if(!loading)player.seekTo(start);}
            return;
        }
        clear();id=key;title=name;
        start=1000L*VideoTime.startAt(explicit,getSharedPreferences("continue",MODE_PRIVATE).getInt(id,0));
        int ticket=job;
        loading=true;status="Получаем поток…";
        worker.execute(()->{
            if(ticket!=job)return;
            try{
                Streams loaded=Streams.load(key);
                main.post(()->{
                    if(ticket!=job)return;
                    streams=loaded;title=loaded.title;loading=false;
                    select(0,start,true);
                });
            }catch(Exception|LinkageError failure){
                String why=failure.getClass().getSimpleName();
                if(failure.getMessage()!=null && failure.getMessage().equals("HTTP 429"))why="HTTP 429";
                String message="Поток недоступен · "+why;
                main.post(()->{if(ticket==job){loading=false;status=message;}});
            }
        });
    }
    private MediaSource source(String url,boolean hls){
        MediaItem.Builder b=new MediaItem.Builder().setMediaId(id).setUri(url)
            .setMediaMetadata(new MediaMetadata.Builder().setTitle(title).build());
        if(hls)b.setMimeType(MimeTypes.APPLICATION_M3U8);
        return factory.createMediaSource(b.build());
    }
    void select(int n,long at,boolean play){
        if(streams==null||n<0||n>=streams.choices.size())return;
        Streams.Option opt=streams.choices.get(n);
        selected=n;start=Math.max(0,at);status="";
        try{
            MediaSource media=source(opt.video,opt.hls);
            if(opt.audio!=null)media=new MergingMediaSource(true,true,media,source(opt.audio,false));
            if(start==0)player.setMediaSource(media);else player.setMediaSource(media,start);
            player.prepare();player.setPlayWhenReady(play);
        }catch(RuntimeException|LinkageError error){status="Ошибка формата · "+error.getClass().getSimpleName();}
    }
    @Override public void onIsPlayingChanged(boolean playing){if(!playing)save();}
    @Override public void onPlaybackStateChanged(int state){if(state==Player.STATE_ENDED)save();}
    @Override public void onPlayerError(PlaybackException e){
        if(streams==null)return;
        long at=Math.max(start,player.getCurrentPosition());
        if(selected==0&&streams.choices.size()>1&&streams.choices.get(0).hls){
            int fallback=1;
            for(int i=1;i<streams.choices.size();i++)if(streams.choices.get(i).label.equals("720p"))fallback=i;
            int next=fallback,ticket=job;
            main.post(()->{if(ticket==job&&selected==0)select(next,at,true);});
        }else{
            start=at;
            String detail=e.getErrorCodeName();
            for(Throwable t=e;t!=null;t=t.getCause()){
                if(t instanceof androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException http){
                    detail="HTTP "+http.responseCode;break;
                }
            }
            status="Поток "+streams.choices.get(selected).label+" · "+detail;
        }
    }
    @Override public MediaSession onGetSession(MediaSession.ControllerInfo info){
        return getPackageName().equals(info.getPackageName()) || info.isTrusted()?session:null;
    }
    @Override public void onDestroy(){
        current=null;job++;worker.shutdownNow();main.removeCallbacksAndMessages(null);
        save();player.removeListener(this);player.release();session.release();
        super.onDestroy();
    }
}
