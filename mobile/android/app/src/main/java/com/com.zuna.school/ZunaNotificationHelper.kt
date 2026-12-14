package com.zuna.school

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.RingtoneManager
import android.os.Build
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject

data class ZunaNotifTarget(
    val route: String,
    val module: String,
    val title: String,
    val senderRole: String,
    val roomId: String,
    val noticeId: String,
    val refId: String
)

object ZunaNotificationHelper {
    const val CHANNEL_ID = "zuna_global_alerts_v2"
    private const val CHANNEL_NAME = "Zuna School Alerts"
    private const val CHANNEL_DESC = "Notices, messages, leaves, homework, and school alerts from Admin, Teachers & Parents"
    private const val PREFS_NAME = "zuna_global_notif_prefs"

    private const val KEY_BASE_URL = "base_url"
    private const val KEY_TOKEN = "auth_token"
    private const val KEY_USER_ID = "user_id"
    private const val KEY_USER_ROLE = "user_role"
    private const val KEY_USER_NAME = "user_name"
    private const val KEY_STUDENT_ID = "student_id"
    private const val KEY_STUDENT_CLASS_ID = "student_class_id"
    private const val KEY_STUDENT_SECTION_ID = "student_section_id"
    private const val KEY_STUDENT_IDS = "student_ids_json"
    private const val KEY_PUSH_ENABLED = "push_enabled"
    private const val KEY_NOTICES_ENABLED = "notices_enabled"
    private const val KEY_MESSAGES_ENABLED = "messages_enabled"
    private const val KEY_HOMEWORK_ENABLED = "homework_enabled"
    private const val KEY_LEAVES_ENABLED = "leaves_enabled"
    private const val KEY_PAYROLL_ENABLED = "payroll_enabled"

    private const val ALARM_REQUEST_CODE = 51880
    private const val MAX_SEEN_KEYS = 1200

    @Volatile
    private var cachedLargeIcon: Bitmap? = null

