// What another app shares to WikiStow (#1046): the text, link or images of
// an ACTION_SEND or ACTION_SEND_MULTIPLE, as the intent filters in
// app.config.js take them. Each share's files are copied into the app's own
// cache as soon as it comes, locked or not, while the sharing app still lets
// them be read; the app takes the shares in the order they came, and deletes
// the copies once saved or dropped.
package dev.skint007.wikistow.share

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Future

/** Larger than this, a file isn't taken: the most a page's file may be, less what sealing adds, as the editor takes them. */
private const val FILE_LIMIT = 25L * 1024 * 1024 - 40

/** Marks an intent this module took, so the activity's intent isn't taken again. */
private const val TAKEN = "dev.skint007.wikistow.share.TAKEN"

class WikistowShareModule : Module() {
  // One at a time, in order: a share's copies, then the next's, then any clear.
  private val reader: ExecutorService = Executors.newSingleThreadExecutor()

  // The shares not taken yet, in the order they came, each being read.
  private val pending = ArrayDeque<Future<Map<String, Any?>>>()

  override fun definition() = ModuleDefinition {
    Name("WikistowShare")
    Events("onShare")

    OnCreate {
      // Copies from before the app was last closed: nothing holds them now.
      reader.execute { clearDir() }
      appContext.currentActivity?.let(::receiveFrom)
    }

    // A share while the app runs (it is one task, `singleTask`): read at once, and said.
    OnNewIntent { intent ->
      if (receive(intent)) sendEvent("onShare", emptyMap<String, Any>())
    }

    // The activity may not be there yet when the module is made: its share
    // is taken when it comes to the front, before the vault is open.
    OnActivityEntersForeground { appContext.currentActivity?.let(::receiveFrom) }

    OnDestroy { reader.shutdown() }

    // The oldest share waiting, its files copied, or null; each taken once.
    AsyncFunction("take") {
      appContext.currentActivity?.let(::receiveFrom)
      val next = synchronized(pending) { pending.removeFirstOrNull() }
      next?.get()
    }

    // A file copied here, deleted once the app is done with it.
    Function("drop") { path: String ->
      val file = File(path)
      if (file.canonicalPath.startsWith(shareDir().canonicalPath + File.separator)) file.delete()
    }

    // Every share waiting and every copy, as on signing out.
    Function("clear") {
      // In one turn with receiving: a share after it is read after the
      // clear, and none before it is left with its copies gone.
      synchronized(pending) {
        pending.clear()
        reader.execute { clearDir() }
      }
    }
  }

  private fun isShare(intent: Intent) =
    (intent.action == Intent.ACTION_SEND || intent.action == Intent.ACTION_SEND_MULTIPLE) &&
      !intent.getBooleanExtra(TAKEN, false)

  private fun receiveFrom(activity: Activity) {
    activity.intent?.let(::receive)
  }

  /** Queues `intent`'s share to be read at once. False if it isn't one, or was taken already. */
  private fun receive(intent: Intent): Boolean =
    // One at a time, from the activity's thread and `take`'s: checked,
    // marked and queued together, so none is read twice.
    synchronized(pending) {
      if (!isShare(intent)) return@synchronized false
      val share = Intent(intent)
      // The same object may become the activity's intent: marked, it isn't read twice.
      intent.putExtra(TAKEN, true)
      pending.addLast(reader.submit<Map<String, Any?>> { read(share) })
      true
    }

  private fun shareDir(): File {
    val context = appContext.reactContext ?: throw IllegalStateException("No context")
    return File(context.cacheDir, "shared").apply { mkdirs() }
  }

  private fun clearDir() {
    try {
      shareDir().listFiles()?.forEach { it.delete() }
    } catch (_: Exception) {
    }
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
      var out: File? = null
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
        val file = File(dir, "${System.currentTimeMillis()}-$at-$safe")
        out = file
        var copied = 0L
        resolver.openInputStream(uri)?.use { input ->
          file.outputStream().use { output ->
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
        // Fewer bytes than the provider said, as a download that stopped: not the file.
        if (size >= 0 && copied < size) throw IllegalStateException("Cut short")
        files.add(mapOf("path" to file.absolutePath, "name" to name, "mediaType" to type, "size" to copied))
        out = null
      } catch (error: Exception) {
        refused += 1
      } finally {
        // A copy cut short, too large or unreadable partway, isn't left behind.
        out?.delete()
      }
    }
    return mapOf(
      // A CharSequence, which styled text from some apps is: read as plain text.
      "text" to intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString(),
      "subject" to intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.toString(),
      "files" to files,
      "refused" to refused,
    )
  }
}
