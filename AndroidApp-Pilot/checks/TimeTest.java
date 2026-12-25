package dev.l9shz.yt;
public class TimeTest {
    public static void main(String[] args) {
        assert VideoTime.parse("1h2m3s")==3723;
        assert VideoTime.parse("91")==91;
        assert VideoTime.parse("1m25s")==85;
        assert VideoTime.parse("-4")==-1;
        assert VideoTime.parse(null)==-1;
        assert VideoTime.parse("99999999999999")==-1;
        assert VideoTime.clock(3723).equals("1:02:03");
        assert VideoTime.clock(54).equals("0:54");
        assert VideoTime.startAt(0,40)==0;
        assert VideoTime.startAt(5,40)==5;
        assert VideoTime.startAt(-1,40)==40;
        assert VideoTime.bookmark(0,90,90)==0;
        assert VideoTime.bookmark(2,89,90)==0;
        assert VideoTime.bookmark(1,45,90)==45;
        assert VideoTime.bookmark(-1,0,90)==-1;
        System.out.println("15 time checks OK");
    }
}
