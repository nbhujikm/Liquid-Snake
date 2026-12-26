package dev.l9shz.yt;

import java.net.HttpURLConnection;
import java.net.URI;
import java.util.Locale;

/** Runs beside an unmodified pilot. Never print an exception, a header, a URL or a media payload. */
public final class PilotProbe {
    private static boolean range(String track, String source, int part, boolean redirected) {
        int start = (part - 1) * 16384;
        int status = -1, count = -1;
        long declared = -1;
        HttpURLConnection connection = null;
        String result = "FAILED";
        try {
            URI uri = URI.create(source);
            if (!"https".equals(uri.getScheme()) || uri.getRawUserInfo() != null ||
                uri.getHost() == null || !uri.getHost().toLowerCase(Locale.ROOT).endsWith(".googlevideo.com") ||
                (uri.getPort() != -1 && uri.getPort() != 443)) throw new IllegalArgumentException();
            connection = (HttpURLConnection) uri.toURL().openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(14000);
            connection.setRequestProperty("Range","bytes=" + start + "-" + (start + 16383));
            connection.setRequestProperty("Accept-Encoding","identity");
            status = connection.getResponseCode();
            declared = connection.getHeaderFieldLong("Content-Length",-1);
            if (!redirected && (status == 301 || status == 302 || status == 307 || status == 308)) {
                String next = connection.getHeaderField("Location");
                if (next == null) throw new IllegalArgumentException();
                // Resolve once. The next call applies the same origin policy before opening a socket.
                URI target = uri.resolve(next);
                connection.disconnect();
                System.out.println("REDIRECT "+part+" "+status+" "+declared+" -1 OK");
                return range(track,target.toString(),part,true);
            }
            if (status == 206) {
                String range = connection.getHeaderField("Content-Range");
                if (range == null || !range.startsWith("bytes " + start + "-" + (start+16383) + "/"))
                    throw new IllegalStateException();
                try (var stream = connection.getInputStream()) {
                    count = 0;
                    byte[] block = new byte[4096];
                    while (count < 16384) {
                        int n = stream.read(block,0,Math.min(block.length,16384-count));
                        if (n < 0) break;
                        count += n;
                    }
                    if (count == 16384) result = "OK";
                }
            }
        } catch (Exception ignored) {
            result = "FAILED";
        } finally {
            if (connection != null) connection.disconnect();
        }
        System.out.println(track+" "+part+" "+status+" "+declared+" "+count+" "+result);
        return result.equals("OK");
    }

    private static void read(String track, String url) {
        if (range(track,url,1,false)) range(track,url,2,false);
    }

    public static void main(String[] args) {
        try {
            var streams = Streams.load(args[0]);
            var choice = streams.choices.stream().filter(o -> o.label.equals("720p")).findFirst()
                .orElseGet(() -> streams.choices.stream().filter(o -> !o.hls && o.label.matches("[0-9]+p"))
                    .findFirst().orElseThrow());
            System.out.println("FORMATS 0 -1 -1 -1 OK");
            read("VIDEO_RANGE",choice.video);
            if (choice.audio != null) read("AUDIO_RANGE",choice.audio);
        } catch (Exception ignored) {
            System.out.println("FORMATS 0 -1 -1 -1 FAILED");
        }
    }
}
