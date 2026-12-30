import java.awt.image.BufferedImage;
import java.io.File;
import javax.imageio.ImageIO;

class GestureBars {
    static boolean check(File file) throws Exception {
        BufferedImage image = ImageIO.read(file);
        int w = image.getWidth(), h = image.getHeight();
        // The leave-issue walkthrough sets 640 x 960 and 320 dpi to
        // exercise both ends of a scrollable dialog. The Pixel is 440 dpi.
        boolean small = file.getName().equals("94-issue-question.png") ||
                        file.getName().equals("95-issue-choices.png");
        if (small ? w != 640 || h != 960 : w != 1080 || h != 2280)
            throw new AssertionError("Wrong phone size for " + file.getName());
        double scale = small ? 320.0 / 440.0 : 1.0;
        int inset = (int) Math.round(200 * scale), half = (int) Math.round(125 * scale);
        int rows = 0;
        double best = 0;
        for (int y = h - (int) Math.round(67 * scale); y < h - (int) Math.round(7 * scale); y++) {
            int backdrop = image.getRGB(w/2 - inset, y), center = image.getRGB(w/2, y);
            if (backdrop != image.getRGB(w/2 + inset, y)) continue;
            boolean solid = true;
            for (int x = w/2 - half; x <= w/2 + half; x++) {
                if (image.getRGB(x, y) != center) {solid = false; break;}
            }
            double ink = AndroidBars.luminance(center) + .05;
            double back = AndroidBars.luminance(backdrop) + .05;
            double ratio = Math.max(ink,back) / Math.min(ink,back);
            if (solid && ratio >= 3) {rows++; best = Math.max(best,ratio);}
        }
        double status = AndroidBars.luminance(image.getRGB(4, w/40));
        double navigation = AndroidBars.luminance(image.getRGB(4, h-w/32));
        System.out.printf("Gesture %s status %.3f nav %.3f rows %d best %.2f%n",
            file.getName(), status, navigation, rows, best);
        return status >= .9 && navigation >= .9 && rows >= 5;
    }
    public static void main(String[] names) throws Exception {
        if (names.length != 11 && names.length != 14) throw new AssertionError("Missing captures");
        boolean ok=true;
        for (String name:names) ok &= check(new File(name));
        if (!ok) throw new AssertionError("Check system bars around the active dialog");
    }
}
