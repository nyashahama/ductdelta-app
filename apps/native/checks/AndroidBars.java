// Measure the Pixel 4 emulator's three-button bar on the original PNGs.
// Running the source with JDK 17 uses the same screenshots the reviewer sees.
import java.awt.image.BufferedImage;
import java.io.File;
import javax.imageio.ImageIO;

class AndroidBars {
    static double linear(int channel) {
        double value = (channel & 255) / 255.0;
        return value <= .04045 ? value / 12.92 : Math.pow((value + .055) / 1.055, 2.4);
    }

    static double luminance(int rgb) {
        return .2126 * linear(rgb >> 16) + .7152 * linear(rgb >> 8) + .0722 * linear(rgb);
    }

    static boolean readable(BufferedImage image, String name) {
        int width = image.getWidth();
        int height = image.getHeight();
        int barHeight = width / 10;
        double background = luminance(image.getRGB(4, height - barHeight / 2)) + .05;
        int[] visible = new int[3];
        // The bottom strip of these portrait captures contains only the system bar.
        // Measure each icon separately. Antialiased edge pixels may be fainter.
        for (int y = height - barHeight; y < height; y++) {
            for (int x = 0; x < width; x++) {
                double value = luminance(image.getRGB(x, y)) + .05;
                if (Math.max(value, background) / Math.min(value, background) >= 3) {
                    visible[x * 3 / width]++;
                }
            }
        }
        System.out.printf("%s  Back %d  Home %d  Recents %d%n",
                name, visible[0], visible[1], visible[2]);
        // A late switch to white icons can hide a dimmed system bar in a
        // still image. The day tour should keep both bar backgrounds light
        // throughout the dialog, even before Android updates the buttons.
        if (Integer.getInteger("android.api", 0) >= 35) {
            double status = luminance(image.getRGB(4, barHeight / 4));
            if (status < .9 || background - .05 < .9) {
                System.err.printf("%s  Dimmed system bar on the white workspace%n", name);
                return false;
            }
        }
        for (int count : visible) {
            if (count < width / 10) return false;
        }
        return true;
    }

    public static void main(String[] names) throws Exception {
        if (names.length == 0) throw new IllegalArgumentException("Supply portrait PNGs");
        boolean ok = true;
        for (String name : names) {
            File file = new File(name);
            ok &= readable(ImageIO.read(file), file.getName());
        }
        if (!ok) throw new AssertionError("Check system backgrounds and each navigation button's 3:1 contrast");
    }
}
