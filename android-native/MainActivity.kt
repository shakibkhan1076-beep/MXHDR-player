package app.clearframe.player

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import com.getcapacitor.BridgeActivity

/**
 * Capacitor MainActivity registering ClearframeNativeBridge on the WebView
 * so the web UI can auto-scan all device video folders and hand off Dolby/DTS
 * movies directly to NativePlayerActivity (LibVLC).
 */
class MainActivity : BridgeActivity() {

    private var permissionCallback: ((Boolean) -> Unit)? = null

    private val requestPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            permissionCallback?.invoke(granted)
            permissionCallback = null
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        bridge?.webView?.let { webView ->
            webView.addJavascriptInterface(ClearframeNativeBridge(this, webView), "ClearframeNative")
        }
    }

    fun hasVideoPermission(): Boolean {
        val perm = requiredVideoPermission()
        return ContextCompat.checkSelfPermission(this, perm) == PackageManager.PERMISSION_GRANTED
    }

    fun requestVideoPermission(callback: (Boolean) -> Unit) {
        val perm = requiredVideoPermission()
        if (ContextCompat.checkSelfPermission(this, perm) == PackageManager.PERMISSION_GRANTED) {
            callback(true)
            return
        }
        permissionCallback = callback
        requestPermissionLauncher.launch(perm)
    }

    private fun requiredVideoPermission(): String {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            Manifest.permission.READ_MEDIA_VIDEO
        } else {
            Manifest.permission.READ_EXTERNAL_STORAGE
        }
    }
}
