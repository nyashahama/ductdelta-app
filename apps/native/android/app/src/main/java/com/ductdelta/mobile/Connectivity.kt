package com.ductdelta.mobile

import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.isActive

@Composable
internal fun Connectivity(model: FieldModel) {
    val workspace = model.workspace
    if (!model.signedIn || !workspace.signedIn || model.locked || workspace.updateRequired) return
    val manager = LocalContext.current.getSystemService(ConnectivityManager::class.java) ?: return
    val owner = LocalLifecycleOwner.current
    val epoch = workspace.epoch
    LaunchedEffect(workspace.offline) {
        if (workspace.offline) model.record = model.route.markSaved(model.record)
    }
    LaunchedEffect(owner, model, epoch) {
        owner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            val recovery = NetworkRecovery(epoch)
            fun recover() {
                val active =
                    isActive &&
                        owner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) &&
                        model.signedIn &&
                        workspace.signedIn &&
                        !model.locked &&
                        !workspace.updateRequired
                if (
                    recovery.take(
                        workspace.epoch.takeIf { active },
                        model.busy,
                        workspace.retryIn(),
                    ) && model.flush()
                )
                    model.perform { refresh() }
            }

            fun observe(online: Boolean) {
                if (!online && isActive && workspace.epoch == epoch) {
                    model.record = model.route.markSaved(model.record)
                }
                recovery.observe(online)
            }

            // No initial onLost is sent when the phone starts without a network.
            var current = manager.activeNetwork
            if (current == null) observe(false)
            val callback =
                object : ConnectivityManager.NetworkCallback() {
                    override fun onAvailable(network: Network) {
                        current = network
                    }

                    override fun onCapabilitiesChanged(
                        network: Network,
                        capabilities: NetworkCapabilities,
                    ) {
                        if (network != current) return
                        observe(
                            capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
                        )
                        recover()
                    }

                    override fun onLost(network: Network) {
                        if (network != current) return
                        current = null
                        observe(false)
                    }
                }
            try {
                manager.registerDefaultNetworkCallback(callback, Handler(Looper.getMainLooper()))
            } catch (_: RuntimeException) {
                // Callback quotas can be exhausted. The normal foreground timer still runs.
                return@repeatOnLifecycle
            }
            try {
                snapshotFlow { model.busy }.collect { busy -> if (!busy) recover() }
            } finally {
                manager.unregisterNetworkCallback(callback)
            }
        }
    }
}
