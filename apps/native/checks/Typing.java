package com.ductdelta.check.typing;

import android.app.Activity;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.KeyCharacterMap;
import android.view.KeyEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import java.io.InputStream;

/** On-device input timing for the disposable emulator's synthetic note editor. */
public final class Typing extends Instrumentation {
    private static final String PREVIEW = "com.ductdelta.mobile.nativepreview";
    private static final String PHRASE = "airflowtest";
    private boolean interrupt;

    @Override public void onCreate(Bundle options) {
        interrupt = "yes".equals(options.getString("interrupt"));
        start();
    }

    private void checkEditor(UiAutomation screen) {
        // The accessibility tree can be temporarily empty while instrumentation
        // takes over from the system UI test client. Do not touch the keyboard yet.
        long until = SystemClock.uptimeMillis() + 8000;
        String last = "No preview window";
        do {
            AccessibilityNodeInfo root = screen.getRootInActiveWindow();
            if (root != null && PREVIEW.equals(root.getPackageName())) {
                AccessibilityNodeInfo field = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
                if (field != null && field.isEditable() && field.getText() != null
                        && field.getText().toString().startsWith("Ventx")) return;
                last = "Expected the focused test note";
            } else {
                last = root == null ? "No active root" : "Active window was not the preview";
            }
            SystemClock.sleep(100);
        } while (SystemClock.uptimeMillis() < until);
        throw new AssertionError(last);
    }

    private void key(UiAutomation screen, int code, int action, long start) {
        KeyEvent event = new KeyEvent(start, SystemClock.uptimeMillis(), action, code, 0, 0,
            KeyCharacterMap.VIRTUAL_KEYBOARD, 0, KeyEvent.FLAG_FROM_SYSTEM, InputDevice.SOURCE_KEYBOARD);
        if (!screen.injectInputEvent(event, true)) throw new AssertionError("Missed key");
    }

    @Override public void onStart() {
        Bundle report = new Bundle();
        try {
            UiAutomation screen = getUiAutomation();
            checkEditor(screen);
            long began = SystemClock.uptimeMillis();
            long previous = began;
            long maximum = 0;
            for (int index = 0; index < 66; index++) {
                int code = KeyEvent.KEYCODE_A + (PHRASE.charAt(index % PHRASE.length()) - 'a');
                if (index != 0) {
                    long remaining = previous + 82L - SystemClock.uptimeMillis();
                    if (remaining > 0) SystemClock.sleep(remaining);
                }
                long now = SystemClock.uptimeMillis();
                maximum = Math.max(maximum, now - previous);
                previous = now;
                key(screen, code, KeyEvent.ACTION_DOWN, now);
                key(screen, code, KeyEvent.ACTION_UP, now);
            }
            if (interrupt) {
                // Stop only the disposable preview, with no lifecycle transition beforehand.
                try (InputStream output = new ParcelFileDescriptor.AutoCloseInputStream(
                        screen.executeShellCommand("am force-stop " + PREVIEW))) {
                    while (output.read() != -1) { }
                }
            }
            long tail = SystemClock.uptimeMillis() - previous;
            report.putString("metrics", (previous - began) + "/" + maximum + "/" + tail);
            finish(Activity.RESULT_OK, report);
        } catch (Throwable failure) {
            report.putString("problem", failure.toString());
            finish(Activity.RESULT_CANCELED, report);
        }
    }
}
