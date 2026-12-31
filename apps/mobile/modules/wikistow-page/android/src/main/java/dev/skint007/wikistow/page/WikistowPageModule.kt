// Runs a script in a web view's page while the app is in the background
// too (#1855), which React Native's own way can't: it sends a view its
// commands with the frames it draws, and draws none then. And for a file
// chosen for that page (#1891), what Expo's `File` doesn't do: says its
// name, and gives up the access to it that Expo's picker keeps for good.
// And a timer that runs in the background too (#1910), where React Native
// holds its own until the app is back.
package dev.skint007.wikistow.page

import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class WikistowPageModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("WikistowPage")

    // `view` is given by its React tag, which react-native-webview puts on
    // the frame it draws the web view in. Refused if no such view is there.
    // On the main thread, one after another in the order they were asked for.
    AsyncFunction("run") { view: View, script: String ->
      val page = view as? WebView ?: (view as? ViewGroup)?.getChildAt(0) as? WebView
      page?.evaluateJavascript(script, null)
      Unit
    }.runOnQueue(Queues.MAIN)

    // Answers once `ms` have passed, the app in front or not, for as long
    // as Android lets its process run.
    AsyncFunction("wait") { ms: Double, promise: Promise ->
      Handler(Looper.getMainLooper()).postDelayed({ promise.resolve(null) }, ms.toLong())
      Unit
    }

    // The name of a file from the system's picker, as the app it is from
    // says it; null if it says none.
    AsyncFunction("nameOf") { uri: Uri ->
      val resolver = appContext.reactContext?.contentResolver
      resolver?.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) cursor.getString(0) else null
      }
    }

    // The app may read (and write) the file at `uri` no more once it is
    // closed. Nothing to give up, as where none was kept, is no error.
    Function("letGo") { uri: Uri ->
      val resolver = appContext.reactContext?.contentResolver
      val held = resolver?.persistedUriPermissions?.find { it.uri == uri }
      if (held != null) {
        val read = if (held.isReadPermission) Intent.FLAG_GRANT_READ_URI_PERMISSION else 0
        val write = if (held.isWritePermission) Intent.FLAG_GRANT_WRITE_URI_PERMISSION else 0
        resolver.releasePersistableUriPermission(uri, read or write)
      }
    }
  }
}
