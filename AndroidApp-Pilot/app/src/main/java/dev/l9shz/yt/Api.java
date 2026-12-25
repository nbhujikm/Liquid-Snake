package dev.l9shz.yt;

import java.net.*;
import java.io.*;
import org.json.*;
import android.net.Uri;
import java.util.*;

final class Api {
    static JSONObject call(String token,String path,String body) throws Exception {
        HttpURLConnection c=(HttpURLConnection)new URL("https://www.googleapis.com/youtube/v3/"+path).openConnection();
        c.setConnectTimeout(12000);
        c.setReadTimeout(18000);
        c.setInstanceFollowRedirects(false);
        c.setRequestProperty("Authorization","Bearer "+token);
        try {
            if(body!=null){
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type","application/json");
                try(OutputStream o=c.getOutputStream()){o.write(body.getBytes("UTF-8"));}
            }
            int code=c.getResponseCode();
            if(code==204)return new JSONObject();
            if(code>=300){
                String detail="";
                if(code!=401)try(BufferedReader in=new BufferedReader(new InputStreamReader(c.getErrorStream(),"UTF-8"))){
                    StringBuilder data=new StringBuilder();
                    for(String line;(line=in.readLine())!=null;)data.append(line);
                    String reason=new JSONObject(data.toString()).getJSONObject("error")
                        .getJSONArray("errors").getJSONObject(0).getString("reason");
                    detail=" · "+switch(reason){
                        case "accessNotConfigured","serviceDisabled" -> "Включите YouTube Data API v3 в Google Cloud";
                        case "quotaExceeded","dailyLimitExceeded" -> "Исчерпана дневная квота YouTube";
                        case "insufficientPermissions" -> "Не хватает разрешений Google";
                        case "subscriptionDuplicate" -> "Подписка уже есть";
                        case "playlistNotFound" -> "Плейлист недоступен";
                        default -> reason.matches("[a-zA-Z0-9_]{1,60}")?reason:"Ошибка запроса";
                    };
                }catch(Exception ignored){}
                throw new IOException("YouTube API · "+code+detail);
            }
            try(BufferedReader r=new BufferedReader(new InputStreamReader(c.getInputStream(),"UTF-8"))){
                StringBuilder s=new StringBuilder();
                for(String l;(l=r.readLine())!=null;)s.append(l);
                return new JSONObject(s.toString());
            }
        }finally{c.disconnect();}
    }
    static String id(String url){
        Uri u=Uri.parse(url.trim());
        String host=u.getHost();
        if(host==null)return null;
        String id=null;
        if(host.equals("youtu.be"))id=u.getLastPathSegment();
        else if(host.equals("youtube.com")||host.endsWith(".youtube.com")){
            if("/watch".equals(u.getPath()))id=u.getQueryParameter("v");
            else if(u.getPath()!=null && u.getPath().matches("/(embed|live)/.*"))id=u.getLastPathSegment();
        }
        return id!=null&&id.matches("[A-Za-z0-9_-]{11}")?id:null;
    }
    static final String PLAYLIST="playlistItems?part=snippet&maxResults=25&playlistId=";
    static final String SUBS="subscriptions?mine=true&part=snippet&maxResults=50&order=alphabetical";
    static final String LISTS="playlists?mine=true&part=snippet&maxResults=50";
    static final String LIKES="videos?part=snippet&myRating=like&maxResults=50";
    static final String TOP="videos?part=snippet&chart=mostPopular&maxResults=25";
    static final String SEARCH="search?part=snippet&type=video&videoEmbeddable=true&maxResults=20&q=";
}
