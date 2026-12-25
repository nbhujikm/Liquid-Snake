package dev.l9shz.yt;

import java.io.*;
import java.util.*;
import java.net.*;
import java.util.zip.GZIPInputStream;
import org.schabi.newpipe.extractor.NewPipe;
import org.schabi.newpipe.extractor.ServiceList;
import org.schabi.newpipe.extractor.MediaFormat;
import org.schabi.newpipe.extractor.downloader.*;
import org.schabi.newpipe.extractor.stream.*;

final class Streams {
    static final class Transport extends Downloader {
        @Override public Response execute(Request request) throws IOException {
            URL url=new URL(request.url());
            if(!url.getProtocol().equals("https"))throw new IOException("HTTPS required");
            HttpURLConnection c=(HttpURLConnection)url.openConnection();
            try{
                c.setConnectTimeout(10000);c.setReadTimeout(14000);
                c.setRequestMethod(request.httpMethod());
                c.setRequestProperty("User-Agent","Mozilla/5.0 (Android 13; Mobile; rv:134.0) Gecko/134.0 Firefox/134.0");
                for(Map.Entry<String,List<String>> h:request.headers().entrySet()){
                    String name=h.getKey();
                    if(name.equalsIgnoreCase("Authorization")||name.equalsIgnoreCase("Cookie"))continue;
                    boolean first=true;
                    for(String v:h.getValue()){
                        if(first)c.setRequestProperty(name,v);else c.addRequestProperty(name,v);
                        first=false;
                    }
                }
                c.setRequestProperty("Accept-Encoding","gzip");
                byte[] body=request.dataToSend();
                if(body!=null){
                    c.setDoOutput(true);c.setFixedLengthStreamingMode(body.length);
                    try(OutputStream out=c.getOutputStream()){out.write(body);}
                }
                int code=c.getResponseCode();
                if(code==429)throw new IOException("HTTP 429");
                InputStream raw=code>=400?c.getErrorStream():c.getInputStream();
                StringBuilder data=new StringBuilder();
                if(raw!=null)try(Reader r=new InputStreamReader("gzip".equalsIgnoreCase(c.getContentEncoding())?
                   new GZIPInputStream(raw):raw,"UTF-8")){
                    char[] buf=new char[8192];
                    for(int n;(n=r.read(buf))!=-1;){
                        if(data.length()+n>16*1024*1024)throw new IOException("Response too large");
                        data.append(buf,0,n);
                    }
                }
                Map<String,List<String>> headers=new HashMap<>();
                for(Map.Entry<String,List<String>> e:c.getHeaderFields().entrySet())
                    if(e.getKey()!=null)headers.put(e.getKey(),e.getValue());
                return new Response(code,c.getResponseMessage(),headers,data.toString(),c.getURL().toString());
            }finally{c.disconnect();}
        }
    }
    static final class Option {
        final String label,video,audio;
        final boolean hls;
        Option(String label,String video,String audio,boolean hls){
            this.label=label;this.video=video;this.audio=audio;this.hls=hls;
        }
    }
    final List<Option> choices=new ArrayList<>();
    String title;
    static boolean ok(String url){return url!=null&&url.startsWith("https://");}
    static int score(AudioStream t){
        return (t.getAudioTrackType()==AudioTrackType.ORIGINAL?10000:0)
            +(t.getFormat()==MediaFormat.M4A?1000:0)+Math.min(500,t.getAverageBitrate());
    }
    static synchronized Streams load(String id)throws Exception{
        if(!id.matches("[A-Za-z0-9_-]{11}"))throw new IllegalArgumentException();
        if(NewPipe.getDownloader()==null)NewPipe.init(new Transport());
        StreamExtractor ex=ServiceList.YouTube.getStreamExtractor("https://www.youtube.com/watch?v="+id);
        ex.fetchPage();
        Streams result=new Streams();
        result.title=ex.getName();
        try{
            String hls=ex.getHlsUrl();
            if(ok(hls))result.choices.add(new Option("Авто",hls,null,true));
        }catch(Exception ignored){}
        if(ex.getStreamType()!=StreamType.LIVE_STREAM){
            AudioStream best=null;
            try{
                for(AudioStream t:ex.getAudioStreams())if(t.isUrl()&&ok(t.getContent())&&(best==null||score(t)>score(best)))best=t;
            }catch(Exception ignored){}
            TreeMap<Integer,Option> sorted=new TreeMap<>(Collections.reverseOrder());
            if(best!=null)try{
                for(VideoStream v:ex.getVideoOnlyStreams()){
                    int h=v.getHeight();
                    if(!v.isUrl()||!ok(v.getContent())||h<1||h>1080)continue;
                    if(!sorted.containsKey(h)||v.getFormat()==MediaFormat.MPEG_4)
                        sorted.put(h,new Option(h+"p",v.getContent(),best.getContent(),false));
                }
            }catch(Exception ignored){}
            try{
                for(VideoStream v:ex.getVideoStreams())if(v.isUrl()&&ok(v.getContent())&&v.getHeight()>0)
                    sorted.put(v.getHeight(),new Option(v.getHeight()+"p",v.getContent(),null,false));
            }catch(Exception ignored){}
            result.choices.addAll(sorted.values());
            if(best!=null)result.choices.add(new Option("Аудио",best.getContent(),null,false));
        }
        if(result.choices.isEmpty())throw new IOException("NoStreams");
        return result;
    }
}
