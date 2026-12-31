// Runs a script in a web view's page while the app is in the background
// too (#1855), which React Native's own way can't: it sends a view its
// commands with the frames it draws, and draws none then.
package dev.skint007.wikistow.page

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
  }
}
