package app.clearframe.player

import android.net.Uri
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import androidx.appcompat.app.AppCompatActivity
import org.videolan.libvlc.LibVLC
import org.videolan.libvlc.Media
import org.videolan.libvlc.MediaPlayer
import org.videolan.libvlc.util.VLCVideoLayout

/**
 * Full native hardware + software video player powered by LibVLC.
 * Decodes Dolby AC-3, E-AC-3, DTS, TrueHD, HEVC, AV1, MKV, AVI, FLV, and TS natively.
 */
class NativePlayerActivity : AppCompatActivity() {

    companion object {
        const val EXTRA_URI = "extra_uri"
        const val EXTRA_TITLE = "extra_title"
        const val EXTRA_START_MS = "extra_start_ms"
        const val EXTRA_SPEED = "extra_speed"
    }

    private var libVlc: LibVLC? = null
    private var mediaPlayer: MediaPlayer? = null
    private var videoLayout: VLCVideoLayout? = null
    private var pfd: ParcelFileDescriptor? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        hideSystemUi()

        val root = FrameLayout(this)
        videoLayout = VLCVideoLayout(this)
        root.addView(
            videoLayout,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )
        setContentView(root)

        val uriString = intent.getStringExtra(EXTRA_URI) ?: run {
            finish()
            return
        }
        val startMs = intent.getLongExtra(EXTRA_START_MS, 0L)
        val speed = intent.getFloatExtra(EXTRA_SPEED, 1f).coerceIn(0.25f, 4f)

        val options = arrayListOf(
            "--aout=opensles",
            "--audio-time-stretch",
            "--avcodec-hw=any",
            "--file-caching=600",
            "--network-caching=1200"
        )

        libVlc = LibVLC(this, options)
        mediaPlayer = MediaPlayer(libVlc).apply {
            attachViews(videoLayout!!, null, false, false)
            videoScale = MediaPlayer.ScaleType.SURFACE_BEST_FIT
        }

        val uri = Uri.parse(uriString)
        val media = if (uri.scheme == "content") {
            pfd = contentResolver.openFileDescriptor(uri, "r")
            pfd?.let { Media(libVlc, it.fileDescriptor) } ?: Media(libVlc, uri)
        } else {
            Media(libVlc, uri)
        }

        media.setHWDecoderEnabled(true, false)
        media.addOption(":codec=mediacodec,avcodec,all")

        mediaPlayer?.media = media
        media.release()

        mediaPlayer?.play()
        if (speed != 1f) mediaPlayer?.rate = speed
        if (startMs > 1000L) mediaPlayer?.time = startMs
    }

    private fun hideSystemUi() {
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = (
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                or View.SYSTEM_UI_FLAG_FULLSCREEN
                or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
        )
    }

    override fun onPause() {
        super.onPause()
        mediaPlayer?.pause()
    }

    override fun onDestroy() {
        mediaPlayer?.stop()
        mediaPlayer?.detachViews()
        mediaPlayer?.release()
        libVlc?.release()
        try {
            pfd?.close()
        } catch (_: Exception) {
        }
        mediaPlayer = null
        libVlc = null
        pfd = null
        super.onDestroy()
    }
}
