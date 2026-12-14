package com.zuna.school

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ContentUris
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.util.Base64
import android.widget.Toast
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale

class ZunaFilePickerModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext), ActivityEventListener {

    private var pickerPromise: Promise? = null
    private var pendingCompressAvatar: Boolean = false
    private val PICK_FILE_REQUEST_CODE = 41921

    private var mediaRecorder: MediaRecorder? = null
    private var recordingFile: File? = null
    private var recordingStartMs: Long = 0L

    private var mediaPlayer: MediaPlayer? = null
    private var activePlayingMsgId: String = ""

    init {
        reactContext.addActivityEventListener(this)
    }

    override fun getName(): String {
        return "ZunaFilePicker"
    }

    override fun invalidate() {
        releaseRecorder(deleteFile = true)
        releasePlayer()
        super.invalidate()
    }

    private fun emitAudioEvent(eventName: String, msgId: String) {
        try {
            if (!reactContext.hasActiveReactInstance()) return
            val map = Arguments.createMap().apply {
                putString("msgId", msgId)
            }
            reactContext.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(eventName, map)
        } catch (_: Exception) { }
    }

    @Synchronized
    private fun releaseRecorder(deleteFile: Boolean = false) {
        try {
            mediaRecorder?.apply {
                try { stop() } catch (_: Exception) { }
                try { reset() } catch (_: Exception) { }
                try { release() } catch (_: Exception) { }
            }
        } catch (_: Exception) { }
        mediaRecorder = null
        if (deleteFile) {
            try { recordingFile?.delete() } catch (_: Exception) { }
            recordingFile = null
        }
        recordingStartMs = 0L
    }

    @Synchronized
    private fun releasePlayer() {
        try {
            mediaPlayer?.apply {
                try {
                    if (isPlaying) stop()
                } catch (_: Exception) { }
                try { reset() } catch (_: Exception) { }
                try { release() } catch (_: Exception) { }
            }
        } catch (_: Exception) { }
        mediaPlayer = null
        activePlayingMsgId = ""
    }

