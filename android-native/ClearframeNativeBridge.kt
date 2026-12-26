package app.clearframe.player

import android.content.ContentUris
import android.content.Intent
import android.net.Uri
import android.provider.MediaStore
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONArray
import org.json.JSONObject

/**
 * Bridges Clearframe's React UI to native Android MediaStore scanning and LibVLC playback.
 * Exposes Dolby AC-3, E-AC-3, DTS, TrueHD, MKV, AVI, FLV, TS, and 4K HDR decoding.
 */
class ClearframeNativeBridge(
    private val activity: MainActivity,
    private val webView: WebView
) {
    @JavascriptInterface
    fun getCapabilities(): String {
        return JSONObject().apply {
            put("engineName", "LibVLC + Media3")
            put("dolbyAc3", true)
            put("dolbyEac3", true)
            put("dts", true)
            put("trueHd", true)
            put("autoScanStorage", true)
        }.toString()
    }

    @JavascriptInterface
    fun scanVideos(): String {
        if (!activity.hasVideoPermission()) return "[]"
        return queryDeviceVideosJson()
    }

    @JavascriptInterface
    fun requestAndScanVideos() {
        activity.runOnUiThread {
            if (activity.hasVideoPermission()) {
                deliverVideosToWeb()
            } else {
                activity.requestVideoPermission { granted ->
                    if (granted) deliverVideosToWeb()
                    else pushJsonCallback("[]")
                }
            }
        }
    }

    @JavascriptInterface
    fun playNative(uri: String, title: String, startMs: Long, playbackRate: Double): Boolean {
        return try {
            val intent = Intent(activity, NativePlayerActivity::class.java).apply {
                putExtra(NativePlayerActivity.EXTRA_URI, uri)
                putExtra(NativePlayerActivity.EXTRA_TITLE, title)
                putExtra(NativePlayerActivity.EXTRA_START_MS, startMs)
                putExtra(NativePlayerActivity.EXTRA_SPEED, playbackRate.toFloat())
            }
            activity.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    fun deliverVideosToWeb() {
        Thread {
            val json = queryDeviceVideosJson()
            pushJsonCallback(json)
        }.start()
    }

    private fun pushJsonCallback(json: String) {
        val escaped = JSONObject.quote(json)
        webView.post {
            webView.evaluateJavascript(
                "window.__clearframeOnNativeVideos && window.__clearframeOnNativeVideos($escaped);",
                null
            )
        }
    }

    private fun queryDeviceVideosJson(): String {
        val result = JSONArray()
        val projection = arrayOf(
            MediaStore.Video.Media._ID,
            MediaStore.Video.Media.DISPLAY_NAME,
            MediaStore.Video.Media.BUCKET_DISPLAY_NAME,
            MediaStore.Video.Media.MIME_TYPE,
            MediaStore.Video.Media.SIZE,
            MediaStore.Video.Media.DURATION,
            MediaStore.Video.Media.WIDTH,
            MediaStore.Video.Media.HEIGHT,
            MediaStore.Video.Media.DATE_MODIFIED
        )
        val sortOrder = "${MediaStore.Video.Media.DATE_MODIFIED} DESC"

        activity.contentResolver.query(
            MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
            projection,
            null,
            null,
            sortOrder
        )?.use { cursor ->
            val idCol = cursor.getColumnIndexOrThrow(MediaStore.Video.Media._ID)
            val nameCol = cursor.getColumnIndexOrThrow(MediaStore.Video.Media.DISPLAY_NAME)
            val bucketCol = cursor.getColumnIndexOrThrow(MediaStore.Video.Media.BUCKET_DISPLAY_NAME)
            val mimeCol = cursor.getColumnIndexOrThrow(MediaStore.Video.Media.MIME_TYPE)
            val sizeCol = cursor.getColumnIndexOrThrow(MediaStore.Video.Media.SIZE)
            val durCol = cursor.getColumnIndexOrThrow(MediaStore.Video.Media.DURATION)
            val wCol = cursor.getColumnIndexOrThrow(MediaStore.Video.Media.WIDTH)
            val hCol = cursor.getColumnIndexOrThrow(MediaStore.Video.Media.HEIGHT)
            val modCol = cursor.getColumnIndexOrThrow(MediaStore.Video.Media.DATE_MODIFIED)

            while (cursor.moveToNext()) {
                val id = cursor.getLong(idCol)
                val contentUri: Uri = ContentUris.withAppendedId(
                    MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
                    id
                )
                val item = JSONObject().apply {
                    put("id", "native-$id")
                    put("title", cursor.getString(nameCol) ?: "Video $id")
                    put("folder", cursor.getString(bucketCol) ?: "Videos")
                    put("uri", contentUri.toString())
                    put("mimeType", cursor.getString(mimeCol) ?: "video/*")
                    put("sizeBytes", cursor.getLong(sizeCol))
                    put("durationSec", cursor.getLong(durCol) / 1000.0)
                    put("width", cursor.getInt(wCol))
                    put("height", cursor.getInt(hCol))
                    put("dateModifiedMs", cursor.getLong(modCol) * 1000L)
                }
                result.put(item)
            }
        }

        return result.toString()
    }
}