    @Volatile
    var pendingTarget: ZunaNotifTarget? = null

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            if (nm.getNotificationChannel(CHANNEL_ID) != null) return
            val soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
            val channel = NotificationChannel(CHANNEL_ID, CHANNEL_NAME, NotificationManager.IMPORTANCE_HIGH).apply {
                description = CHANNEL_DESC
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 180, 90, 180)
                setShowBadge(true)
                lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
                setSound(soundUri, android.media.AudioAttributes.Builder()
                    .setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build())
            }
            nm.createNotificationChannel(channel)
        }
    }

    fun hasNotificationPermission(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
        }
        return NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    private fun getSplashLogoBitmap(context: Context): Bitmap? {
        cachedLargeIcon?.let {
            if (!it.isRecycled) return it
        }
        return try {
            val bmp = BitmapFactory.decodeResource(context.resources, R.drawable.zuna_splash_logo)
                ?: BitmapFactory.decodeResource(context.resources, R.mipmap.ic_launcher)
            cachedLargeIcon = bmp
            bmp
        } catch (_: Exception) {
            null
        }
    }

    private fun seenPrefKey(userId: String): String {
        val safeUid = if (userId.isBlank()) "anon" else userId.trim()
        return "seen_keys_$safeUid"
    }

    private fun baselinePrefKey(userId: String): String {
        val safeUid = if (userId.isBlank()) "anon" else userId.trim()
        return "baseline_seeded_$safeUid"
    }

    @Synchronized
    fun isBaselineSeeded(context: Context, userId: String): Boolean {
        if (userId.isBlank()) return false
        return prefs(context).getBoolean(baselinePrefKey(userId), false)
    }

    @Synchronized
    fun setBaselineSeeded(context: Context, userId: String, seeded: Boolean) {
        if (userId.isBlank()) return
        prefs(context).edit().putBoolean(baselinePrefKey(userId), seeded).apply()
    }

    @Synchronized
    private fun loadSeenList(context: Context, userId: String): MutableList<String> {
        val raw = prefs(context).getString(seenPrefKey(userId), null) ?: return mutableListOf()
        return try {
            val arr = JSONArray(raw)
            val list = ArrayList<String>(arr.length())
            for (i in 0 until arr.length()) {
                val item = arr.optString(i, "")
                if (item.isNotEmpty()) list.add(item)
            }
            list
        } catch (_: Exception) {
            mutableListOf()
        }
    }

    @Synchronized
    private fun saveSeenList(context: Context, userId: String, list: List<String>) {
        val trimmed = if (list.size > MAX_SEEN_KEYS) {
            list.subList(list.size - MAX_SEEN_KEYS, list.size)
        } else {
            list
        }
        val arr = JSONArray()
        for (item in trimmed) arr.put(item)
        prefs(context).edit().putString(seenPrefKey(userId), arr.toString()).apply()
    }

    @Synchronized
    fun hasSeenKey(context: Context, userId: String, key: String): Boolean {
        if (key.isBlank()) return false
        return loadSeenList(context, userId).contains(key)
    }

    @Synchronized
    fun markKeysSeen(context: Context, userId: String, keys: List<String>) {
        if (keys.isEmpty()) return
        val list = loadSeenList(context, userId)
        val existing = list.toHashSet()
        var changed = false
        for (k in keys) {
            if (k.isNotBlank() && existing.add(k)) {
                list.add(k)
                changed = true
            }
        }
        if (changed) {
            saveSeenList(context, userId, list)
        }
    }

    @Synchronized
    fun showNotification(
        context: Context,
        userId: String,
        uniqueKey: String,
        title: String,
        body: String,
        senderLabel: String,
        route: String = "",
        module: String = "",
        roomId: String = "",
        noticeId: String = "",
        refId: String = "",
        bypassDedup: Boolean = false
    ): Boolean {
        val p = prefs(context)
        if (!p.getBoolean(KEY_PUSH_ENABLED, true)) {
            return false
        }
        if (!hasNotificationPermission(context)) {
            return false
        }

        if (!bypassDedup && uniqueKey.isNotBlank()) {
            val list = loadSeenList(context, userId)
            if (list.contains(uniqueKey)) {
                return false
            }
            list.add(uniqueKey)
            saveSeenList(context, userId, list)
        }

        ensureChannel(context)

        val cleanTitle = title.ifBlank { "Zuna School Alert" }
        val cleanBody = body.ifBlank { "You have a new school notification." }
        val cleanSender = senderLabel.ifBlank { "Zuna" }

        val launchIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
            putExtra("zuna_notif_route", route)
            putExtra("zuna_notif_module", module)
            putExtra("zuna_notif_title", cleanTitle)
            putExtra("zuna_notif_sender", cleanSender)
            putExtra("zuna_notif_room_id", roomId)
            putExtra("zuna_notif_notice_id", noticeId)
            putExtra("zuna_notif_ref_id", refId)
        }

        val notifId = if (uniqueKey.isNotBlank()) {
            (uniqueKey.hashCode() and 0x7FFFFFFF).coerceAtLeast(100)
        } else {
            ((System.currentTimeMillis() and 0x7FFFFFFF).toInt()).coerceAtLeast(100)
        }

        val pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT or
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0
        val pendingIntent = PendingIntent.getActivity(context, notifId, launchIntent, pendingFlags)

        val largeBmp = getSplashLogoBitmap(context)
        val builder = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_zuna)
            .setColor(0xFFB07FA8.toInt())
            .setContentTitle(cleanTitle)
            .setContentText(cleanBody)
            .setSubText(cleanSender)
            .setStyle(
                NotificationCompat.BigTextStyle()
                    .bigText(cleanBody)
                    .setBigContentTitle(cleanTitle)
                    .setSummaryText(cleanSender)
            )
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setTicker(cleanTitle)
            .setOnlyAlertOnce(false)
            .setAutoCancel(true)
            .setWhen(System.currentTimeMillis())
            .setShowWhen(true)
            .setContentIntent(pendingIntent)

        if (largeBmp != null) {
            builder.setLargeIcon(largeBmp)
        }

        return try {
            NotificationManagerCompat.from(context).notify(notifId, builder.build())
            true
        } catch (_: SecurityException) {
            false
        } catch (_: Exception) {
            false
        }
    }

    @Synchronized
    fun syncSession(
        context: Context,
        baseUrl: String,
        token: String,
        userId: String,
        role: String,
        studentId: String,
        studentClassId: String = "",
        studentSectionId: String = "",
        studentIdsJson: String = "",
        userName: String,
        pushEnabled: Boolean,
        noticesEnabled: Boolean,
        messagesEnabled: Boolean,
        homeworkEnabled: Boolean,
        leavesEnabled: Boolean,
        payrollEnabled: Boolean = true
    ) {
        prefs(context).edit()
            .putString(KEY_BASE_URL, baseUrl.trimEnd('/'))
            .putString(KEY_TOKEN, token)
            .putString(KEY_USER_ID, userId)
            .putString(KEY_USER_ROLE, role)
            .putString(KEY_STUDENT_ID, studentId)
            .putString(KEY_STUDENT_CLASS_ID, studentClassId)
            .putString(KEY_STUDENT_SECTION_ID, studentSectionId)
            .putString(KEY_STUDENT_IDS, studentIdsJson)
            .putString(KEY_USER_NAME, userName)
            .putBoolean(KEY_PUSH_ENABLED, pushEnabled)
            .putBoolean(KEY_NOTICES_ENABLED, noticesEnabled)
            .putBoolean(KEY_MESSAGES_ENABLED, messagesEnabled)
            .putBoolean(KEY_HOMEWORK_ENABLED, homeworkEnabled)
            .putBoolean(KEY_LEAVES_ENABLED, leavesEnabled)
            .putBoolean(KEY_PAYROLL_ENABLED, payrollEnabled)
            .apply()

        if (token.isNotBlank() && userId.isNotBlank() && pushEnabled) {
            scheduleNextBackgroundPoll(context, 20_000L)
        } else {
            cancelBackgroundPoll(context)
        }
    }

    @Synchronized
    fun updateToken(context: Context, newToken: String) {
        if (newToken.isBlank()) return
        prefs(context).edit().putString(KEY_TOKEN, newToken).apply()
    }

    @Synchronized
    fun clearSession(context: Context) {
        prefs(context).edit()
            .remove(KEY_TOKEN)
            .remove(KEY_USER_ID)
            .remove(KEY_USER_ROLE)
            .remove(KEY_STUDENT_ID)
            .remove(KEY_STUDENT_CLASS_ID)
            .remove(KEY_STUDENT_SECTION_ID)
            .remove(KEY_STUDENT_IDS)
            .remove(KEY_USER_NAME)
            .apply()
        cancelBackgroundPoll(context)
    }

    fun getSession(context: Context): JSONObject {
        val p = prefs(context)
        return JSONObject().apply {
            put("baseUrl", p.getString(KEY_BASE_URL, "") ?: "")
            put("token", p.getString(KEY_TOKEN, "") ?: "")
            put("userId", p.getString(KEY_USER_ID, "") ?: "")
            put("role", p.getString(KEY_USER_ROLE, "") ?: "")
            put("studentId", p.getString(KEY_STUDENT_ID, "") ?: "")
            put("studentClassId", p.getString(KEY_STUDENT_CLASS_ID, "") ?: "")
            put("studentSectionId", p.getString(KEY_STUDENT_SECTION_ID, "") ?: "")
            put("studentIdsJson", p.getString(KEY_STUDENT_IDS, "") ?: "")
            put("userName", p.getString(KEY_USER_NAME, "") ?: "")
            put("pushEnabled", p.getBoolean(KEY_PUSH_ENABLED, true))
            put("noticesEnabled", p.getBoolean(KEY_NOTICES_ENABLED, true))
            put("messagesEnabled", p.getBoolean(KEY_MESSAGES_ENABLED, true))
            put("homeworkEnabled", p.getBoolean(KEY_HOMEWORK_ENABLED, true))
            put("leavesEnabled", p.getBoolean(KEY_LEAVES_ENABLED, true))
            put("payrollEnabled", p.getBoolean(KEY_PAYROLL_ENABLED, true))
        }
    }

    fun scheduleNextBackgroundPoll(context: Context, delayMs: Long = 20_000L) {
        try {
            val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            val intent = Intent(context.applicationContext, ZunaBackgroundPollReceiver::class.java).apply {
                action = ZunaBackgroundPollReceiver.ACTION_POLL
            }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0
            val pi = PendingIntent.getBroadcast(context.applicationContext, ALARM_REQUEST_CODE, intent, flags)
            val triggerAt = SystemClock.elapsedRealtime() + delayMs.coerceAtLeast(15_000L)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                if (am.canScheduleExactAlarms()) {
                    try {
                        am.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi)
                        return
                    } catch (_: SecurityException) { }
                }
                am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi)
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                try {
                    am.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi)
                } catch (_: SecurityException) {
                    am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi)
                }
            } else {
                am.setExact(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi)
            }
        } catch (_: Exception) { }
    }

    fun cancelBackgroundPoll(context: Context) {
        try {
            val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            val intent = Intent(context.applicationContext, ZunaBackgroundPollReceiver::class.java).apply {
                action = ZunaBackgroundPollReceiver.ACTION_POLL
            }
            val flags = PendingIntent.FLAG_NO_CREATE or
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0
            val pi = PendingIntent.getBroadcast(context.applicationContext, ALARM_REQUEST_CODE, intent, flags)
            if (pi != null) {
                am.cancel(pi)
                pi.cancel()
            }
        } catch (_: Exception) { }
    }

    fun parseTargetFromIntent(intent: Intent?): ZunaNotifTarget? {
        if (intent == null) return null
        val route = intent.getStringExtra("zuna_notif_route") ?: ""
        val module = intent.getStringExtra("zuna_notif_module") ?: ""
        val title = intent.getStringExtra("zuna_notif_title") ?: ""
        val sender = intent.getStringExtra("zuna_notif_sender") ?: ""
        val roomId = intent.getStringExtra("zuna_notif_room_id") ?: ""
        val noticeId = intent.getStringExtra("zuna_notif_notice_id") ?: ""
        val refId = intent.getStringExtra("zuna_notif_ref_id") ?: ""
        if (route.isBlank() && module.isBlank() && roomId.isBlank() && noticeId.isBlank()) {
            return null
        }
        return ZunaNotifTarget(route, module, title, sender, roomId, noticeId, refId)
    }
}
