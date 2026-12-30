import java.io.File;
import java.awt.image.BufferedImage;
import javax.imageio.ImageIO;

/** Check both rounded edges. A node's text may be exposed below the viewport. */
final class VoiceWarning {
    static int span(BufferedImage image, int y) {
        return span(image, y, 0xfff3cd);
    }
    static int span(BufferedImage image, int y, int color) {
        int left = image.getWidth(), right = -1;
        for (int x = 0; x < image.getWidth(); x++) {
            if ((image.getRGB(x, y) & 0xffffff) == color) {
                left = Math.min(left, x);
                right = Math.max(right, x);
            }
        }
        return right - left + 1;
    }
    public static void main(String[] args) throws Exception {
        if (args.length == 0) throw new AssertionError("Expected captured warnings");
        for (String path : args) {
            var image = ImageIO.read(new File(path));
            int top = -1, bottom = -1, max = 0;
            for (int y = 0; y < image.getHeight(); y++) {
                int width = span(image, y);
                if (width < image.getWidth() / 2) continue;
                if (top == -1) top = y;
                bottom = y;
                max = Math.max(max, width);
            }
            if (top == -1) throw new AssertionError("Warning missing " + path);
            int first = span(image, top), last = span(image, bottom);
            System.out.println("Voice warning " + path + " rows " + top + ".." + bottom
                + " height " + (bottom - top + 1) + " widths " + first + " " + max + " " + last);
            if (Math.min(max - first, max - last) < 32 || Math.abs(first - last) > 20)
                throw new AssertionError("Warning cut off " + path);
            int lastY = top - 1;
            while (lastY >= 0 && span(image, lastY, 0xe7eeff) < max / 2) lastY--;
            if (lastY < 0 || top - lastY > 75)
                throw new AssertionError("Record button missing " + path);
            int firstY = lastY;
            while (firstY > 0 && span(image, firstY - 1, 0xe7eeff) > max / 2) firstY--;
            int start = span(image, firstY, 0xe7eeff), end = span(image, lastY, 0xe7eeff);
            int height = lastY - firstY + 1;
            System.out.println("Record button " + path + " rows " + firstY + ".." + lastY
                + " height " + height + " caps " + start + " " + end);
            if (Math.min(max - start, max - end) < 32 || Math.abs(start - end) > 20
                    || height < (image.getWidth() == 640 ? 108 : 148))
                throw new AssertionError("Record button cut off " + path);
        }
    }
}
