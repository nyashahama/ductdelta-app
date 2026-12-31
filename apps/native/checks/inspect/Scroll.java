package com.ductdelta.inspect;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.Activity;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.content.Context;
import android.graphics.Rect;
import android.os.Bundle;
import android.view.accessibility.AccessibilityManager;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.ArrayDeque;

/** Probe only the follow-up link in a synthetic Android visit. */
public final class Scroll extends Instrumentation {
    private static final String PHONE = "com.ductdelta.mobile.nativepreview";
    private static final String LABEL = "Plan a follow-up";

    @Override public void onCreate(Bundle args) {
        super.onCreate(args);
        start();
    }

    @Override public void onStart() {
        Bundle out = new Bundle();
        try {
            UiAutomation service = getUiAutomation();
            AccessibilityServiceInfo info = service.getServiceInfo();
            AccessibilityManager manager = (AccessibilityManager) getContext()
                    .getSystemService(Context.ACCESSIBILITY_SERVICE);
            int saved = info.flags;
            try {
                info.flags |= AccessibilityServiceInfo.FLAG_REQUEST_TOUCH_EXPLORATION_MODE;
                service.setServiceInfo(info);
                for (int i = 0; i < 15 && !manager.isTouchExplorationEnabled(); i++) {
                    Thread.sleep(100);
                }
                service.waitForIdle(200, 5000);
                out.putString("touch", Boolean.toString(manager.isTouchExplorationEnabled()));
                out.putString("capabilities", Integer.toString(info.getCapabilities()));
                out.putString("state", reveal(service, out));
            } finally {
                info.flags = saved;
                service.setServiceInfo(info);
            }
            finish(Activity.RESULT_OK, out);
        } catch (Exception e) {
            out.putString("state", "exception-" + e.getClass().getSimpleName());
            finish(Activity.RESULT_CANCELED, out);
        }
    }

    private String reveal(UiAutomation service, Bundle out) throws Exception {
        AccessibilityNodeInfo root = service.getRootInActiveWindow();
        if (root == null || !PHONE.contentEquals(root.getPackageName())) return "wrong-window";
        AccessibilityNodeInfo row = null;
        ArrayDeque<AccessibilityNodeInfo> nodes = new ArrayDeque<>();
        nodes.add(root);
        while (!nodes.isEmpty()) {
            AccessibilityNodeInfo node = nodes.removeFirst();
            if (!PHONE.contentEquals(node.getPackageName())) continue;
            if (LABEL.contentEquals(String.valueOf(node.getText())) ||
                    LABEL.contentEquals(String.valueOf(node.getContentDescription()))) {
                row = node;
                while (row != null && !row.isClickable()) row = row.getParent();
                break;
            }
            for (int i = 0; i < node.getChildCount(); i++) {
                AccessibilityNodeInfo child = node.getChild(i);
                if (child != null) nodes.add(child);
            }
        }
        if (row == null || !row.isEnabled() || !PHONE.contentEquals(row.getPackageName())) {
            return "missing";
        }
        Rect frame = new Rect();
        row.getBoundsInScreen(frame);
        out.putString("before", frame.flattenToString());
        boolean focused = row.performAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS);
        out.putString("focus", Boolean.toString(focused));
        Thread.sleep(750);
        service.waitForIdle(150, 4000);
        if (!row.refresh()) return "stale";
        out.putString("ownsFocus", Boolean.toString(row.isAccessibilityFocused()));
        row.getBoundsInScreen(frame);
        out.putString("after", frame.flattenToString());
        int show = AccessibilityNodeInfo.AccessibilityAction.ACTION_SHOW_ON_SCREEN.getId();
        boolean offered = false;
        for (AccessibilityNodeInfo.AccessibilityAction action : row.getActionList()) {
            if (action.getId() == show) offered = true;
        }
        out.putString("show", Boolean.toString(offered));
        if (offered) {
            out.putString("revealed", Boolean.toString(row.performAction(show)));
            Thread.sleep(700);
            service.waitForIdle(150, 4000);
            if (!row.refresh()) return "stale";
            row.getBoundsInScreen(frame);
            out.putString("afterShow",frame.flattenToString());
        }
        return row.performAction(AccessibilityNodeInfo.ACTION_CLICK) ? "opened" : "declined";
    }
}
