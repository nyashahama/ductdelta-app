#!/usr/bin/env bash
set -euo pipefail
test "${GITHUB_ACTIONS:-}" == true
echo "Preview apk"
sha256sum apps/native/android/app/build/outputs/apk/debug/app-debug.apk
echo "Android $(adb shell getprop ro.build.version.release) SDK $(adb shell getprop ro.build.version.sdk)"
echo "System image $(adb shell getprop ro.build.fingerprint)"
echo "Page size $(adb shell getconf PAGE_SIZE)"
if [[ $1 == large ]]; then
    test "$(adb shell getconf PAGE_SIZE | tr -d '\r')" = 16384
fi
# Check for a healthy system compositor before launching the preview.
adb logcat -b crash -d -t 80 | grep -E "Abort message|Cmdline" || true
adb shell df -h /data
adb shell cat /proc/meminfo |head -5 || true
adb shell wm size
adb shell wm density
adb shell cmd overlay list |grep 'navbar' || true
if [[ $1 == gesture ]]; then
    adb shell cmd overlay enable-exclusive --category com.android.internal.systemui.navbar.gestural
fi
if [[ $1 == large ]]; then
    adb shell cmd overlay enable-exclusive --category com.android.internal.systemui.navbar.threebutton
fi
adb shell am wait-for-broadcast-barrier --flush-broadcast-loopers --flush-application-threads
adb shell settings get secure navigation_mode
adb shell cmd package wait-for-handler --timeout 30000 || true
adb shell dumpsys activity activities | grep 'mResumedActivity'| head -1 || true
# Confirm the system's own capture path works before installing the app.
if ! adb exec-out screencap -p > "$RUNNER_TEMP/launcher.png" || ! file "$RUNNER_TEMP/launcher.png" | grep 'PNG image data'; then
    adb logcat -b crash -d -t 100 |grep -E "Cmdline|Abort message" || true
    exit 1
fi
echo "Initial keyboard"
adb shell settings get secure default_input_method
script=apps/native/checks/sign_in.sh
if [[ $1 == report ]]; then
    script=apps/native/checks/report_edit.sh
fi
if [[ $1 == audio ]]; then
    script=apps/native/checks/voice_pause.sh
fi
if [[ $1 == work ]]; then
    script=apps/native/checks/work_audience.sh
fi
if [[ $1 == gesture ]]; then
    test "$(adb shell settings get secure navigation_mode | tr -d '\r')" = 2
    script=apps/native/checks/gesture.sh
else
    test "$(adb shell settings get secure navigation_mode | tr -d '\r')" = 0
fi
if ! PYTHONUNBUFFERED=1 bash "$script"; then
    adb shell dumpsys input_method | grep -E 'mInputShown|mWindowVisible|mIsInputViewShown|mDecorViewVisible|mShowRequested=|mCursorSel' |head -12 || true
    adb logcat -b events -d -s am_proc_died am_crash am_kill wm_task_moved wm_finish_activity wm_stop_activity wm_on_stop_called wm_on_destroy_called wm_resume_activity wm_on_paused_called wm_pause_activity am_anr |grep -E 'ductdelta|inputmethod|wm_task' | tail -34 || true
    adb logcat -b main -d -s ImeTracker:I |grep ductdelta | tail -18 || true
    adb shell dumpsys activity exit-info com.ductdelta.mobile.nativepreview |head -30 || true
    adb shell dumpsys window |grep 'mCurrentFocus'|head -1 || true
    adb logcat -b crash -d -t 80 | grep -E "Abort message|Cmdline" || true
    exit 1
fi
