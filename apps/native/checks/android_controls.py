"""Keep walkthrough interactions inside the isolated native preview."""

package = "com.ductdelta.mobile.nativepreview"


def app_nodes(nodes):
    return [node for node in nodes if node.get("package") == package]


def decline_microphone(nodes):
    """Only the negative action on DuctDelta's recording prompt."""
    controllers = {"com.android.packageinstaller", "com.google.android.packageinstaller",
                   "com.android.permissioncontroller", "com.google.android.permissioncontroller"}
    controls = [n for n in nodes if n.get("package") in controllers]
    labels = " ".join(n.get("text", "") for n in controls).lower()
    if "ductdelta" not in labels or ("record audio" not in labels and "microphone" not in labels):
        return None
    return next((n for n in controls if n.get("resource-id", "").endswith(":id/permission_deny_button")
                 and n.get("enabled") != "false"), None)


def move_to_end(read, send, expected):
    """Wait for the tap to set the caret before sending End on an older emulator."""
    for _ in range(4):
        editor = read()
        if (editor.get("package") == package and editor.get("focused") == "true"
                and editor.get("text") == expected):
            send("input keyevent KEYCODE_MOVE_END")
            return
    raise AssertionError("Expected the same prefilled editor to have focus")
