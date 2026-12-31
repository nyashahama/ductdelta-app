package com.ductdelta.inspect;

import android.app.Activity;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.graphics.Rect;
import android.os.Bundle;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.ArrayDeque;

/** Exercise accessibility focus and Show on screen on the independent test APK. */
public final class Scroll extends Instrumentation {
    private static final String PHONE = "com.ductdelta.mobile.nativepreview";
    private Rect target;

    @Override public void onCreate(Bundle args) {
        super.onCreate(args);
        String[] raw = args.getString("target", "").split(",");
        if (raw.length == 4) target = new Rect(Integer.parseInt(raw[0]), Integer.parseInt(raw[1]),
                Integer.parseInt(raw[2]), Integer.parseInt(raw[3]));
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
            } else if (target == null || target.isEmpty()) {
                out.putString("state", "empty");
            } else {
                out.putString("state", reveal(service, page, out));
            }
            finish(Activity.RESULT_OK, out);
        } catch (Exception e) {
            out.putString("state", "exception-" + e.getClass().getSimpleName());
            finish(Activity.RESULT_CANCELED, out);
        }
    }

    private String reveal(UiAutomation service, AccessibilityNodeInfo root, Bundle out) throws Exception {
        Rect frame = new Rect();
        AccessibilityNodeInfo selected = null;
        double best = 0;
        ArrayDeque<AccessibilityNodeInfo> nodes = new ArrayDeque<>();
        nodes.add(root);
        while (!nodes.isEmpty()) {
            AccessibilityNodeInfo current = nodes.removeFirst();
            if (!PHONE.contentEquals(current.getPackageName())) continue;
            if (current.isEnabled() && (current.isClickable() || current.isLongClickable())) {
                current.getBoundsInScreen(frame);
                Rect part = new Rect(frame);
                if (part.intersect(target)) {
                    double coverage = (double)part.height() * part.width() / target.height() / target.width();
                    double similarity = (double)part.height() * part.width() / frame.height() / frame.width();
                    double score = coverage + similarity;
                    if (coverage >= 0.9 && score > best) {
                        selected = current;
                        best = score;
                    }
                }
            }
            for (int i = 0; i < current.getChildCount(); i++) {
                AccessibilityNodeInfo child = current.getChild(i);
                if (child != null) nodes.add(child);
            }
        }
        if (selected == null) return "no-target";
        selected.getBoundsInScreen(frame);
        out.putString("before", frame.flattenToString());
        int show = AccessibilityNodeInfo.AccessibilityAction.ACTION_SHOW_ON_SCREEN.getId();
        boolean offered = false;
        for (AccessibilityNodeInfo.AccessibilityAction action : selected.getActionList()) {
            if (action.getId() == show) offered = true;
        }
        boolean focused = selected.performAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS);
        out.putString("focused", Boolean.toString(focused));
        boolean revealed = offered && selected.performAction(show);
        Thread.sleep(850);
        service.waitForIdle(150, 4000);
        if (selected.refresh()) {
            selected.getBoundsInScreen(frame);
            out.putString("after", frame.flattenToString());
        }
        if (focused) selected.performAction(AccessibilityNodeInfo.ACTION_CLEAR_ACCESSIBILITY_FOCUS);
        if (!offered) return "not-offered";
        return revealed ? "shown" : "declined";
    }
}
