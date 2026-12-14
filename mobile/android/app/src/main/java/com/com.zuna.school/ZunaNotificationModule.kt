package com.zuna.school

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.modules.core.PermissionAwareActivity
import com.facebook.react.modules.core.PermissionListener

class ZunaNotificationModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private val NOTIF_PERMISSION_REQ_CODE = 41955

    override fun getName(): String = "ZunaNotificationModule"

    init {
        activeReactContext = reactContext
        ZunaNotificationHelper.ensureChannel(reactContext)
    }

    override fun initialize() {
        super.initialize()
        activeReactContext = reactContext
    }

    override fun invalidate() {
        if (activeReactContext === reactContext) {
            activeReactContext = null
        }
        super.invalidate()
    }

    @ReactMethod
    fun hasPermission(promise: Promise) {
        try {
            promise.resolve(ZunaNotificationHelper.hasNotificationPermission(reactContext))
        } catch (e: Exception) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun requestPermission(promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                promise.resolve(ZunaNotificationHelper.hasNotificationPermission(reactContext))
                return
            }
            val granted = ContextCompat.checkSelfPermission(
                reactContext,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (granted) {
                promise.resolve(true)
                return
            }
            val activity = reactContext.currentActivity as? PermissionAwareActivity
            if (activity == null) {
                promise.resolve(false)
                return
            }
            activity.requestPermissions(
                arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                NOTIF_PERMISSION_REQ_CODE,
                object : PermissionListener {
                    override fun onRequestPermissionsResult(
                        requestCode: Int,
                        permissions: Array<String>,
                        grantResults: IntArray
                    ): Boolean {
                        if (requestCode != NOTIF_PERMISSION_REQ_CODE) return false
                        val ok = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
                        promise.resolve(ok)
                        return true
                    }
                }
            )
        } catch (e: Exception) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun showLocalNotification(params: ReadableMap, promise: Promise) {
        try {
            val userId = if (params.hasKey("userId")) params.getString("userId") ?: "" else ""
            val uniqueKey = if (params.hasKey("uniqueKey")) params.getString("uniqueKey") ?: "" else ""
            val title = if (params.hasKey("title")) params.getString("title") ?: "Zuna Alert" else "Zuna Alert"
            val body = if (params.hasKey("body")) params.getString("body") ?: "" else ""
            val senderLabel = if (params.hasKey("senderLabel")) params.getString("senderLabel") ?: "Zuna" else "Zuna"
            val route = if (params.hasKey("route")) params.getString("route") ?: "" else ""
            val module = if (params.hasKey("module")) params.getString("module") ?: "" else ""
            val roomId = if (params.hasKey("roomId")) params.getString("roomId") ?: "" else ""
            val noticeId = if (params.hasKey("noticeId")) params.getString("noticeId") ?: "" else ""
            val refId = if (params.hasKey("refId")) params.getString("refId") ?: "" else ""
            val bypassDedup = params.hasKey("bypassDedup") && params.getBoolean("bypassDedup")

            val shown = ZunaNotificationHelper.showNotification(
                context = reactContext,
                userId = userId,
                uniqueKey = uniqueKey,
                title = title,
                body = body,
                senderLabel = senderLabel,
                route = route,
                module = module,
                roomId = roomId,
                noticeId = noticeId,
                refId = refId,
                bypassDedup = bypassDedup
            )
            promise.resolve(shown)
        } catch (e: Exception) {
            promise.reject("SHOW_NOTIF_ERROR", e.message, e)
        }
    }

    @ReactMethod
    fun hasSeenKey(userId: String, key: String, promise: Promise) {
        promise.resolve(ZunaNotificationHelper.hasSeenKey(reactContext, userId, key))
    }

    @ReactMethod
    fun markKeysSeen(userId: String, keys: ReadableArray, promise: Promise) {
        try {
            val list = ArrayList<String>(keys.size())
            for (i in 0 until keys.size()) {
                val s = keys.getString(i)
                if (!s.isNullOrBlank()) list.add(s)
            }
            ZunaNotificationHelper.markKeysSeen(reactContext, userId, list)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun isBaselineSeeded(userId: String, promise: Promise) {
        promise.resolve(ZunaNotificationHelper.isBaselineSeeded(reactContext, userId))
    }

    @ReactMethod
    fun setBaselineSeeded(userId: String, seeded: Boolean, promise: Promise) {
        ZunaNotificationHelper.setBaselineSeeded(reactContext, userId, seeded)
        promise.resolve(true)
    }

    @ReactMethod
    fun syncSession(params: ReadableMap, promise: Promise) {
        try {
            val baseUrl = if (params.hasKey("baseUrl")) params.getString("baseUrl") ?: "" else ""
            val token = if (params.hasKey("token")) params.getString("token") ?: "" else ""
            val userId = if (params.hasKey("userId")) params.getString("userId") ?: "" else ""
            val role = if (params.hasKey("role")) params.getString("role") ?: "" else ""
            val studentId = if (params.hasKey("studentId")) params.getString("studentId") ?: "" else ""
            val studentClassId = if (params.hasKey("studentClassId")) params.getString("studentClassId") ?: "" else ""
            val studentSectionId = if (params.hasKey("studentSectionId")) params.getString("studentSectionId") ?: "" else ""
            val studentIdsJson = if (params.hasKey("studentIdsJson")) params.getString("studentIdsJson") ?: "" else ""
            val userName = if (params.hasKey("userName")) params.getString("userName") ?: "" else ""
            val pushEnabled = !params.hasKey("pushEnabled") || params.getBoolean("pushEnabled")
            val noticesEnabled = !params.hasKey("noticesEnabled") || params.getBoolean("noticesEnabled")
            val messagesEnabled = !params.hasKey("messagesEnabled") || params.getBoolean("messagesEnabled")
            val homeworkEnabled = !params.hasKey("homeworkEnabled") || params.getBoolean("homeworkEnabled")
            val leavesEnabled = !params.hasKey("leavesEnabled") || params.getBoolean("leavesEnabled")
            val payrollEnabled = !params.hasKey("payrollEnabled") || params.getBoolean("payrollEnabled")

            ZunaNotificationHelper.syncSession(
                context = reactContext,
                baseUrl = baseUrl,
                token = token,
                userId = userId,
                role = role,
                studentId = studentId,
                studentClassId = studentClassId,
                studentSectionId = studentSectionId,
                studentIdsJson = studentIdsJson,
                userName = userName,
                pushEnabled = pushEnabled,
                noticesEnabled = noticesEnabled,
                messagesEnabled = messagesEnabled,
                homeworkEnabled = homeworkEnabled,
                leavesEnabled = leavesEnabled,
                payrollEnabled = payrollEnabled
            )
            promise.resolve(true)
        } catch (e: Exception) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun clearSession(promise: Promise) {
        try {
            ZunaNotificationHelper.clearSession(reactContext)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun getInitialNotificationTarget(promise: Promise) {
        val target = ZunaNotificationHelper.pendingTarget
        ZunaNotificationHelper.pendingTarget = null
        if (target == null) {
            promise.resolve(null)
            return
        }
        val map = Arguments.createMap().apply {
            putString("route", target.route)
            putString("module", target.module)
            putString("title", target.title)
            putString("senderRole", target.senderRole)
            putString("roomId", target.roomId)
            putString("noticeId", target.noticeId)
            putString("refId", target.refId)
        }
        promise.resolve(map)
    }

    @ReactMethod
    fun addListener(eventName: String) { /* Required for NativeEventEmitter */ }

    @ReactMethod
    fun removeListeners(count: Int) { /* Required for NativeEventEmitter */ }

    companion object {
        @Volatile
        var activeReactContext: ReactApplicationContext? = null

        fun emitTargetOpened(target: ZunaNotifTarget) {
            val ctx = activeReactContext
            if (ctx == null || !ctx.hasActiveReactInstance()) {
                ZunaNotificationHelper.pendingTarget = target
                return
            }
            val map = Arguments.createMap().apply {
                putString("route", target.route)
                putString("module", target.module)
                putString("title", target.title)
                putString("senderRole", target.senderRole)
                putString("roomId", target.roomId)
                putString("noticeId", target.noticeId)
                putString("refId", target.refId)
            }
            ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit("ZunaNotificationOpened", map)
        }
    }
}
