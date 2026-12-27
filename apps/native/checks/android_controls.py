"""Keep walkthrough interactions inside the isolated native preview."""

package = "com.ductdelta.mobile.nativepreview"


def app_nodes(nodes):
    return [node for node in nodes if node.get("package") == package]
