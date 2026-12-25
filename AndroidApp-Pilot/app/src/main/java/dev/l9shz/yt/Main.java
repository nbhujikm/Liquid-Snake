package dev.l9shz.yt;

import android.app.*;
import android.content.*;
import android.graphics.*;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.view.*;

import android.widget.*;
import androidx.media3.session.MediaController;
import androidx.media3.common.MediaItem;
import androidx.media3.session.*;
import androidx.media3.ui.PlayerView;
import com.google.android.gms.auth.api.identity.*;
import com.google.android.gms.common.api.Scope;
import com.google.common.util.concurrent.ListenableFuture;
import java.util.*;
import java.util.concurrent.*;
import java.net.*;
import java.io.*;
import org.json.*;

public class Main extends Activity {
    static final int WHITE=0xfffffaf2, GRAY=0xffaaaab0, RED=0xffff3449;
    final ExecutorService io=Executors.newFixedThreadPool(5);
    final Deque<Runnable> history=new ArrayDeque<>();
    LinearLayout page,nav,root,bar;
    NativePanel panel;
    ScrollView scroll;
    PlayerView surface;
    boolean fullscreen;
    void fullscreen(boolean on){
        fullscreen=on;
        if(surface!=null)surface.setFullscreenButtonState(on);
        getWindow().getDecorView().setSystemUiVisibility(on?
            View.SYSTEM_UI_FLAG_FULLSCREEN|View.SYSTEM_UI_FLAG_HIDE_NAVIGATION|View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY:0);
        resizeVideo(isInPictureInPictureMode());
    }
    int videoHeight(){return Math.max(dp(205),getResources().getDisplayMetrics().widthPixels*9/16);}
    @Override public void onConfigurationChanged(android.content.res.Configuration config){
        super.onConfigurationChanged(config);
        resizeVideo(isInPictureInPictureMode());
        if(local!=null){local.getLayoutParams().height=videoHeight();local.requestLayout();}
    }
    void resizeVideo(boolean small){
        if(surface==null)return;
        small=small||fullscreen;
        boolean wide=getResources().getConfiguration().orientation==android.content.res.Configuration.ORIENTATION_LANDSCAPE;
        bar.setVisibility(small||wide?View.GONE:View.VISIBLE);
        nav.setVisibility(small||wide?View.GONE:View.VISIBLE);
        scroll.setVisibility(small?View.GONE:View.VISIBLE);
        surface.getLayoutParams().height=small?-1:Math.max(dp(200),Math.min(videoHeight(),
            getResources().getDisplayMetrics().heightPixels-dp(wide?150:298)));
        surface.requestLayout();
    }
    @Override public void onPictureInPictureModeChanged(boolean small,android.content.res.Configuration config){
        super.onPictureInPictureModeChanged(small,config);
        resizeVideo(small);
    }
    void closeVideo(){
        if(panel!=null){panel.stop();panel=null;}
        if(surface!=null){
            fullscreen(false);
            bar.setVisibility(View.VISIBLE);nav.setVisibility(View.VISIBLE);scroll.setVisibility(View.VISIBLE);surface.setPlayer(null);root.removeView(surface);surface=null;
        }
    }
    volatile int generation;
    int tab;
    String token;
    boolean authorizing;
    ListenableFuture<MediaController> future;
    MediaController controller;
    PlayerView local;
    int dp(int n){return Math.round(getResources().getDisplayMetrics().density*n);}
    LinearLayout row(){LinearLayout r=new LinearLayout(this);r.setGravity(Gravity.CENTER_VERTICAL);return r;}
    LinearLayout column(){LinearLayout r=row();r.setOrientation(LinearLayout.VERTICAL);return r;}
    void add(LinearLayout parent,View v,int h){parent.addView(v,-1,h<0?h:dp(h));}
    void stretch(LinearLayout parent,View v){parent.addView(v,new LinearLayout.LayoutParams(0,-2,1));}
    TextView label(String name,int size,int color){
        TextView t=new TextView(this); t.setText(name);t.setTextColor(color);t.setTextSize(size);
        t.setPadding(dp(16),dp(10),dp(16),dp(10));return t;
    }
    TextView button(String title,Runnable run){
        TextView t=label(title,15,WHITE); t.setGravity(Gravity.CENTER);t.setMinHeight(dp(48));
        t.setOnClickListener(v->run.run());t.setBackgroundResource(android.R.drawable.list_selector_background);return t;
    }
    void action(String title,Runnable run){
        TextView t=button(title,run);t.setGravity(Gravity.START|Gravity.CENTER_VERTICAL);add(page,t,-2);
    }
    void note(String s){add(page,label(s,14,GRAY),-2);}
    void toast(String s){Toast.makeText(this,s,Toast.LENGTH_LONG).show();}
    @Override public void onCreate(Bundle bundle){
        super.onCreate(bundle);
        getWindow().setStatusBarColor(Color.BLACK);
        getWindow().setNavigationBarColor(Color.BLACK);
        root=column(); root.setBackgroundColor(Color.BLACK);setContentView(root);
        bar=row();add(root,bar,60);
        ImageView logo=new ImageView(this);logo.setImageResource(R.drawable.logo);
        logo.setPadding(dp(14),0,0,0);logo.setContentDescription("L9SHZ YT");
        logo.setOnClickListener(v->root(0));bar.addView(logo,dp(132),dp(54));
        stretch(bar,new View(this));
        ImageButton search=new ImageButton(this);
        search.setImageResource(android.R.drawable.ic_menu_search);search.setColorFilter(WHITE);
        search.setBackgroundColor(0);search.setContentDescription("Поиск");search.setOnClickListener(v->search());
        bar.addView(search,dp(50),dp(50));
        TextView profile=button("Я",()->root(2));profile.setPadding(0,0,0,0);
        GradientDrawable circle=new GradientDrawable();circle.setShape(GradientDrawable.OVAL);circle.setColor(0xff9f1426);
        profile.setBackground(circle);bar.addView(profile,dp(34),dp(34));bar.setPadding(0,0,dp(16),0);
        scroll=new ScrollView(this);page=column();scroll.addView(page);
        root.addView(scroll,new LinearLayout.LayoutParams(-1,0,1));
        nav=row();nav.setBackgroundColor(0xff101010);add(root,nav,64);
        root(0);
        if(getPreferences(MODE_PRIVATE).getBoolean("restore",false))auth(true);
        if("dev.l9shz.yt.NOW".equals(getIntent().getAction()))now();
        String shared=getIntent().getStringExtra(Intent.EXTRA_TEXT);
        if(shared!=null)for(String word:shared.split("\\s+"))if(Api.id(word)!=null){watch(Api.id(word),"Видео YouTube",offset(word));break;}
    }
    void root(int index){
        tab=index;history.clear();nav.removeAllViews();
        String[] names={"Главная","Подписки","Вы"};
        int[] icons={R.drawable.home,R.drawable.subs,R.drawable.user};
        for(int i=0;i<3;i++){
            int n=i;TextView b=button(names[i],()->root(n));b.setTextSize(13);b.setPadding(0,0,0,0);
            b.setTextColor(n==index?WHITE:GRAY);
            android.graphics.drawable.Drawable icon=getDrawable(icons[i]).mutate();
            icon.setTint(n==index?WHITE:GRAY);b.setCompoundDrawablesWithIntrinsicBounds(null,icon,null,null);
            b.setCompoundDrawablePadding(dp(3));stretch(nav,b);
        }
        go(index==0?this::home:index==1?()->feed("Подписки",Api.SUBS):this::account);
    }
    void go(Runnable render){history.push(render);redraw();}
    void redraw(){
        generation++;page.removeAllViews();scroll.scrollTo(0,0);
        closeVideo();
        if(local!=null){local.setPlayer(null);local=null;}
        history.peek().run();
    }
    @Override public void onBackPressed(){
        if(fullscreen){fullscreen(false);return;}
        if(history.size()>1){history.pop();redraw();}else if(tab!=0)root(0);else finish();
    }
    void home(){
        LinearLayout chips=row();HorizontalScrollView strip=new HorizontalScrollView(this);strip.addView(chips);add(page,strip,54);
        String[] cats={"Популярное","Музыка","Игры","Новости","Спорт"};
        for(String c:cats){
            TextView t=button(c,()->go(()->feed(c,c.equals(cats[0])?Api.TOP:Api.SEARCH+Uri.encode(c))));
            GradientDrawable bg=new GradientDrawable();bg.setCornerRadius(dp(10));bg.setColor(0xff242424);t.setBackground(bg);
            LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-2,dp(38));p.leftMargin=dp(10);chips.addView(t,p);
        }
        if(token!=null){resumeButton();feed("Популярное",Api.TOP);return;}
        add(page,label("Смотреть видео",24,WHITE),-2);
        action("Открыть ссылку YouTube",this::search);
        action("Выбрать файл на телефоне",this::pick);
        resumeButton();
        add(page,label("Ваш YouTube",21,WHITE),-2);
        note("Войдите, чтобы увидеть подписки, плейлисты и понравившиеся видео.");
        loginButton();
        action("Рекомендации в YouTube ↗",()->external(""));
    }
    void loginButton(){
        TextView t=button("Войти через Google",()->auth(false));t.setTextColor(RED);add(page,t,-2);
    }
    void account(){
        add(page,label("Вы",26,WHITE),-2);
        if(token==null)loginButton();
        else{
            LinearLayout badge=row();add(page,badge,-2);
            request("channels?mine=true&part=snippet",null,r->{
                if(r.getJSONArray("items").length()==0){note("У этого аккаунта пока нет канала YouTube.");return;}
                JSONObject info=r.getJSONArray("items").getJSONObject(0).getJSONObject("snippet");
                thumb(badge,info.getJSONObject("thumbnails").getJSONObject("default").getString("url"),true);
                stretch(badge,label(info.getString("title"),18,WHITE));
            });
            action("Плейлисты",()->go(()->feed("Плейлисты",Api.LISTS)));
            action("Понравившиеся",()->go(()->feed("Понравившиеся",Api.LIKES)));
            action("Обновить данные",this::redraw);
            action("Завершить сеанс",()->{forget();root(0);});
        }
        action("История в YouTube ↗",()->external("feed/history"));
        action("Смотреть позже в YouTube ↗",()->external("playlist?list=WL"));
        action("Мои рекомендации в YouTube ↗",()->external(""));
        action("Открыть файл",this::pick);resumeButton();
        action("Сбросить позиции просмотра",()->new AlertDialog.Builder(this)
            .setTitle("Сбросить позиции на этом телефоне?").setNegativeButton("Отмена",null)
            .setPositiveButton("Сбросить",(d,w)->{
                getSharedPreferences("continue",MODE_PRIVATE).edit().clear().apply();
                toast("Позиции сброшены");
            }).show());
    }
    void external(String path){
        try{startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse("https://www.youtube.com/"+path)));}
        catch(Exception e){toast("Установите браузер или YouTube");}
    }
    void search(){
        EditText q=new EditText(this);q.setSingleLine();q.setHint("Запрос или ссылка на видео");
        new AlertDialog.Builder(this).setTitle("Поиск").setView(q).setNegativeButton("Отмена",null)
        .setPositiveButton("Открыть",(d,w)->{
            String s=q.getText().toString().trim();if(s.isEmpty())return;
            String id=Api.id(s);
            if(id!=null)watch(id,"Видео YouTube",offset(s));
            else if(s.startsWith("http"))toast("Нужна ссылка на обычное видео YouTube");
            else go(()->feed(s,Api.SEARCH+Uri.encode(s)));
        }).show();
    }
    void forget(){
        getSharedPreferences("continue",MODE_PRIVATE).edit().clear().apply();
        token=null;
        getPreferences(MODE_PRIVATE).edit().remove("restore").apply();
    }
    void auth(boolean silent){
        if(authorizing){if(!silent)toast("Подключаемся к Google…");return;}
        authorizing=true;
        try{
            AuthorizationRequest request=AuthorizationRequest.builder().setRequestedScopes(
                Collections.singletonList(new Scope("https://www.googleapis.com/auth/youtube.force-ssl"))).build();
            Identity.getAuthorizationClient(this).authorize(request).addOnCompleteListener(task->{
                if(isDestroyed()||isFinishing())return;
                if(!task.isSuccessful()){loginError(task.getException(),silent);return;}
                try{
                    AuthorizationResult result=task.getResult();
                    if(!result.hasResolution()){authorized(result,silent);return;}
                    if(silent||!hasWindowFocus()){authorizing=false;if(!silent)toast("Повторите вход");return;}
                    startIntentSenderForResult(result.getPendingIntent().getIntentSender(),42,null,0,0,0);
                }catch(Exception e){loginError(e,silent);}
            });
        }catch(Exception e){loginError(e,silent);}
    }
    void authorized(AuthorizationResult result, boolean silent){
        authorizing=false;
        token=result.getAccessToken();
        if(token==null){loginError(null,silent);return;}
        getPreferences(MODE_PRIVATE).edit().putBoolean("restore",true).apply();
        if(surface==null && local==null)redraw();
    }
    void loginError(Exception error,boolean silent){
        authorizing=false;
        if(silent)return;
        int code=error instanceof com.google.android.gms.common.api.ApiException?
            ((com.google.android.gms.common.api.ApiException)error).getStatusCode():-1;
        String reason=switch(code){
            case 7 -> "Проверьте интернет и повторите вход.";
            case 10,12500 -> "Проверьте Android OAuth-клиент, имя пакета и SHA-1 подписи.";
            case 16,12501 -> "Вход отменён.";
            default -> "Проверьте сервисы Google Play и наличие аккаунта в Test users.";
        };
        try{
            android.content.pm.PackageInfo info=getPackageManager().getPackageInfo(getPackageName(),android.content.pm.PackageManager.GET_SIGNATURES);
            byte[] hash=java.security.MessageDigest.getInstance("SHA-1").digest(info.signatures[0].toByteArray());
            StringJoiner fp=new StringJoiner(":");
            for(byte n:hash)fp.add(String.format(Locale.ROOT,"%02X",n&255));
            String details=getPackageName()+"\nSHA-1 "+fp;
            new AlertDialog.Builder(this).setTitle("Вход в Google"+(code<0?"":" · "+code))
                .setMessage(reason+"\n\n"+details).setPositiveButton("Закрыть",null)
                .setNeutralButton("Копировать SHA-1",(d,w)->getSystemService(ClipboardManager.class)
                .setPrimaryClip(ClipData.newPlainText("SHA-1",fp.toString()))).show();
        }catch(Exception e){toast(reason);}
    }
    @Override public void onActivityResult(int request,int result,Intent data){
        super.onActivityResult(request,result,data);
        if(result!=RESULT_OK||data==null){if(request==42){authorizing=false;toast("Вход не завершён");}return;}
        if(request==42){
            try{authorized(Identity.getAuthorizationClient(this).getAuthorizationResultFromIntent(data),false);}
            catch(Exception e){loginError(e,false);}
        }else if(request==43&&data.getData()!=null){
            Uri file=data.getData();
            withPlayer(()->{
                if(Playback.current!=null)Playback.current.clear();
                controller.setMediaItem(MediaItem.fromUri(file));
                controller.prepare();controller.play();showLocal();
            });
        }
    }
    void withPlayer(Runnable ready){
        if(controller!=null && controller.isConnected()){ready.run();return;}
        if(future!=null && !future.isDone()){
            int expected=generation;
            ListenableFuture<MediaController> pending=future;
            pending.addListener(()->{
                if(expected!=generation||future!=pending||isDestroyed())return;
                try{controller=pending.get();}catch(Exception e){toast("Служба плеера недоступна");return;}
                ready.run();
            },this::runOnUiThread);
            return;
        }
        if(future!=null)MediaController.releaseFuture(future);
        controller=null;
        future=null;
        int screen=generation;
        try{
            SessionToken service=new SessionToken(this,new ComponentName(this,Playback.class));
            ListenableFuture<MediaController> pending=new MediaController.Builder(this,service).buildAsync();
            future=pending;
            pending.addListener(()->{
                if(isDestroyed() || isFinishing() || future!=pending)return;
                try{controller=pending.get();}
                catch(Exception error){
                    future=null;
                    toast("Не удалось подключиться к плееру");
                    return;
                }
                if(screen==generation)ready.run();
            },this::runOnUiThread);
        }catch(RuntimeException error){
            toast("Плеер недоступен");
        }
    }
    void pick(){
        startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
          .setType("*/*").putExtra(Intent.EXTRA_MIME_TYPES,new String[]{"audio/*","video/*"}),43);
    }
    void resumeButton(){
        if(Playback.current!=null&&!Playback.current.id.isEmpty()){
            action("К плееру  ·  "+Playback.current.title,this::now);
        }else if(Playback.current!=null)action("К плееру",()->withPlayer(()->{
            if(controller.getCurrentMediaItem()!=null)showLocal();
            else toast("Нет активного воспроизведения");
        }));
    }
    void now(){
        Playback p=Playback.current;
        if(p==null)return;
        if(!p.id.isEmpty()){
            if(panel==null||!p.id.equals(panel.id))watch(p.id,p.title);
        }else withPlayer(()->{if(controller.getCurrentMediaItem()!=null&&local==null)showLocal();});
    }
    @Override protected void onNewIntent(Intent i){
        super.onNewIntent(i);
        if("dev.l9shz.yt.NOW".equals(i.getAction()))now();
    }
    void showLocal(){
        go(()->{
            local=new PlayerView(this);local.setPlayer(controller);page.addView(local,-1,videoHeight());
            note("При блокировке экрана воспроизведение продолжится.");
            action("Остановить",()->{controller.stop();controller.clearMediaItems();root(0);});
        });
    }
    interface Result{void accept(JSONObject value)throws Exception;}
    void request(String path,String body,Result done){
        int g=generation;String key=token;
        if(key==null){redraw();return;}
        TextView busy=label("Загрузка…",14,GRAY);add(page,busy,-2);
        io.execute(()->{
            try{
                JSONObject r=Api.call(key,path,body);
                runOnUiThread(()->{
                    if(g!=generation)return;
                    page.removeView(busy);
                    try{done.accept(r);}catch(Exception e){note("Не удалось прочитать ответ YouTube.");}
                });
            }catch(Exception e){
                runOnUiThread(()->{
                    if(g!=generation)return;
                    page.removeView(busy);
                    if("YouTube API · 401".equals(e.getMessage())){forget();redraw();toast("Сеанс истёк. Войдите повторно.");}
                    else {note(e.getMessage()!=null&&e.getMessage().startsWith("YouTube API")?e.getMessage():"Проверьте подключение к интернету.");
                    action("Обновить",this::redraw);}
                });
            }
        });
    }
    void feed(String title,String path){
        add(page,label(title,22,WHITE),-2);
        if(token==null){note("Для загрузки из YouTube нужен доступ к аккаунту.");loginButton();return;}
        load(path,"");
    }
    void load(String path,String cursor){
        request(path+(cursor.isEmpty()?"":"&pageToken="+Uri.encode(cursor)),null,r->{
            JSONArray list=r.getJSONArray("items");
            if(list.length()==0)note("Здесь пока пусто");
            for(int i=0;i<list.length();i++){
                JSONObject item=list.getJSONObject(i),s=item.getJSONObject("snippet");
                String title=s.optString("title");
                if(!path.equals(Api.SUBS)&&!path.equals(Api.LISTS)&&title.toLowerCase(Locale.ROOT).contains("#shorts"))continue;
                boolean sub=path.equals(Api.SUBS),collection=path.equals(Api.LISTS);
                JSONObject resource=s.optJSONObject("resourceId");
                String id=sub?resource.optString("channelId"):resource!=null?resource.optString("videoId"):
                    item.optJSONObject("id")!=null?item.getJSONObject("id").optString("videoId"):item.optString("id");
                if(id.isEmpty())continue;
                LinearLayout card=sub?row():column();add(page,card,-2);
                JSONObject thumbs=s.optJSONObject("thumbnails");
                if(thumbs!=null){
                    JSONObject photo=thumbs.optJSONObject(sub?"default":"medium");
                    if(photo!=null)thumb(card,photo.optString("url"),sub);
                }
                TextView name=label(title,16,WHITE);name.setTypeface(Typeface.DEFAULT_BOLD);name.setMaxLines(3);
                if(sub)stretch(card,name);else add(card,name,-2);
                if(!sub&&!collection){
                    TextView channel=label(s.optString("videoOwnerChannelTitle",s.optString("channelTitle")),13,GRAY);
                    channel.setPadding(dp(16),0,dp(16),dp(20));add(card,channel,-2);
                }
                card.setOnClickListener(v->{
                    if(sub)request("channels?part=contentDetails&id="+Uri.encode(id),null,reply->{
                        String uploads=reply.getJSONArray("items").getJSONObject(0).getJSONObject("contentDetails").getJSONObject("relatedPlaylists").getString("uploads");
                        go(()->feed(title,Api.PLAYLIST+Uri.encode(uploads)));
                    });
                    else if(collection)go(()->feed(title,Api.PLAYLIST+Uri.encode(id)));
                    else watch(id,title);
                });
            }
            String next=r.optString("nextPageToken");
            if(!next.isEmpty()){
                TextView more=button("Показать ещё",()->{});add(page,more,-2);
                more.setOnClickListener(v->{page.removeView(v);load(path,next);});
            }
        });
    }
    void thumb(LinearLayout card,String url,boolean small){
        if(!url.startsWith("https://"))return;
        ImageView pic=new ImageView(this);pic.setScaleType(ImageView.ScaleType.CENTER_CROP);
        pic.setBackgroundColor(0xff191919);
        if(small){pic.setClipToOutline(true);GradientDrawable bg=new GradientDrawable();bg.setShape(GradientDrawable.OVAL);bg.setColor(0xff222222);pic.setBackground(bg);
            LinearLayout.LayoutParams lp=new LinearLayout.LayoutParams(dp(42),dp(42));lp.setMargins(dp(14),dp(8),0,dp(8));card.addView(pic,lp);}
        else card.addView(pic,-1,getResources().getDisplayMetrics().widthPixels*9/16);
        int g=generation;
        io.execute(()->{
            if(g!=generation)return;
            try{
                URLConnection c=new URL(url).openConnection();c.setConnectTimeout(6000);c.setReadTimeout(6000);
                try(InputStream input=c.getInputStream()){
                    Bitmap bitmap=BitmapFactory.decodeStream(input);
                    runOnUiThread(()->{if(g==generation)pic.setImageBitmap(bitmap);});
                }
            }catch(IOException ignored){}
        });
    }
    int offset(String url){
        Uri uri=Uri.parse(url);
        int start=VideoTime.parse(uri.getQueryParameter("t"));
        return start<0?VideoTime.parse(uri.getQueryParameter("start")):start;
    }
    void watch(String id,String title){watch(id,title,-1);}
    void watch(String id,String title,int start){
        if(!id.matches("[A-Za-z0-9_-]{11}"))return;
        go(()->{
            surface=new PlayerView(this);
            surface.setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING);
            surface.setFullscreenButtonClickListener(this::fullscreen);
            root.addView(surface,1,new LinearLayout.LayoutParams(-1,videoHeight()));
            resizeVideo(isInPictureInPictureMode());
            TextView heading=label(title,19,WHITE);
            heading.setTypeface(Typeface.DEFAULT_BOLD);
            panel=new NativePanel(this,id,title,start,heading);
            add(page,heading,-2);
            withPlayer(panel::connect);
            action("Поделиться с текущего момента",panel::share);
            action("Открыть в YouTube ↗",()->external("watch?v="+id));
            if(token!=null){
                request("videos?part=snippet&id="+id,null,r->{
                    JSONObject snippet=r.getJSONArray("items").getJSONObject(0).getJSONObject("snippet");
                    heading.setText(snippet.optString("title",title));
                    String channel=snippet.getString("channelId"),name=snippet.getString("channelTitle");
                    request("subscriptions?part=id&mine=true&forChannelId="+Uri.encode(channel),null,subs->{
                        JSONArray found=subs.getJSONArray("items");
                        if(found.length()==0)action("Подписаться · "+name,()->subscribe(channel,name));
                        else note("Вы подписаны · "+name);
                    });
                });
                TextView rating=button("Проверяем оценку…",()->{});
                rating.setEnabled(false);add(page,rating,-2);
                request("videos/getRating?id="+id,null,r->{
                    String value=r.getJSONArray("items").getJSONObject(0).getString("rating");
                    bindRating(rating,id,value);
                });
                action("Сохранить в плейлист",()->choosePlaylist(id,""));
            }
        });
    }
    void subscribe(String id,String name){
        new AlertDialog.Builder(this).setTitle("Подписаться на канал?").setMessage(name)
            .setNegativeButton("Отмена",null).setPositiveButton("Подписаться",(d,w)->{
                try{
                    JSONObject resource=new JSONObject().put("kind","youtube#channel").put("channelId",id);
                    String body=new JSONObject().put("snippet",new JSONObject().put("resourceId",resource)).toString();
                    request("subscriptions?part=snippet",body,r->{toast("Подписка добавлена");});
                }catch(JSONException e){toast("Не удалось добавить подписку");}
            }).show();
    }
    void bindRating(TextView button,String id,String value){
        boolean liked="like".equals(value);
        button.setText(liked?"Вам понравилось  ·  Снять лайк":"Нравится");
        button.setTextColor(liked?RED:WHITE);
        button.setEnabled(true);
        button.setOnClickListener(v->{
            String next=liked?"none":"like";
            button.setEnabled(false);
            request("videos/rate?id="+id+"&rating="+next,"",r->{
                bindRating(button,id,next);toast("Оценка обновлена в YouTube");
            });
        });
    }
    void choosePlaylist(String id,String cursor){
        request(Api.LISTS+(cursor.isEmpty()?"":"&pageToken="+Uri.encode(cursor)),null,r->{
            JSONArray items=r.getJSONArray("items");String next=r.optString("nextPageToken");
            ArrayList<String> names=new ArrayList<>();
            for(int i=0;i<items.length();i++)names.add(items.getJSONObject(i).getJSONObject("snippet").getString("title"));
            if(!next.isEmpty())names.add("Ещё…");
            if(names.isEmpty()){toast("Нет доступных плейлистов");return;}
            new AlertDialog.Builder(this).setTitle("Сохранить в").setItems(names.toArray(new String[0]),(d,n)->{
                if(n==items.length()){choosePlaylist(id,next);return;}
                String p=JSONObject.quote(items.optJSONObject(n).optString("id"));
                request("playlistItems?part=snippet","{\"snippet\":{\"playlistId\":"+p+",\"resourceId\":{\"kind\":\"youtube#video\",\"videoId\":\""+id+"\"}}}",v->toast("Видео сохранено"));
            }).show();
        });
    }
    @Override protected void onPause(){super.onPause();}
    @Override protected void onResume(){super.onResume();if(panel!=null)panel.resume();}
    @Override protected void onStop(){if(panel!=null)panel.stop();super.onStop();}
    @Override protected void onDestroy(){
        generation++;io.shutdownNow();closeVideo();
        if(local!=null)local.setPlayer(null);
        if(future!=null)MediaController.releaseFuture(future);super.onDestroy();
    }
}