    @ReactMethod
    fun pickFile(options: ReadableMap?, promise: Promise) {
        val currentActivity = reactContext.currentActivity
        if (currentActivity == null) {
            promise.reject("ACTIVITY_NOT_FOUND", "Activity doesn't exist")
            return
        }

        if (pickerPromise != null) {
            pickerPromise?.reject("CANCELLED", "New picker request started")
            pickerPromise = null
        }

        pickerPromise = promise
        pendingCompressAvatar = options != null && options.hasKey("compressAvatar") && options.getBoolean("compressAvatar")

        try {
            val requestedType = if (options != null && options.hasKey("type")) {
                options.getString("type")?.lowercase(Locale.US)?.trim()
            } else null

            val explicitMimeTypes = when (requestedType) {
                "excel", "xlsx" -> arrayOf(
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    "application/vnd.ms-excel",
                    "text/csv",
                    "text/comma-separated-values",
                    "application/csv"
                )
                "image", "image/*", "photo" -> arrayOf("image/*")
                "pdf" -> arrayOf("application/pdf")
                "audio", "voice" -> arrayOf("audio/*")
                "document" -> arrayOf(
                    "application/pdf",
                    "image/*",
                    "application/msword",
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                    "text/plain"
                )
                else -> null
            }

            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                type = when (requestedType) {
                    "image", "image/*", "photo" -> "image/*"
                    "audio", "voice" -> "audio/*"
                    "pdf" -> "application/pdf"
                    else -> "*/*"
                }
                if (explicitMimeTypes != null) {
                    putExtra(Intent.EXTRA_MIME_TYPES, explicitMimeTypes)
                }
            }

            UiThreadUtil.runOnUiThread {
                try {
                    currentActivity.startActivityForResult(intent, PICK_FILE_REQUEST_CODE)
                } catch (_: ActivityNotFoundException) {
                    try {
                        val fallback = Intent(Intent.ACTION_GET_CONTENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            type = intent.type ?: "*/*"
                        }
                        currentActivity.startActivityForResult(
                            Intent.createChooser(fallback, "Select File"),
                            PICK_FILE_REQUEST_CODE
                        )
                    } catch (fallbackErr: Throwable) {
                        pickerPromise?.reject("PICKER_ERROR", fallbackErr.message ?: "No file picker found", fallbackErr)
                        pickerPromise = null
                        pendingCompressAvatar = false
                    }
                } catch (launchErr: Throwable) {
                    pickerPromise?.reject("PICKER_ERROR", launchErr.message ?: "Could not open file picker", launchErr)
                    pickerPromise = null
                    pendingCompressAvatar = false
                }
            }
        } catch (e: Throwable) {
            pickerPromise?.reject("PICKER_ERROR", e.message, e)
            pickerPromise = null
            pendingCompressAvatar = false
        }
    }

    @ReactMethod
    fun startAudioRecording(promise: Promise) {
        try {
            val granted = ContextCompat.checkSelfPermission(
                reactContext,
                Manifest.permission.RECORD_AUDIO
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                promise.reject("PERMISSION_DENIED", "Microphone permission is required to record audio.")
                return
            }

            releasePlayer()
            releaseRecorder(deleteFile = true)

            val voiceDir = File(reactContext.cacheDir, "voice_notes").apply {
                if (!exists()) mkdirs()
            }
            val outFile = File(voiceDir, "voice_${System.currentTimeMillis()}.m4a")

            @Suppress("DEPRECATION")
            val recorder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                MediaRecorder(reactContext)
            } else {
                MediaRecorder()
            }

            recorder.apply {
                setAudioSource(MediaRecorder.AudioSource.MIC)
                setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
                setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
                setAudioSamplingRate(44100)
                setAudioEncodingBitRate(96000)
                setOutputFile(outFile.absolutePath)
                prepare()
                start()
            }

            mediaRecorder = recorder
            recordingFile = outFile
            recordingStartMs = System.currentTimeMillis()
            promise.resolve(true)
        } catch (e: Exception) {
            releaseRecorder(deleteFile = true)
            promise.reject("RECORD_START_ERROR", e.message ?: "Could not start voice recording", e)
        }
    }

    @ReactMethod
    fun stopAudioRecording(promise: Promise) {
        val file = recordingFile
        val startMs = recordingStartMs
        val recorder = mediaRecorder
        mediaRecorder = null
        recordingFile = null
        recordingStartMs = 0L

        if (recorder == null || file == null) {
            promise.reject("NOT_RECORDING", "No active recording.")
            return
        }

        try {
            recorder.stop()
        } catch (_: Exception) { }
        try { recorder.reset() } catch (_: Exception) { }
        try { recorder.release() } catch (_: Exception) { }

        val elapsedMs = (System.currentTimeMillis() - startMs).coerceAtLeast(0L)
        if (!file.exists() || file.length() <= 0L || elapsedMs < 700L) {
            try { file.delete() } catch (_: Exception) { }
            promise.reject("RECORDING_TOO_SHORT", "Hold or record for at least 1 second.")
            return
        }

        val secs = ((elapsedMs + 499L) / 1000L).toInt().coerceAtLeast(1)
        val durationStr = "${secs / 60}:${String.format(Locale.US, "%02d", secs % 60)}"
        val fileSize = file.length()
        val fileUri = "file://${file.absolutePath}"

        var base64Uri: String? = null
        if (fileSize <= 200_000L) {
            try {
                val b64 = Base64.encodeToString(file.readBytes(), Base64.NO_WRAP)
                base64Uri = "data:audio/mp4;base64,$b64"
            } catch (_: Exception) { }
        }

        val result = Arguments.createMap().apply {
            putString("name", file.name)
            putString("uri", fileUri)
            putString("filePath", file.absolutePath)
            putString("type", "audio/mp4")
            putString("duration", durationStr)
            putInt("seconds", secs)
            putDouble("size", fileSize.toDouble())
            if (base64Uri != null) {
                putString("base64", base64Uri)
            }
        }
        promise.resolve(result)
    }

    @ReactMethod
    fun cancelAudioRecording(promise: Promise) {
        releaseRecorder(deleteFile = true)
        promise.resolve(true)
    }

    @ReactMethod
    fun stopAudio(promise: Promise) {
        releasePlayer()
        promise.resolve(true)
    }

    @ReactMethod
    fun playAudio(source: String, msgId: String, promise: Promise) {
        val raw = source.trim()
        if (raw.isBlank()) {
            promise.reject("INVALID_AUDIO", "No playable audio source provided.")
            return
        }

        releasePlayer()
        activePlayingMsgId = msgId

        Thread {
            try {
                val playDir = File(reactContext.cacheDir, "audio_play").apply {
                    if (!exists()) mkdirs()
                }

                val dataSourcePath: String = when {
                    raw.startsWith("data:", ignoreCase = true) -> {
                        val header = raw.substringBefore(",", "").lowercase(Locale.US)
                        val cleanB64 = raw.substringAfter(",", "")
                        val ext = when {
                            header.contains("webm") -> "webm"
                            header.contains("ogg") -> "ogg"
                            header.contains("mpeg") || header.contains("mp3") -> "mp3"
                            header.contains("wav") -> "wav"
                            else -> "m4a"
                        }
                        val bytes = Base64.decode(cleanB64, Base64.DEFAULT)
                        val tmpFile = File(playDir, "inline_${raw.hashCode() and 0x7FFFFFFF}.$ext")
                        if (!tmpFile.exists() || tmpFile.length() != bytes.size.toLong()) {
                            FileOutputStream(tmpFile).use { it.write(bytes) }
                        }
                        tmpFile.absolutePath
                    }
                    raw.startsWith("http://", ignoreCase = true) || raw.startsWith("https://", ignoreCase = true) -> {
                        val extGuess = raw.substringBefore("?").substringAfterLast(".", "").lowercase(Locale.US)
                            .takeIf { it in setOf("m4a", "mp3", "wav", "ogg", "webm", "aac", "mp4") } ?: "m4a"
                        val cachedAudio = File(playDir, "net_${raw.hashCode() and 0x7FFFFFFF}.$extGuess")
                        if (!cachedAudio.exists() || cachedAudio.length() < 64L) {
                            val session = ZunaNotificationHelper.getSession(reactContext)
                            val baseUrl = session.optString("baseUrl", "").trimEnd('/')
                            val token = session.optString("token", "")
                            var conn: HttpURLConnection? = null
                            try {
                                val url = URL(raw)
                                conn = (url.openConnection() as HttpURLConnection).apply {
                                    requestMethod = "GET"
                                    connectTimeout = 15000
                                    readTimeout = 20000
                                    instanceFollowRedirects = true
                                    if (token.isNotBlank() && baseUrl.isNotBlank() && raw.startsWith(baseUrl, ignoreCase = true)) {
                                        setRequestProperty("Authorization", "Bearer $token")
                                    }
                                }
                                val code = conn.responseCode
                                if (code !in 200..299) {
                                    throw Exception("Could not fetch audio (HTTP $code)")
                                }
                                conn.inputStream.use { input ->
                                    FileOutputStream(cachedAudio).use { out ->
                                        input.copyTo(out)
                                    }
                                }
                            } catch (ex: Exception) {
                                try { cachedAudio.delete() } catch (_: Exception) { }
                                throw ex
                            } finally {
                                conn?.disconnect()
                            }
                        }
                        cachedAudio.absolutePath
                    }
                    raw.startsWith("file://", ignoreCase = true) -> Uri.parse(raw).path ?: raw.removePrefix("file://")
                    else -> raw
                }

                // Ensure user didn't cancel while downloading
                if (activePlayingMsgId != msgId) {
                    promise.resolve(Arguments.createMap().apply { putInt("durationMs", 0) })
                    return@Thread
                }

                val player = MediaPlayer().apply {
                    setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                            .build()
                    )
                    if (dataSourcePath.startsWith("content://", ignoreCase = true)) {
                        setDataSource(reactContext, Uri.parse(dataSourcePath))
                    } else {
                        setDataSource(dataSourcePath)
                    }
                    setOnPreparedListener { mp ->
                        if (activePlayingMsgId != msgId) {
                            try { mp.release() } catch (_: Exception) { }
                            return@setOnPreparedListener
                        }
                        val durMs = try { mp.duration } catch (_: Exception) { 0 }
                        mp.start()
                        val map = Arguments.createMap().apply {
                            putInt("durationMs", durMs.coerceAtLeast(0))
                            putString("msgId", msgId)
                        }
                        promise.resolve(map)
                    }
                    setOnCompletionListener {
                        if (activePlayingMsgId == msgId) {
                            releasePlayer()
                        } else {
                            try { it.release() } catch (_: Exception) { }
                        }
                        emitAudioEvent("ZunaAudioEnded", msgId)
                    }
                    setOnErrorListener { _, _, _ ->
                        if (activePlayingMsgId == msgId) {
                            releasePlayer()
                        }
                        emitAudioEvent("ZunaAudioError", msgId)
                        true
                    }
                    prepareAsync()
                }
                mediaPlayer = player
            } catch (e: Exception) {
                if (activePlayingMsgId == msgId) {
                    releasePlayer()
                }
                emitAudioEvent("ZunaAudioError", msgId)
                promise.reject("AUDIO_PLAY_ERROR", e.message ?: "Unable to play this voice message.", e)
            }
        }.start()
    }

    @ReactMethod
    fun saveAndOpenFile(fileName: String, mimeType: String, base64Data: String, promise: Promise) {
        val currentActivity = reactContext.currentActivity
        if (currentActivity == null) {
            promise.reject("ACTIVITY_NOT_FOUND", "Activity doesn't exist")
            return
        }

        try {
            val cleanBase64 = if (base64Data.contains(",")) {
                base64Data.substringAfter(",")
            } else {
                base64Data
            }

            val decodedBytes = Base64.decode(cleanBase64, Base64.DEFAULT)
            val cacheDir = File(reactContext.cacheDir, "exports").apply {
                if (!exists()) mkdirs()
            }
            val targetFile = File(cacheDir, fileName)

            FileOutputStream(targetFile).use { output ->
                output.write(decodedBytes)
                output.flush()
            }

            val fileUri = FileProvider.getUriForFile(
                reactContext,
                "${reactContext.packageName}.provider",
                targetFile
            )

            val shareIntent = Intent(Intent.ACTION_SEND).apply {
                type = if (mimeType.isNotBlank()) mimeType else "*/*"
                putExtra(Intent.EXTRA_STREAM, fileUri)
                putExtra(Intent.EXTRA_SUBJECT, fileName)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }

            val chooser = Intent.createChooser(shareIntent, "Share / Open $fileName").apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }

            currentActivity.startActivity(chooser)

            val result: WritableMap = Arguments.createMap().apply {
                putBoolean("success", true)
                putString("filePath", targetFile.absolutePath)
                putString("uri", fileUri.toString())
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("SAVE_OPEN_ERROR", e.message, e)
        }
    }

    // Saves the file straight into the phone's Downloads folder (no share sheet)
    @ReactMethod
    fun downloadFile(fileName: String, mimeType: String, base64Data: String, promise: Promise) {
        try {
            val cleanBase64 = if (base64Data.contains(",")) base64Data.substringAfter(",") else base64Data
            val bytes = Base64.decode(cleanBase64, Base64.DEFAULT)
            val safeName = fileName.replace(Regex("[\\\\/:*?\"<>|]"), "_")
            val mime = if (mimeType.isNotBlank()) mimeType else "application/octet-stream"
            var savedPath = ""

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val resolver = reactContext.contentResolver
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                    put(MediaStore.Downloads.MIME_TYPE, mime)
                    put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                    ?: throw Exception("Could not create file in Downloads")
                resolver.openOutputStream(uri)?.use { out ->
                    out.write(bytes)
                    out.flush()
                } ?: throw Exception("Could not write file")
                values.clear()
                values.put(MediaStore.Downloads.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
                savedPath = uri.toString()
            } else {
                val dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                if (!dir.exists()) dir.mkdirs()
                var target = File(dir, safeName)
                var n = 1
                val base = safeName.substringBeforeLast(".", safeName)
                val ext = if (safeName.contains(".")) "." + safeName.substringAfterLast(".") else ""
                while (target.exists()) {
                    target = File(dir, "$base ($n)$ext")
                    n++
                }
                FileOutputStream(target).use { out ->
                    out.write(bytes)
                    out.flush()
                }
                MediaScannerConnection.scanFile(reactContext, arrayOf(target.absolutePath), arrayOf(mime), null)
                savedPath = target.absolutePath
            }

            UiThreadUtil.runOnUiThread {
                Toast.makeText(reactContext, "Saved to Downloads: $safeName", Toast.LENGTH_LONG).show()
            }
            val result: WritableMap = Arguments.createMap().apply {
                putBoolean("success", true)
                putString("filePath", savedPath)
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("DOWNLOAD_ERROR", e.message, e)
        }
    }

    // Opens a file that was saved to Downloads (used by the "Open PDF" / "Open File" buttons)
    @ReactMethod
    fun openFile(fileName: String, mimeType: String, promise: Promise) {
        val currentActivity = reactContext.currentActivity
        if (currentActivity == null) {
            promise.reject("ACTIVITY_NOT_FOUND", "Activity doesn't exist")
            return
        }
        try {
            val safeName = fileName.replace(Regex("[\\\\/:*?\"<>|]"), "_")
            val mime = if (mimeType.isNotBlank()) mimeType else "*/*"
            var uri: Uri? = null

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val base = safeName.substringBeforeLast(".", safeName)
                val cursor = reactContext.contentResolver.query(
                    MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                    arrayOf(MediaStore.Downloads._ID),
                    "${MediaStore.Downloads.DISPLAY_NAME} LIKE ?",
                    arrayOf("$base%"),
                    "${MediaStore.Downloads.DATE_ADDED} DESC"
                )
                cursor?.use {
                    if (it.moveToFirst()) {
                        uri = ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, it.getLong(0))
                    }
                }
            } else {
                val f = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), safeName)
                if (f.exists()) {
                    uri = FileProvider.getUriForFile(reactContext, "${reactContext.packageName}.provider", f)
                }
            }

            if (uri == null) {
                promise.reject("FILE_NOT_FOUND", "File not found in Downloads")
                return
            }

            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, mime)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            try {
                currentActivity.startActivity(intent)
                promise.resolve(true)
            } catch (e: ActivityNotFoundException) {
                promise.reject("NO_APP", "No app found to open this file")
            }
        } catch (e: Exception) {
            promise.reject("OPEN_ERROR", e.message, e)
        }
    }

    @ReactMethod
    fun openUrl(url: String, promise: Promise) {
        val currentActivity = reactContext.currentActivity
        if (currentActivity == null) {
            promise.reject("ACTIVITY_NOT_FOUND", "Activity doesn't exist")
            return
        }

        try {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            currentActivity.startActivity(intent)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("OPEN_URL_ERROR", e.message, e)
        }
    }

    @ReactMethod
    fun copyToClipboard(text: String, promise: Promise) {
        try {
            val clipboard = reactContext.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
            val clip = android.content.ClipData.newPlainText("Zuna Link", text)
            clipboard.setPrimaryClip(clip)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("CLIPBOARD_ERROR", e.message, e)
        }
    }

    override fun onActivityResult(
        activity: Activity,
        requestCode: Int,
        resultCode: Int,
        data: Intent?
    ) {
        if (requestCode != PICK_FILE_REQUEST_CODE) return

        val promise = pickerPromise ?: return
        val shouldCompressAvatar = pendingCompressAvatar
        pickerPromise = null
        pendingCompressAvatar = false

        if (resultCode != Activity.RESULT_OK || data == null || data.data == null) {
            promise.reject("CANCELLED", "User cancelled file selection")
            return
        }

        val uri = data.data!!
        val preOpenedStream = try {
            reactContext.contentResolver.openInputStream(uri)
        } catch (_: Throwable) {
            null
        }
        Thread {
            try {
                var fileName = "selected_file"
                var fileSize = 0L

                try {
                    reactContext.contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                        if (cursor.moveToFirst()) {
                            val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                            val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)

                            if (nameIndex != -1) {
                                fileName = cursor.getString(nameIndex) ?: "selected_file"
                            }
                            if (sizeIndex != -1) {
                                fileSize = cursor.getLong(sizeIndex)
                            }
                        }
                    }
                } catch (_: Throwable) { }

                val safeName = fileName.replace(Regex("[\\\\/:*?\"<>|]"), "_").ifBlank { "selected_file" }
                var mimeType = try {
                    reactContext.contentResolver.getType(uri) ?: "application/octet-stream"
                } catch (_: Throwable) {
                    "application/octet-stream"
                }

                val targetDir = File(
                    if (shouldCompressAvatar) reactContext.filesDir else reactContext.cacheDir,
                    if (shouldCompressAvatar) "avatars" else "uploads"
                ).apply {
                    if (!exists()) mkdirs()
                }
                var cachedFile = File(targetDir, "${System.currentTimeMillis()}_$safeName")

                val stream = preOpenedStream ?: reactContext.contentResolver.openInputStream(uri)
                stream?.use { input ->
                    FileOutputStream(cachedFile).use { output ->
                        val buffer = ByteArray(16 * 1024)
                        var total = 0L
                        while (true) {
                            val read = input.read(buffer)
                            if (read == -1) break
                            output.write(buffer, 0, read)
                            total += read
                        }
                        output.flush()
                        if (fileSize <= 0L) {
                            fileSize = total
                        }
                    }
                } ?: throw Exception("Could not open selected file stream")

                var avatarDataUri: String? = null
                var base64String: String? = null

                if (shouldCompressAvatar) {
                    try {
                        val boundsOpts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                        BitmapFactory.decodeFile(cachedFile.absolutePath, boundsOpts)
                        val maxDim = maxOf(boundsOpts.outWidth, boundsOpts.outHeight)
                        var sampleSize = 1
                        while (maxDim / sampleSize > 512) {
                            sampleSize *= 2
                        }
                        val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
                        val decoded = BitmapFactory.decodeFile(cachedFile.absolutePath, decodeOpts)
                        if (decoded != null) {
                            val compressedFile = File(targetDir, "avatar_${System.currentTimeMillis()}.jpg")
                            val baos = java.io.ByteArrayOutputStream()
                            decoded.compress(Bitmap.CompressFormat.JPEG, 82, baos)
                            val jpegBytes = baos.toByteArray()
                            decoded.recycle()
                            if (jpegBytes.isNotEmpty()) {
                                FileOutputStream(compressedFile).use { it.write(jpegBytes) }
                                if (cachedFile.exists() && cachedFile.absolutePath != compressedFile.absolutePath) {
                                    try { cachedFile.delete() } catch (_: Throwable) { }
                                }
                                cachedFile = compressedFile
                                mimeType = "image/jpeg"
                                fileSize = jpegBytes.size.toLong()
                                base64String = Base64.encodeToString(jpegBytes, Base64.NO_WRAP)
                                avatarDataUri = "data:image/jpeg;base64,$base64String"
                            }
                        }
                    } catch (_: Throwable) { }
                }

                val fileUri = "file://${cachedFile.absolutePath}"
                if (base64String == null && fileSize > 0L && fileSize <= 200_000L) {
                    try {
                        base64String = Base64.encodeToString(cachedFile.readBytes(), Base64.NO_WRAP)
                    } catch (_: Throwable) { }
                }

                val result: WritableMap = Arguments.createMap().apply {
                    putString("name", fileName)
                    putDouble("size", fileSize.toDouble())
                    putString("type", mimeType)
                    putString("uri", fileUri)
                    putString("contentUri", uri.toString())
                    putString("filePath", cachedFile.absolutePath)
                    if (avatarDataUri != null) {
                        putString("dataUri", avatarDataUri)
                    }
                    if (base64String != null) {
                        putString("base64", base64String)
                    }
                }

                promise.resolve(result)
            } catch (e: Throwable) {
                try { preOpenedStream?.close() } catch (_: Throwable) { }
                promise.reject("FILE_READ_ERROR", e.message ?: "Failed to process selected file", e)
            }
        }.start()
    }

    override fun onNewIntent(intent: Intent) {}
}
