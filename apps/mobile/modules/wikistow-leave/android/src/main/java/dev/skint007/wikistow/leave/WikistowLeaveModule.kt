// Tells the app when the person leaves it while one of its own pickers is
// up (#1378). Android's file and photo pickers are other apps' screens
// shown in the app's own task, so the app is in the background while one
// is open, and its AppState can't tell the picker from leaving. While the
// app watches (`watch`), and its own activity is in the background, this
// looks at the app's task every quarter second: the person going to
// another app, Home, Recents, a notification or the screen going off all
// hide the task, and it says "hidden". It says "long" once the app has been
// away that long: past Android's minute as the previous app, the app can
// be frozen and see nothing more. The screen going off and Android closing
// its system dialogs (Home, Recents) are said too, as they come.
package dev.skint007.wikistow.leave

import android.app.ActivityManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** How often the task is looked at while the app is away in a picker. */
private const val LOOK_MS = 250L

/** The longest the app may be away in a picker: under Android's minute as the previous app. */
private const val AWAY_MS = 45_000L

class WikistowLeaveModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private var receiver: BroadcastReceiver? = null

  // Pickers being watched, the task they show in, and when the app went away.
  private var watching = 0
  private var taskId: Int? = null
  private var awaySince: Long? = null
  private var said = false

  private val look = object : Runnable {
    override fun run() {
      val since = awaySince ?: return
      if (watching == 0 || said) return
      val hidden = !taskVisible()
      val long = android.os.SystemClock.elapsedRealtime() - since >= AWAY_MS
      if (hidden || long) {
        said = true
        sendEvent("onLeave", mapOf("reason" to if (hidden) "hidden" else "long"))
        return
      }
      main.postDelayed(this, LOOK_MS)
    }
  }

  override fun definition() = ModuleDefinition {
    Name("WikistowLeave")
    Events("onLeave")

    // Whether this phone can tell: a task says whether it is visible from Android 12L.
    Constant("canWatch") { Build.VERSION.SDK_INT >= Build.VERSION_CODES.S_V2 }

    // One of the app's own pickers opens (true) or settles (false).
    Function("watch") { on: Boolean ->
      main.post {
        if (on) {
          watching += 1
          if (watching == 1) {
            taskId = appContext.currentActivity?.taskId
            said = false
          }
        } else if (watching > 0) {
          watching -= 1
          if (watching == 0) {
            main.removeCallbacks(look)
            taskId = null
          }
        }
      }
    }

    OnActivityEntersBackground {
      main.post {
        awaySince = android.os.SystemClock.elapsedRealtime()
        if (watching > 0 && !said) {
          main.removeCallbacks(look)
          main.postDelayed(look, LOOK_MS)
        }
      }
    }

    OnActivityEntersForeground {
      main.post {
        awaySince = null
        main.removeCallbacks(look)
        // Back from the picker: a later stretch away is told afresh.
        said = false
      }
    }

    // Only while the app listens: the open vault's lock does.
    OnStartObserving("onLeave") { start() }
    OnStopObserving("onLeave") { stop() }
    OnDestroy {
      stop()
      main.removeCallbacks(look)
    }
  }

  private fun taskVisible(): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S_V2) return false
    val context = appContext.reactContext ?: return false
    val manager = context.getSystemService(ActivityManager::class.java) ?: return false
    val id = taskId ?: return false
    // A task gone, or one that can't be read, isn't visible.
    return runCatching {
      manager.appTasks.any { task -> task.taskInfo?.let { it.taskId == id && it.isVisible } == true }
    }.getOrDefault(false)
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
