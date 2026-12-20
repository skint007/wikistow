// The phone's own signs that the person is leaving the app (#1378): the
// screen going off, and Home, Recents or the other system keys, which
// Android announces by closing its system dialogs. The app's AppState can't
// tell these apart from a picker the app opened itself, because Android's
// file and photo pickers are other apps' screens; this tells the app while
// such a picker is in front, so "Lock when you leave the app" still locks.
package dev.skint007.wikistow.leave

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class WikistowLeaveModule : Module() {
  private var receiver: BroadcastReceiver? = null

  override fun definition() = ModuleDefinition {
    Name("WikistowLeave")
    Events("onLeave")

    // Only while the app listens: the open vault's lock does.
    OnStartObserving("onLeave") { start() }
    OnStopObserving("onLeave") { stop() }
    OnDestroy { stop() }
  }

  private fun start() {
    if (receiver != null) return
    val context = appContext.reactContext?.applicationContext ?: return
    val next = object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) {
        val reason = when (intent.action) {
          Intent.ACTION_SCREEN_OFF -> "screenOff"
          // "homekey", "recentapps", "gestureNav" and the like; an
          // unnamed one counts as leaving too.
          Intent.ACTION_CLOSE_SYSTEM_DIALOGS -> intent.getStringExtra("reason") ?: "system"
          else -> return
        }
        sendEvent("onLeave", mapOf("reason" to reason))
      }
    }
    val filter = IntentFilter().apply {
      addAction(Intent.ACTION_SCREEN_OFF)
      addAction(Intent.ACTION_CLOSE_SYSTEM_DIALOGS)
    }
    // Both are the system's own broadcasts: nothing else may send them here.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      context.registerReceiver(next, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      @Suppress("UnspecifiedRegisterReceiverFlag")
      context.registerReceiver(next, filter)
    }
    receiver = next
  }

  private fun stop() {
    val current = receiver ?: return
    receiver = null
    runCatching { appContext.reactContext?.applicationContext?.unregisterReceiver(current) }
  }
}
