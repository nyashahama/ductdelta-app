"""Catch a sample data change before a long simulator walkthrough."""
import re
import unittest
from pathlib import Path
from xml.etree.ElementTree import fromstring

import fixture
from android_controls import app_nodes, package


class FieldSelectorTests(unittest.TestCase):
    def test_handoff_waits_for_system_clipboard_without_tapping_it(self):
        from android_controls import wait_for_clipboard
        app = f"  Window #4 Window{{a123 u0 {package}/com.ductdelta.mobile.MainActivity}}:"
        overlay = "  Window #1 Window{b456 u0 ClipboardOverlay}:"
        clear = app + "\n  mLastFocus=Window{b456 u0 ClipboardOverlay}"
        # The overlay can appear after the app has posted its own confirmation.
        frames = iter([app, overlay + "\n" + app, clear, clear])
        calls = []

        def shell(command):
            calls.append(command)
            if command == "getprop ro.build.version.sdk":
                return "35"
            self.assertEqual(command, "dumpsys window windows")
            return next(frames)

        wait_for_clipboard(shell, lambda _: None)
        self.assertEqual(calls.count("dumpsys window windows"), 4)
        for blocked in ["", overlay, overlay + "\n" + app, app.replace(package, "other.app")]:
            with self.subTest(blocked=blocked), self.assertRaisesRegex(AssertionError, "clipboard"):
                wait_for_clipboard(lambda cmd: "36" if cmd.startswith("getprop") else blocked, lambda _: None)
        wait_for_clipboard(lambda cmd: "26" if cmd.startswith("getprop") else self.fail(cmd), self.fail)

    def test_report_copy_needs_the_entire_button_before_capture(self):
        from android_controls import reveal_copy_action

        def frame(height):
            return [fromstring(f"""<node package="{package}" clickable="true" enabled="true"
                bounds="[105,{2148 - height}][975,2148]"><node text="{label}"/></node>""")]

        def shell(command, *args):
            if command == "wm density":
                return "Physical density: 320\nOverride density: 440"
            if command == "wm size":
                return "Physical size: 720x1280\nOverride size: 1080x2280"
            self.assertEqual(command, "input swipe")
            swipes.append(args)

        for label, dp, full, clipped in [
            ("Copy customer update", 60, 165, 82),
            ("Copy customer update", 60, 165, 87),
            ("Copy customer update", 60, 165, 164),
            ("Copy office notes", 50, 138, 137),
        ]:
            with self.subTest(label=label, clipped=clipped):
                swipes = []
                visible = frame(full)
                frames = iter([frame(clipped), visible])
                result = reveal_copy_action(lambda *a, **kw: next(frames), shell, label, dp)
                self.assertIs(result, visible)
                self.assertEqual(swipes, [(540, 1710, 540, 1140, 650)])
                swipes.clear()
                reveal_copy_action(lambda *a, **kw: visible, shell, label, dp)
                self.assertFalse(swipes)
                with self.assertRaisesRegex(AssertionError, label):
                    reveal_copy_action(lambda *a, **kw: frame(clipped), shell, label, dp)

    def test_issue_dialog_keeps_both_safe_choices_before_discard(self):
        from android_controls import issue_choices
        root = fromstring("<node/>")
        for i, name in enumerate(("Save for later", "Keep editing", "Discard changes")):
            y = 430 + 128 * i
            root.append(fromstring(f"""<node package="{package}" clickable="true" enabled="true"
                bounds="[78,{y}][562,{y + 96}]"><node text="{name}"/></node>"""))

        def ready():
            return issue_choices(root.iter("node"), 320)

        self.assertTrue(ready())
        for i, key, value in [(0, "bounds", "[78,436][562,526]"), (1, "enabled", "false"),
                              (1, "package", "launcher"), (2, "clickable", "false"),
                              (2, "bounds", "[78,0][562,128]"), (2, "bounds", "[78,630][562,752]")]:
            old = root[i].get(key)
            root[i].set(key, value)
            self.assertFalse(ready())
            root[i].set(key, old)
        root.remove(root[2])
        self.assertFalse(ready())

    def test_enlarged_photo_error_needs_a_readable_retry_label(self):
        from android_controls import photo_retry_fits
        root = fromstring(f"""<node>
            <node package="{package}" clickable="true" enabled="true" bounds="[822,92][1008,201]">
                <node package="{package}" text="Done" bounds="[846,108][984,185]"/>
            </node>
            <node package="{package}" clickable="true" enabled="true" bounds="[32,399][1008,526]">
                <node package="{package}" text="Try again" bounds="[396,423][644,502]"/>
            </node>
        </node>""")

        def fits():
            return photo_retry_fits(root.iter("node"), 320)

        self.assertTrue(fits())
        # On Android 11 the action remained tappable with just 2.5 dp of label.
        root[1].set("bounds", "[32,399][1008,495]")
        root[1][0].set("bounds", "[396,444][644,449]")
        self.assertFalse(fits())
        root[1].set("bounds", "[32,399][1008,526]")
        root[1][0].set("bounds", "[396,423][644,502]")
        # A cut across the bottom can leave most of the letters above it.
        root[1].set("bounds", "[32,399][1008,505]")
        self.assertFalse(fits())
        root[1].set("bounds", "[32,399][1008,526]")
        root[0].set("bounds", "[0,0][0,0]")
        self.assertFalse(fits())

    def test_sync_strip_is_one_tappable_button_including_both_lines(self):
        from android_controls import saved_sync_button
        root = fromstring(f"""<node>
            <node package="{package}" enabled="true" clickable="true" bounds="[0,256][1080,388]">
                <node package="{package}" text="Offline · 1 waiting"/>
                <node package="{package}" text="Saved visit · 08:05 CST"/>
            </node>
            <node package="{package}" text="Unrelated"/>
        </node>""")
        def button():
            return saved_sync_button(root.iter("node"), "Offline · 1 waiting", "Saved visit · 08:05 CST", 440)
        self.assertIs(button(), root[0])
        for field,wrong in [("package", "another.app"), ("clickable", "false"),
                            ("enabled", "false"), ("bounds", "[0,256][1080,320]")]:
            old = root[0].get(field)
            root[0].set(field, wrong)
            with self.assertRaises(AssertionError):
                button()
            root[0].set(field, old)
        root.append(root[0][1])
        root[0].remove(root[0][1])
        with self.assertRaises(AssertionError):
            button()

    def test_rotated_day_keeps_actions_and_the_work_list_in_separate_columns(self):
        from android_controls import day_rail
        root = fromstring(f"""<node>
            <node package="{package}" scrollable="true" bounds="[192,256][1040,496]"/>
            <node package="{package}" clickable="true" enabled="true" bounds="[212,508][1020,628]">
                <node text="Continue visit"/>
            </node></node>""")
        for index, label in enumerate(("Day", "Library", "Profile", "New job")):
            y = 56 + index * 144
            root.append(fromstring(f"""<node package="{package}" clickable="true" enabled="true"
                bounds="[12,{y}][178,{y+136}]"><node text="{label}"/></node>"""))
        root.append(fromstring(f"""<node package="{package}" text="Your day"
            bounds="[232,376][512,475]"/>"""))
        for x, label in [(616, "Choose job"), (904, "Open profile")]:
            root.append(fromstring(f"""<node package="{package}" clickable="true" enabled="true"
                bounds="[{x},378][{x+96},474]" content-desc="{label}"/>"""))
        # Compose exposes a selected Tab with no click action.
        root[2].set("clickable", "false")
        root[2].set("selected", "true")
        # A technician must see which site the pinned action will resume
        # before scrolling the list at 200% text.
        self.assertFalse(day_rail(list(root), 320))
        root.append(fromstring(f"""<node package="{package}" text="Civic Center"
            bounds="[306,72][612,153]"/>"""))
        self.assertTrue(day_rail(list(root), 320))
        # The previous, taller frame must not pass while wm size is settling.
        self.assertTrue(day_rail(list(root), 320, height=640))
        self.assertFalse(day_rail(list(root), 320, height=592))
        root[2].set("selected", "false")
        self.assertFalse(day_rail(list(root), 320))
        root[2].set("selected", "true")
        for i, wrong in [(0, "[192,256][1040,318]"), (1, "[212,430][1020,628]"),
                         (2, "[12,56][178,150]"), (3, "[210,200][370,336]"),
                         (4, "[12,180][178,320]"), (6, "[232,421][512,496]"),
                         (7, "[600,416][884,496]"), (8, "[904,422][1000,496]"),
                         (9, "[306,488][612,501]"), (9, "[306,72][612,76]")]:
            old = root[i].get("bounds")
            root[i].set("bounds", wrong)
            self.assertFalse(day_rail(list(root), 320))
            root[i].set("bounds", old)
        root[5].set("enabled", "false")
        self.assertFalse(day_rail(list(root), 320))

    def test_library_swipe_stays_inside_the_visible_list(self):
        from android_controls import library_swipe
        shortcut = {"text": "Continue visit", "bounds": "[32,564][608,850]"}
        search = {"scrollable": "true", "bounds": "[64,295][570,409]"}
        content = {"scrollable": "true", "bounds": "[0,256][640,551]"}
        self.assertIsNone(library_swipe([shortcut]))
        for bottom in [551, 850]:
            view = dict(content, bounds=f"[0,256][640,{bottom}]")
            x, start, end, space = library_swipe([search, view, shortcut])
            self.assertEqual(space, bottom - 256)
            self.assertEqual(x, 320)
            self.assertTrue(256 < end < start < bottom)
            self.assertGreater(start - end, (bottom - 256) // 3)
            self.assertLess(start - end, (bottom - 256) * 0.55)

    def test_return_to_saved_row_keeps_both_lines_clear_of_the_bars(self):
        from android_controls import restored_manual_row
        listing = {"scrollable": "true", "bounds": "[0,260][640,862]"}
        heading = {"text": "Fault codes", "bounds": "[64,480][534,564]"}
        page = {"text": "PAGE 4 · TEXT SAVED", "bounds": "[64,580][529,716]"}
        def visible(title=heading, status=page):
            return restored_manual_row([listing, title, status], "Fault codes", 4, True)
        self.assertTrue(visible())
        # A partly visible last line still exposes its complete text in the node.
        self.assertFalse(visible(status=dict(page, bounds="[64,761][529,862]")))
        self.assertFalse(visible(title=dict(heading, bounds="[64,260][534,316]")))
        self.assertFalse(visible(status=dict(page, bounds="[64,642][529,642]")))
        self.assertFalse(visible(status=dict(page, text="PAGE 3 · TEXT SAVED")))

    def test_saved_manual_heading_fits_one_line_above_its_page(self):
        from android_controls import saved_heading
        title = {"text": "Specifications", "bounds": "[64,340][534,424]"}
        page = {"text": "PAGE 3 · TEXT SAVED", "bounds": "[64,440][529,502]"}
        self.assertIs(saved_heading([title, page], "Specifications", 3, True), title)
        self.assertIsNone(saved_heading([title], "Specifications", 3, True))
        self.assertIsNone(saved_heading([page], "Specifications", 3, True))
        self.assertIsNone(saved_heading([title, page], "Specifications", 4, True))
        with self.assertRaisesRegex(AssertionError, "multiple lines"):
            saved_heading([dict(title, bounds="[64,268][534,424]"), page], "Specifications", 3, True)
        with self.assertRaisesRegex(AssertionError, "below"):
            saved_heading([title, dict(page, bounds="[64,300][529,355]")], "Specifications", 3, True)

    def test_first_dark_launch_waits_for_android_and_must_open_the_preview_once(self):
        from android_controls import start_after_theme_change
        activity = package + "/com.ductdelta.mobile.MainActivity"
        started = f"Starting: Intent {{ cmp={activity} }}\r\nStatus: ok\r\nActivity: {activity}\r\n"
        for result in (started, started.replace("ok", "timeout"), started.split("Activity:")[0],
                       started.replace("Activity: " + activity, "Activity: com.android.launcher3/.Launcher")):
            calls = []

            def run(*args):
                calls.append(args)
                return result if args[0].startswith("am start") else ""

            if result == started:
                start_after_theme_change(run)
            else:
                with self.assertRaises(AssertionError):
                    start_after_theme_change(run)
            self.assertEqual(calls, [
                ("am wait-for-broadcast-barrier --flush-broadcast-loopers --flush-application-threads",),
                ("am start -W -n", activity),
            ])

    def test_cold_launch_keeps_activity_and_interaction_times_separate(self):
        from android_controls import launch_timings
        old = "Starting: Intent\nStatus: ok\nThisTime: 870\nTotalTime: 995\nWaitTime: 1020\nComplete\n"
        current = "Status: ok\nLaunchState: COLD\nTotalTime: 1150\nWaitTime: 1192\nComplete\n"
        self.assertEqual(launch_timings(old, "ready-ms=1522\n"), (995, 1522))
        self.assertEqual(launch_timings(current, "ready-ms=1370\r\n"), (1150, 1370))
        for invalid in ("", "other-ms=15", "ready-ms=3\nready-ms=2", "ready-ms=-1"):
            with self.assertRaises(AssertionError):
                launch_timings(current, invalid)
        for invalid in ("", "Status: ok\nWaitTime: 995", current.replace("COLD", "WARM"),
                        current.replace("ok", "timeout")):
            with self.assertRaises(AssertionError):
                launch_timings(invalid, "ready-ms=1522")

    def test_emulator_launcher_and_keyboard_cannot_receive_field_input(self):
        tree = fromstring("""<hierarchy>
            <node package="com.android.launcher3" class="android.widget.EditText"/>
            <node package="com.android.inputmethod.latin" text="Send code"/>
            <node package="com.ductdelta.mobile" class="android.widget.EditText"/>
            <node class="android.widget.EditText"/>
            <node package="com.ductdelta.mobile.nativepreview" class="android.widget.EditText"/>
            <node package="com.ductdelta.mobile.nativepreview" text="Send code"/>
        </hierarchy>""")
        self.assertEqual(app_nodes(tree[:4]), [])
        self.assertEqual(app_nodes(tree), tree[4:])

    def after_end(self, events, index):
        # Each invocation models a new tap. A previous edit must not
        # supply an end position before this field gets its own End key.
        moved = False

        def shell(command):
            nonlocal moved
            if command == "dumpsys input_method":
                self.assertTrue(moved, "Read end position before sending End")
                return f"mCursorSelStart={index} mCursorSelEnd={index}"
            if command == "input keyevent KEYCODE_MOVE_END":
                moved = True
            events.append(command)
        return shell

    def test_end_waits_for_the_live_caret_before_the_first_suffix_character(self):
        from android_controls import move_to_end
        issue = "Freezer temperature rising"
        editor = {"package": package, "text": issue, "focused": "true"}
        replies = iter([(20, 20), (20, 26), (26, 26)])
        sent = []
        caret = 20

        def shell(command):
            nonlocal caret
            if command == "dumpsys input_method":
                start, caret = next(replies)
                return f"mCursorSelStart={start} mCursorSelEnd={caret}"
            sent.append(command)

        move_to_end(lambda: editor, shell, issue)
        edited = issue[:caret] + " fast" + issue[caret:]
        self.assertEqual(edited, issue + " fast")
        self.assertIsNone(next(replies, None))
        self.assertEqual(sent, ["input keyevent KEYCODE_MOVE_END"])

    def test_move_end_waits_for_the_prefilled_editor_to_receive_the_tap(self):
        from android_controls import move_to_end
        tree = fromstring("""<hierarchy>
            <node package="com.ductdelta.mobile.nativepreview" text="Reported" focused="false"/>
            <node package="com.ductdelta.mobile.nativepreview" text="Reported" focused="true"/>
        </hierarchy>""")
        events = []
        frames = iter([tree[0], tree[1], tree[1]])

        def read():
            events.append("read")
            return next(frames)

        move_to_end(read, self.after_end(events, 8), "Reported")
        self.assertEqual(events, ["read", "read", "input keyevent KEYCODE_MOVE_END", "read"])
        events.clear()
        for node, expected in [(tree[0], "Reported"), (tree[1], "Changed")]:
            with self.assertRaises(AssertionError):
                move_to_end(lambda: node, events.append, expected)
        self.assertEqual(events, [])

    def test_end_counts_android_selection_offsets(self):
        from android_controls import move_to_end
        field = {"package": package, "text": "24 °C 🧊", "focused": "true"}
        events = []
        move_to_end(lambda: field, self.after_end(events, 8), field["text"])
        self.assertEqual(events, ["input keyevent KEYCODE_MOVE_END"])

    def test_end_does_not_accept_a_stale_or_ambiguous_selection(self):
        from android_controls import move_to_end
        field = {"package": package, "text": "Vent", "focused": "true"}
        for selection in ("", "initialSelStart=4 initialSelEnd=4",
                          "mCursorSelStart=3 mCursorSelEnd=4",
                          "mCursorSelStart=4 mCursorSelEnd=4\nmCursorSelStart=0 mCursorSelEnd=0"):
            with self.subTest(selection=selection):
                events = []

                def shell(command):
                    if command == "dumpsys input_method":
                        return selection
                    events.append(command)

                with self.assertRaisesRegex(AssertionError, "caret"):
                    move_to_end(lambda: field, shell, "Vent")
                self.assertEqual(events, ["input keyevent KEYCODE_MOVE_END"])

    def test_end_rechecks_the_same_editor_after_the_key(self):
        from android_controls import move_to_end
        field = {"package": package, "text": "Vent", "focused": "true"}
        for changed in (dict(field, text="Cold"), dict(field, focused="false"), dict(field, package="other")):
            frames = iter([field, changed])
            events = []
            with self.assertRaisesRegex(AssertionError, "editor"):
                move_to_end(lambda: next(frames), events.append, "Vent")
            self.assertEqual(events, ["input keyevent KEYCODE_MOVE_END"])

    def test_job_and_diagnosis_keep_their_action_above_the_keyboard(self):
        from android_controls import keyboard_target

        def frame(action, words, bounds):
            return fromstring(f"""<hierarchy>
                <node package="{package}" text="{action}"/>
                <node package="{package}" class="android.widget.EditText" focused="true" text="{words}"/>
                <node package="{package}" clickable="true" enabled="true" bounds="{bounds}">
                    <node package="{package}" text="{action}"/>
                </node>
            </hierarchy>""")

        # These are the measured bounds before and after the Android 16 keyboard opens.
        for action, words in (("Create job", "Check fan coil"), ("Start diagnosis", "Freezer temperature rising")):
            with self.subTest(action=action):
                low = frame(action, words, "[33,1966][1047,2131]")
                high = frame(action, words, "[33,1186][1047,1351]")
                wrong = frame("Save edits", words, "[33,1186][1047,1351]")
                frames = iter([low, low, high, wrong, high, high])
                self.assertIs(keyboard_target(lambda: next(frames), action, words, 2280, 440), high[2])
                self.assertIsNone(next(frames, None))
                for stale in (low, wrong, frame(action, words[:-1], "[33,1186][1047,1351]")):
                    with self.assertRaisesRegex(AssertionError, action):
                        keyboard_target(lambda: stale, action, words, 2280, 440)

    def test_report_save_waits_for_the_keyboard_to_move_the_target(self):
        from android_controls import keyboard_target

        words = "Restricted airflow at filter Conflict"

        def frame(box, text=words):
            tree = fromstring(f"""<hierarchy>
                <node package="{package}" class="android.widget.EditText" focused="true" text="{text}"/>
                <node package="{package}" clickable="true" enabled="true" bounds="{box}">
                    <node package="{package}" text="Save edits"/>
                </node>
            </hierarchy>""")
            return list(tree.iter("node"))

        # Android 16 reported the IME before the footer moved up by 780 px.
        low = frame("[33,1966][1047,2131]")
        moving = frame("[33,1480][1047,1645]")
        settled = frame("[33,1186][1047,1351]")
        frames = iter([low, low, moving, settled, settled])
        target = keyboard_target(lambda: next(frames), "Save edits", words, 2280, 440)
        self.assertIs(target, settled[1])

        def blocked(nodes):
            with self.assertRaisesRegex(AssertionError, "Save edits"):
                keyboard_target(lambda: nodes, "Save edits", words, 2280, 440)
        blocked(low)
        blocked(frame("[33,1186][1047,1351]", "Restricted airflow at filter Conflict "))
        blocked(frame("[33,1186][1047,1190]"))
        for index, name, value in ((0,"focused","false"), (1,"enabled","false"),
                                   (1,"clickable","false"), (1,"package","keyboard")):
            nodes = frame("[33,1186][1047,1351]")
            nodes[index].set(name, value)
            blocked(nodes)

    def test_report_save_requires_two_consecutive_matching_positions(self):
        from android_controls import keyboard_target
        def frame(y):
            return fromstring(f"""<hierarchy>
                <node package="{package}" class="android.widget.EditText" focused="true" text="Cause"/>
                <node package="{package}" clickable="true" enabled="true" bounds="[24,{y}][616,{y+96}]">
                    <node package="{package}" content-desc="Save edits"/>
                </node>
            </hierarchy>""")
        first, second = frame(330), frame(334)
        nodes = iter([first, [], first, second, second])
        self.assertIs(keyboard_target(lambda: next(nodes), "Save edits", "Cause", 1136, 320), second[1])
        self.assertIsNone(next(nodes, None))

    def test_work_email_waits_for_home_before_typing_once(self):
        from android_controls import prepend_work_email
        address, prefix = "alex@example.test", "regional.service."
        editor = {"package": package, "focused": "true", "text": address}
        selections = iter([(len(address), len(address)), (0, len(address)), (0, 0)])
        actions = []
        ready = False

        def shell(command):
            nonlocal ready
            if command == "dumpsys input_method":
                start, end = next(selections)
                ready = start == end == 0
                return f"mCursorSelStart={start} mCursorSelEnd={end} mCursorCandStart=-1"
            actions.append(command)
            if command.startswith("input text "):
                editor["text"] = prefix + address if ready else address + prefix

        prepend_work_email(lambda: editor, shell, address, prefix)
        self.assertEqual(editor["text"], prefix + address)
        self.assertEqual(actions, ["input keyevent KEYCODE_MOVE_HOME", "input text " + prefix])

    def test_work_email_never_types_into_a_selection_or_unconfirmed_position(self):
        from android_controls import prepend_work_email
        address = "alex@example.test"
        editor = {"package": package, "focused": "true", "text": address}
        for caret in ("", "mCursorSelStart=17 mCursorSelEnd=17", "mCursorSelStart=0 mCursorSelEnd=17",
                      "mCursorSelStart=-1 mCursorSelEnd=-1", "initialSelStart=0 initialSelEnd=0"):
            with self.subTest(caret=caret):
                actions = []

                def shell(command):
                    if command == "dumpsys input_method":
                        return caret
                    actions.append(command)

                with self.assertRaisesRegex(AssertionError, "Work email.*caret"):
                    prepend_work_email(lambda: editor, shell, address, "a.")
                self.assertEqual(actions, ["input keyevent KEYCODE_MOVE_HOME"])

    @staticmethod
    def email_at_start(events):
        def shell(command):
            if command == "dumpsys input_method":
                return "mCursorSelStart=0 mCursorSelEnd=0"
            events.append(command)
        return shell

    def test_work_email_waits_for_the_entire_prefix_before_moving_the_caret(self):
        from android_controls import prepend_work_email
        address = "alex@example.test"
        prefix = "regional.service."
        initial = {"package": package, "focused": "true", "text": address}
        partial = dict(initial, text="regional." + address)
        final = dict(initial, text=prefix + address)
        frames = iter([initial, initial, initial, partial, final])
        events = []
        prepend_work_email(lambda: next(frames), self.email_at_start(events), address, prefix)
        self.assertEqual(events, ["input keyevent KEYCODE_MOVE_HOME", "input text " + prefix])
        self.assertIsNone(next(frames, None))

        for bad in (dict(final, focused="false"), dict(final, package="launcher"),
                    dict(initial, text=address + prefix), dict(initial, text=prefix + address[1:]),
                    dict(initial, text="region" + address)):
            with self.subTest(bad=bad):
                events = []
                frames = iter([initial, initial, partial, bad, final])
                with self.assertRaisesRegex(AssertionError, "Work email.*length="):
                    prepend_work_email(lambda: next(frames), self.email_at_start(events), address, prefix)
                self.assertEqual(events.count("input text " + prefix), 1)
                self.assertIs(next(frames), final)

    def test_work_email_does_not_type_after_a_focus_or_value_change_during_home(self):
        from android_controls import prepend_work_email
        address = "alex@example.test"
        editor = {"package": package, "focused": "true", "text": address}
        for changed in (dict(editor, focused="false"), dict(editor, text="new"), dict(editor, package="launcher")):
            frames = iter([editor, changed])
            events = []
            with self.assertRaisesRegex(AssertionError, "Work email changed"):
                prepend_work_email(lambda: next(frames), self.email_at_start(events), address, "a.")
            self.assertEqual(events, ["input keyevent KEYCODE_MOVE_HOME"])

    def test_work_email_does_not_retype_or_accept_a_stalled_edit(self):
        from android_controls import prepend_work_email
        address = "alex@example.test"
        field = {"package": package, "focused": "true", "text": address}
        for start in (dict(field, focused="false"), dict(field, package="keyboard"),
                      dict(field, text="wrong"), field):
            events = []
            with self.assertRaisesRegex(AssertionError, "Work email"):
                prepend_work_email(lambda: start, self.email_at_start(events), address, "a.")
            self.assertEqual(events.count("input text a."), int(start == field))

    def test_report_edit_checks_the_caret_and_exact_value_before_saving(self):
        from android_controls import append_report_cause
        def field(text, focused="true"):
            return {"package": "com.ductdelta.mobile.nativepreview", "focused": focused, "text": text}

        first = "Restricted airflow"
        events = []
        frames = iter([field(first, "false"), field(first), field(first), field(first + " at filter")])
        append_report_cause(lambda: next(frames), self.after_end(events, len(first)), first, "at filter")
        self.assertEqual(events, ["input keyevent KEYCODE_MOVE_END", "input text %sat%sfilter"])

        frames = iter([field(first), field(first), field("Restricted a at filterirflow")])
        with self.assertRaisesRegex(AssertionError, "Confirmed cause"):
            append_report_cause(lambda: next(frames), self.after_end(events, len(first)), first, "at filter")

    def test_second_report_edit_can_arrive_in_several_snapshots_after_one_input(self):
        from android_controls import append_report_cause
        prior = "Restricted airflow at filter"
        values = iter([prior, prior, prior, prior + " Con", prior + " Conflict"])
        events = []

        def read():
            return {"package": package, "focused": "true", "text": next(values)}

        append_report_cause(read, self.after_end(events, len(prior)), prior, "Conflict")
        self.assertEqual(events, ["input keyevent KEYCODE_MOVE_END", "input text %sConflict"])
        self.assertIsNone(next(values, None))

    def test_report_edit_rejects_lost_focus_or_incomplete_or_rearranged_text(self):
        from android_controls import append_report_cause
        prior = "Restricted airflow at filter"
        initial = {"package": package, "focused": "true", "text": prior}
        done = dict(initial, text=prior + " Conflict")
        for final in (dict(done, focused="false"), dict(done, package="keyboard"),
                      dict(initial, text=prior + " Con"), dict(done, text="Restricted Conflict airflow at filter"),
                      dict(done, text=prior + " Conflict "), initial):
            with self.subTest(final=final):
                events = []
                frames = iter([initial, initial, final, final, final])
                with self.assertRaisesRegex(AssertionError, "Confirmed cause.*focused=.*length="):
                    append_report_cause(lambda: next(frames), self.after_end(events, len(prior)), prior, "Conflict")
                self.assertEqual(events, ["input keyevent KEYCODE_MOVE_END", "input text %sConflict"])
                if final["text"] not in (prior, prior + " Con"):
                    self.assertIsNotNone(next(frames, None))

    def test_microphone_prompt_only_offers_the_system_denial(self):
        from android_controls import decline_microphone
        tree = fromstring("""<hierarchy>
            <node package="com.ductdelta.mobile.nativepreview" text="Record symptom"/>
            <node package="com.android.launcher3" resource-id="com.android.launcher3:id/permission_deny_button"/>
            <node package="com.android.permissioncontroller" text="Allow Other to record audio?"/>
            <node package="com.android.permissioncontroller"
                  resource-id="com.android.permissioncontroller:id/permission_allow_foreground_only_button"/>
            <node package="com.android.permissioncontroller"
                  resource-id="com.android.permissioncontroller:id/permission_deny_button"/>
        </hierarchy>""")
        self.assertIsNone(decline_microphone(tree))
        tree[2].set("text", "Allow DuctDelta to take pictures?")
        self.assertIsNone(decline_microphone(tree))
        tree[2].set("text", "Allow DuctDelta to record audio?")
        self.assertIsNone(decline_microphone(tree[:4]))
        self.assertIs(decline_microphone(tree), tree[4])
        for node in tree[2:]:
            node.set("package", "com.android.packageinstaller")
            node.set("resource-id", node.get("resource-id", "").replace("permissioncontroller", "packageinstaller"))
        self.assertIs(decline_microphone(tree), tree[4])

    def test_each_ios_work_order_target_is_present_in_the_sample_data(self):
        source = Path(__file__).resolve().parents[1] / "ios/UITests/FieldUITests.swift"
        targets = set(re.findall(r'"((?:job|match)-[a-z0-9-]+)"', source.read_text()))
        self.assertEqual(targets, {
            "job-" + fixture.JOB, "match-" + fixture.WORK_IDS[0], "match-" + fixture.PRIOR,
        })
