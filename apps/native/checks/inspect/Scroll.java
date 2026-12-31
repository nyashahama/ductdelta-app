package com.ductdelta.inspect;

import android.app.Activity;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.graphics.Rect;
import android.os.Bundle;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.ArrayDeque;

/** Scroll the synthetic visit without touching the screen or modifying DuctDelta. */
public final class Scroll extends Instrumentation {
    private static final String PHONE = "com.ductdelta.mobile.nativepreview";
    private String direction;

    @Override public void onCreate(Bundle args) {
        super.onCreate(args);
        direction = args.getString("direction", "");
        start();
    }

    @Override public void onStart() {
        Bundle out = new Bundle();
        try {
            UiAutomation service = getUiAutomation();
            service.waitForIdle(200, 5000);
            AccessibilityNodeInfo page = service.getRootInActiveWindow();
            if (page == null || !PHONE.contentEquals(page.getPackageName())) {
                out.putString("state", "wrong-window");
            } else {
                out.putString("state", scroll(page, out));
            }
            finish(Activity.RESULT_OK, out);
        } catch (Exception e) {
            out.putString("state", "exception-" + e.getClass().getSimpleName());
            finish(Activity.RESULT_CANCELED, out);
        }
    }

    private String scroll(AccessibilityNodeInfo root, Bundle out) {
        AccessibilityNodeInfo scroller = null;
        long area = 0;
        Rect frame = new Rect();
        ArrayDeque<AccessibilityNodeInfo> nodes = new ArrayDeque<>();
        nodes.add(root);
        while (!nodes.isEmpty()) {
            AccessibilityNodeInfo current = nodes.removeFirst();
            if (!PHONE.contentEquals(current.getPackageName())) continue;
            if (current.isVisibleToUser() && current.isEnabled() && current.isScrollable()
                    && !current.isEditable()) {
                current.getBoundsInScreen(frame);
                long size = (long)frame.height() * frame.width();
                if (size > area) {
                    area = size;
                    scroller = current;
                }
            }
            for (int i = 0; i < current.getChildCount(); i++) {
                AccessibilityNodeInfo child = current.getChild(i);
                if (child != null) nodes.add(child);
            }
        }
        if (scroller == null) return "no-scroll";
        scroller.getBoundsInScreen(frame);
        out.putString("window", frame.flattenToString());
        int action;
        if ("next".equals(direction)) action = AccessibilityNodeInfo.ACTION_SCROLL_FORWARD;
        else if ("previous".equals(direction)) action = AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD;
        else return "missing-direction";
        boolean offered = false;
        for (AccessibilityNodeInfo.AccessibilityAction option : scroller.getActionList()) {
            if (option.getId() == action) offered = true;
        }
        if (!offered) return "boundary";
        return scroller.performAction(action) ? "scrolled" : "declined";
    }
}
