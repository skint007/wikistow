// What another app shares to WikiStow (#1046): the text, link or images of
// an ACTION_SEND or ACTION_SEND_MULTIPLE, as the intent filters in
// app.config.js take them. The files are copied into the app's own cache at
// once, so they are still there after the sharing app lets go of them; the
// app reads them from there, and deletes them once saved or dropped.
package dev.skint007.wikistow.share

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

/** Larger than this, a file isn't taken: the most a page's file may be, as the app uploads them. */
private const val FILE_LIMIT = 25L * 1024 * 1024

class WikistowShareModule : Module() {
  // A share the app hasn't taken yet: the one that opened it, or one since.
  private var pending: Intent? = null

  override fun definition() = ModuleDefinition {
    Name("WikistowShare")
    Events("onShare")

    OnCreate {
      appContext.currentActivity?.intent?.takeIf(::isShare)?.let { pending = it }
    }

    // A share while the app runs (it is one task, `singleTask`): said at once.
    OnNewIntent { intent ->
      if (isShare(intent)) {
        pending = intent
        sendEvent("onShare", emptyMap<String, Any>())
      }
    }

    // The share waiting, read and copied, or null; taken once.
    AsyncFunction("take") {
      val activity = appContext.currentActivity
      val intent = pending ?: activity?.intent?.takeIf(::isShare)
      pending = null
      // Not taken again when the activity is made afresh.
      if (activity != null && activity.intent != null && isShare(activity.intent)) {
        activity.intent = Intent(activity.intent).setAction(Intent.ACTION_MAIN)
      }
      intent?.let { read(it) }
    }

    // A file copied here, deleted once the app is done with it.
    Function("drop") { path: String ->
      val file = File(path)
      val cache = shareDir()
      if (file.canonicalPath.startsWith(cache.canonicalPath)) file.delete()
    }
  }

  private fun isShare(intent: Intent) =
    intent.action == Intent.ACTION_SEND || intent.action == Intent.ACTION_SEND_MULTIPLE

  private fun shareDir(): File {
    val context = appContext.reactContext ?: throw IllegalStateException("No context")
    return File(context.cacheDir, "shared").apply { mkdirs() }
  }

  private fun streams(intent: Intent): List<Uri> {
    @Suppress("DEPRECATION")
    return when {
      intent.action == Intent.ACTION_SEND_MULTIPLE ->
        if (Build.VERSION.SDK_INT >= 33) {
          intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java) ?: emptyList()
        } else {
          intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM) ?: emptyList()
        }
      Build.VERSION.SDK_INT >= 33 ->
        listOfNotNull(intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java))
      else -> listOfNotNull(intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))
    }
  }

  private fun read(intent: Intent): Map<String, Any?> {
    val context = appContext.reactContext ?: throw IllegalStateException("No context")
    val resolver = context.contentResolver
    val dir = shareDir()
    val files = mutableListOf<Map<String, Any>>()
    var refused = 0
    for ((at, uri) in streams(intent).withIndex()) {
      try {
        var name = "file"
        var size = -1L
        resolver.query(uri, null, null, null, null)?.use { cursor ->
          if (cursor.moveToFirst()) {
            val nameAt = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            val sizeAt = cursor.getColumnIndex(OpenableColumns.SIZE)
            if (nameAt >= 0) cursor.getString(nameAt)?.let { name = it }
            if (sizeAt >= 0 && !cursor.isNull(sizeAt)) size = cursor.getLong(sizeAt)
          }
        }
        if (size > FILE_LIMIT) {
          refused += 1
          continue
        }
        val type = resolver.getType(uri) ?: intent.type ?: "application/octet-stream"
        // Only the name's last part, kept to what a file name can hold here.
        val safe = name.substringAfterLast('/').replace(Regex("[^\\p{L}\\p{N}._ -]"), "_").take(80)
        val out = File(dir, "${System.currentTimeMillis()}-$at-$safe")
        var copied = 0L
        resolver.openInputStream(uri)?.use { input ->
          out.outputStream().use { output ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
              val read = input.read(buffer)
              if (read < 0) break
              copied += read
              if (copied > FILE_LIMIT) throw IllegalStateException("Too large")
              output.write(buffer, 0, read)
            }
          }
        } ?: throw IllegalStateException("Not readable")
        files.add(mapOf("path" to out.absolutePath, "name" to name, "mediaType" to type, "size" to copied))
      } catch (error: Exception) {
        refused += 1
      }
    }
    return mapOf(
      "text" to intent.getStringExtra(Intent.EXTRA_TEXT),
      "subject" to intent.getStringExtra(Intent.EXTRA_SUBJECT),
      "files" to files,
      "refused" to refused,
    )
  }
}
