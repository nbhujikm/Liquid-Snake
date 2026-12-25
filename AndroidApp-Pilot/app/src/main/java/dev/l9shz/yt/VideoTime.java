package dev.l9shz.yt;
import java.util.Locale;
import java.util.regex.*;
final class VideoTime {
    static int startAt(int explicit,int saved){return explicit>=0?explicit:Math.max(0,saved);}
    static int parse(String value){
        if(value==null||value.isEmpty())return -1;
        if(value.matches("[0-9]{1,7}"))return Integer.parseInt(value);
        Matcher m=Pattern.compile("(?:(\\d{1,3})h)?(?:(\\d{1,4})m)?(?:(\\d{1,6})s)?").matcher(value);
        if(!m.matches())return -1;
        int t=0;
        for(int i=1;i<=3;i++)t=t*60+(m.group(i)==null?0:Integer.parseInt(m.group(i)));
        return t;
    }
    static String clock(int time){
        int n=Math.max(0,time);
        return n>=3600?String.format(Locale.ROOT,"%d:%02d:%02d",n/3600,n/60%60,n%60)
            :String.format(Locale.ROOT,"%d:%02d",n/60,n%60);
    }
    static int bookmark(int state,int position,int duration){
        if(state==0)return 0;
        if((state!=1&&state!=2)||duration<=0)return -1;
        return position<5||position>=duration-5?0:position;
    }
}
