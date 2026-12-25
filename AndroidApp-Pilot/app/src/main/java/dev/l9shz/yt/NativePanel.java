package dev.l9shz.yt;

import android.app.*;
import android.content.*;
import android.util.Rational;
import android.widget.*;
import android.view.*;
import androidx.media3.common.Player;
import java.util.*;

final class NativePanel {
    final Main a;
    final String id,title;
    final int start;
    final TextView label,status,quality,speed,retry;
    Playback engine;
    boolean active;
    final Runnable tick=this::update;
    NativePanel(Main a,String id,String title,int start,TextView label){
        this.a=a;this.id=id;this.title=title;this.start=start;this.label=label;
        status=a.label("Запускаем плеер…",14,Main.GRAY);a.add(a.page,status,-2);
        LinearLayout row=a.row();a.add(a.page,row,48);
        quality=key(row,"Качество",this::quality);
        speed=key(row,"1×",this::speed);
        if(a.getPackageManager().hasSystemFeature("android.software.picture_in_picture"))
            key(row,"В окне",this::pip);
        key(row,"Стоп",()->{
            if(valid())engine.clear();
            a.onBackPressed();
        });
        retry=a.button("Повторить подключение",()->a.withPlayer(()->{
            engine=Playback.current;
            if(engine==null||a.surface==null)return;
            a.surface.setPlayer(a.controller);
            long pos=engine.id.equals(id)?engine.start:0;
            engine.open(id,title,pos>0?(int)(pos/1000):start,true);
        }));
        retry.setTextColor(Main.RED);a.add(a.page,retry,-2);
        resume();
    }
    TextView key(LinearLayout row,String name,Runnable click){
        TextView t=a.button(name,click);t.setPadding(0,0,0,0);
        t.setTextSize(14);a.stretch(row,t);return t;
    }
    void connect(){
        engine=Playback.current;
        if(engine==null||a.panel!=this)return;
        a.surface.setPlayer(a.controller);
        engine.open(id,title,start,false);
    }
    boolean valid(){return engine!=null&&engine==Playback.current&&id.equals(engine.id);}
    void update(){
        if(!active)return;
        status.postDelayed(tick,450);
        if(!valid()){
            status.setText("Подключение к службе плеера…");
            retry.setVisibility(View.VISIBLE);return;
        }
        Player p=engine.player;
        if(!title.equals(engine.title)&&engine.title!=null&&!engine.title.equals(label.getText()))label.setText(engine.title);
        quality.setEnabled(engine.streams!=null);
        String mode=engine.streams==null?"Качество":engine.streams.choices.get(engine.selected).label;
        quality.setText(mode+" ▾");
        speed.setText(Float.toString(p.getPlaybackParameters().speed).replace(".0","")+"×");
        retry.setVisibility(!engine.loading&&!engine.status.isEmpty()?View.VISIBLE:View.GONE);
        String state=switch(p.getPlaybackState()){
            case Player.STATE_BUFFERING -> "Буферизация…";
            case Player.STATE_READY -> p.isPlaying()?"Воспроизведение":"Пауза";
            case Player.STATE_ENDED -> "Просмотр завершён";
            default -> "Подготовка…";
        };
        int height=p.getVideoSize().height;
        if(height>0&&!mode.equals("Аудио"))state+="  ·  "+height+"p";
        if(p.getDuration()>0)state+="  ·  "+VideoTime.clock((int)(p.getCurrentPosition()/1000))+" / "+VideoTime.clock((int)(p.getDuration()/1000));
        status.setText(engine.status.isEmpty()?state:engine.status);
        a.surface.setKeepScreenOn(p.isPlaying()&&!mode.equals("Аудио"));
    }
    void quality(){
        if(!valid()||engine.streams==null)return;
        Streams choices=engine.streams;
        String[] names=new String[choices.choices.size()];
        for(int i=0;i<names.length;i++)names[i]=choices.choices.get(i).label;
        new AlertDialog.Builder(a).setTitle("Качество").setSingleChoiceItems(names,engine.selected,(d,n)->{
            d.dismiss();
            if(valid()&&engine.streams==choices){
                Player p=engine.player;
                engine.select(n,p.isCurrentMediaItemLive()?0:p.getCurrentPosition(),p.getPlayWhenReady()||p.getPlayerError()!=null);
            }
        }).show();
    }
    void speed(){
        if(!valid())return;
        String[] values={"0.5","0.75","1","1.25","1.5","1.75","2"};
        new AlertDialog.Builder(a).setTitle("Скорость").setItems(values,(d,n)->{
            if(valid())engine.player.setPlaybackSpeed(Float.parseFloat(values[n]));
        }).show();
    }
    void pip(){
        if(!valid()||!engine.player.isPlaying()){a.toast("Сначала запусти видео");return;}
        try{
            if(a.enterPictureInPictureMode(new PictureInPictureParams.Builder().setAspectRatio(new Rational(16,9)).build()))return;
        }catch(RuntimeException ignored){}
        a.toast("Проверь разрешение на режим «Картинка в картинке»");
    }
    void share(){
        long second=valid()?engine.player.getCurrentPosition()/1000:0;
        a.startActivity(Intent.createChooser(new Intent(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_TEXT,"https://youtu.be/"+id+(second>0?"?t="+second:"")),"Поделиться"));
    }
    void stop(){active=false;status.removeCallbacks(tick);if(valid())engine.save();}
    void resume(){if(!active){active=true;status.post(tick);}}
}
