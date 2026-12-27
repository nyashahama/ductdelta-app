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
