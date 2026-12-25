package dev.l9shz.yt;
public class StreamsTest {
 public static void main(String[] args)throws Exception{
    assert !Streams.ok(null);
    assert !Streams.ok("http://example.org");
    assert Streams.ok("https://example.org");
    try{Streams.load("invalid");throw new AssertionError();}
    catch(IllegalArgumentException expected){}
    if(args.length>0){
        Streams s=Streams.load(args[0]);
        assert !s.choices.isEmpty();
        for(Streams.Option o:s.choices){
            assert Streams.ok(o.video);
            if(o.audio!=null)assert Streams.ok(o.audio);
            System.out.println(o.label);
        }
    }
 }
}
