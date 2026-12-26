# Building the MXHDR Player Native Android APK (Full Dolby AC-3 / E-AC-3 / DTS / TrueHD)

The React web app is already wired to talk directly to `window.ClearframeNative` whenever it runs inside an Android APK. Follow these steps on your computer to compile the APK with **LibVLC + MediaStore auto-scanning**:

## 1. Install Capacitor & Create Android Project
```bash
npm install
npm run build
npm install @capacitor/core @capacitor/cli @capacitor/android
npx cap add android
npx cap sync android
```

## 2. Add LibVLC (and optional Media3) to `android/app/build.gradle`
Inside `dependencies { ... }` add:
```gradle
implementation "org.videolan.android:libvlc-all:3.6.0"
// Optional if you also want ExoPlayer/Media3 alongside LibVLC:
implementation "androidx.media3:media3-exoplayer:1.4.1"
implementation "androidx.media3:media3-ui:1.4.1"
```

## 3. Copy the Native Bridge Files
Copy from `android-native/` into your Android project:
- `MainActivity.kt` -> `android/app/src/main/java/app/clearframe/player/MainActivity.kt`
- `ClearframeNativeBridge.kt` -> `android/app/src/main/java/app/clearframe/player/ClearframeNativeBridge.kt`
- `NativePlayerActivity.kt` -> `android/app/src/main/java/app/clearframe/player/NativePlayerActivity.kt`
- Merge permissions & `<activity android:name=".NativePlayerActivity" ... />` from `AndroidManifest.xml` into `android/app/src/main/AndroidManifest.xml`.

## 4. Build & Install the APK
Open `android/` in **Android Studio**, wait for Gradle sync, then choose **Build -> Build Bundle(s) / APK(s) -> Build APK(s)** (or run `./gradlew assembleDebug` inside `android/`).

Inside the APK:
- **Auto Folder Scan**: MXHDR Player requests `READ_MEDIA_VIDEO` once and lists all device video folders via `MediaStore` automatically (zero folder picker needed).
- **Dolby / DTS / TrueHD**: Unsupported browser codecs automatically offer/launch **LibVLC** with full hardware video decoding and software surround audio decoding.
