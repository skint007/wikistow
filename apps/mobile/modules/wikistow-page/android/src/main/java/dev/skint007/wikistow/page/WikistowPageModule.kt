// Runs a script in a web view's page while the app is in the background
// too (#1855), which React Native's own way can't: it sends a view its
// commands with the frames it draws, and draws none then. And says what a
// file chosen for that page is called (#1891), which Expo's `File` doesn't.
package dev.skint007.wikistow.page

import android.net.Uri
import android.provider.OpenableColumns
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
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

    // The name of a file from the system's picker, as the app it is from
    // says it; null if it says none.
    AsyncFunction("nameOf") { uri: Uri ->
      val resolver = appContext.reactContext?.contentResolver
      resolver?.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) cursor.getString(0) else null
      }
    }
  }
}
