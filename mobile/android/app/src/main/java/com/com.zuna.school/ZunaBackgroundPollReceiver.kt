package com.zuna.school

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

class ZunaBackgroundPollReceiver : BroadcastReceiver() {

    companion object {
        const val ACTION_POLL = "com.zuna.school.ACTION_BACKGROUND_POLL"
        private const val RECENT_WINDOW_MS = 10 * 60 * 1000L // 10 minutes
    }

    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: ACTION_POLL
        val appCtx = context.applicationContext
        val session = ZunaNotificationHelper.getSession(appCtx)
        val token = session.optString("token", "")
        val userId = session.optString("userId", "")
        val baseUrl = session.optString("baseUrl", "")
        val pushEnabled = session.optBoolean("pushEnabled", true)

        if (token.isBlank() || userId.isBlank() || baseUrl.isBlank() || !pushEnabled) {
            return
        }

        if (action == Intent.ACTION_BOOT_COMPLETED) {
            ZunaNotificationHelper.scheduleNextBackgroundPoll(appCtx, 60_000L)
            return
        }

        val pendingResult = goAsync()
        Thread {
            var keepScheduling = true
            try {
                val role = session.optString("role", "Student")
                val studentId = session.optString("studentId", "")
                val noticesEnabled = session.optBoolean("noticesEnabled", true)
                val messagesEnabled = session.optBoolean("messagesEnabled", true)
                val homeworkEnabled = session.optBoolean("homeworkEnabled", true)
                val leavesEnabled = session.optBoolean("leavesEnabled", true)

                val seeded = ZunaNotificationHelper.isBaselineSeeded(appCtx, userId)
                val nowMs = System.currentTimeMillis()
                val keysToSeed = ArrayList<String>()

                // 1. Canonical backend notifications (/api/v1/notifications?unread=true)
                val notifRes = fetchJson(baseUrl, "/api/v1/notifications?unread=true&limit=15", token)
                if (notifRes.statusCode == 401) {
                    keepScheduling = false
                } else if (notifRes.json != null) {
                    val items = extractArray(notifRes.json)
                    for (i in 0 until items.length()) {
                        val n = items.optJSONObject(i) ?: continue
                        val id = n.optString("id", "")
                        if (id.isBlank()) continue
                        val type = n.optString("type", "announcement")
                        val msg = n.optString("message", "").trim()
                        val className = n.optString("className", "").trim()
                        val key = "notif_$id"

                        if (!seeded && !isRecentIso(n.optString("createdAt", ""), nowMs, 24 * 60 * 60 * 1000L)) {
                            keysToSeed.add(key)
                            continue
                        }

                        val (senderLabel, routeModule) = inferNotificationSender(type, msg, role)
                        val body = if (className.isNotEmpty() && !msg.contains(className, ignoreCase = true)) {
                            "$msg ($className)"
                        } else {
                            msg
                        }
                        ZunaNotificationHelper.showNotification(
                            context = appCtx,
                            userId = userId,
                            uniqueKey = key,
                            title = senderLabel,
                            body = body,
                            senderLabel = "Zuna • $role Portal",
                            route = routeModule,
                            module = routeModule,
                            refId = id
                        )
                    }
                }

                // 2. Notices (/api/v1/notices)
                if (keepScheduling && noticesEnabled) {
                    val noticesRes = fetchJson(baseUrl, "/api/v1/notices?limit=15", token)
                    if (noticesRes.statusCode == 401) {
                        keepScheduling = false
                    } else if (noticesRes.json != null) {
                        val items = extractArray(noticesRes.json)
                        for (i in 0 until items.length()) {
                            val n = items.optJSONObject(i) ?: continue
                            val id = n.optString("id", "")
                            if (id.isBlank()) continue
                            val authorId = n.optString("authorId", "")
                            if (authorId == userId) continue
                            val audience = n.optString("audience", "all").lowercase(Locale.US)
                            if (role == "Teacher" && (audience == "parents" || audience == "specific_parents")) continue
                            if (role == "Student" && audience == "teachers") continue

                            val key = "notice_$id"
                            val createdAt = n.optString("createdAt", "")
                            if (!seeded && !isRecentIso(createdAt, nowMs, RECENT_WINDOW_MS)) {
                                keysToSeed.add(key)
                                continue
                            }

                            val noticeType = n.optString("type", "global").lowercase(Locale.US)
                            val authorName = n.optString("authorName", "").trim()
                            val senderRole = if (noticeType == "class") "Teacher" else "Admin"
                            val fromWho = if (authorName.isNotEmpty() && !authorName.equals("Administrator", true)) {
                                "From $senderRole ($authorName)"
                            } else {
                                "From $senderRole"
                            }
                            val title = "$fromWho • ${n.optString("title", "New Notice").ifBlank { "New Notice" }}"
                            val content = n.optString("message", "").ifBlank { n.optString("content", "Tap to view notice") }

                            ZunaNotificationHelper.showNotification(
                                context = appCtx,
                                userId = userId,
                                uniqueKey = key,
                                title = title,
                                body = content,
                                senderLabel = "$senderRole Notice",
                                route = "Noticeboard",
                                module = "Noticeboard",
                                noticeId = id
                            )
                        }
                    }
                }

                // 3. Direct Messages (/api/v1/chats/rooms) for Teacher & Parent/Student
                if (keepScheduling && messagesEnabled && (role == "Teacher" || role == "Student")) {
                    val roomsRes = fetchJson(baseUrl, "/api/v1/chats/rooms?limit=30", token)
                    if (roomsRes.statusCode == 401) {
                        keepScheduling = false
                    } else if (roomsRes.json != null) {
                        val rooms = extractArray(roomsRes.json)
                        for (i in 0 until rooms.length()) {
                            val r = rooms.optJSONObject(i) ?: continue
                            val roomId = r.optString("id", "")
                            if (roomId.isBlank()) continue
                            val unread = if (role == "Teacher") {
                                maxOf(r.optInt("unreadCountTeacher", 0), r.optInt("unreadCount_teacher", 0))
                            } else {
                                maxOf(r.optInt("unreadCountParent", 0), r.optInt("unreadCount_parent", 0))
                            }
                            if (unread <= 0) continue

                            val lastMsg = r.optString("lastMessage", "").trim()
                            val lastTime = r.optString("lastMessageTime", r.optString("updatedAt", ""))
                            val key = "dm_${role}_${roomId}_${lastTime}_${unread}"

                            val senderTitle = if (role == "Teacher") {
                                val pName = r.optString("parentName", "Parent").ifBlank { "Parent" }
                                val sName = r.optString("studentName", "").trim()
                                if (sName.isNotEmpty()) "From Parent • $pName ($sName)" else "From Parent • $pName"
                            } else {
                                val tName = r.optString("teacherName", "Teacher").ifBlank { "Teacher" }
                                "From Teacher • $tName"
                            }

                            ZunaNotificationHelper.showNotification(
                                context = appCtx,
                                userId = userId,
                                uniqueKey = key,
                                title = senderTitle,
                                body = formatChatPreview(lastMsg, unread),
                                senderLabel = if (role == "Teacher") "Parent Message" else "Teacher Message",
                                route = "Messages",
                                module = "Messages",
                                roomId = roomId
                            )
                        }
                    }
                }

                // 4. Role-specific alerts (Teacher class leaves, Admin pending leaves, Student homework)
                if (keepScheduling && role == "Teacher" && leavesEnabled) {
                    val lvRes = fetchJson(baseUrl, "/api/v1/staff/me/class-leaves?limit=20", token)
                    if (lvRes.json != null) {
                        val leaves = extractArray(lvRes.json)
                        for (i in 0 until leaves.length()) {
                            val lv = leaves.optJSONObject(i) ?: continue
                            val id = lv.optString("id", "")
                            val status = lv.optString("status", "pending").lowercase(Locale.US)
                            if (id.isBlank() || status != "pending") continue
                            val key = "t_st_leave_${id}_$status"
                            if (!seeded && !isRecentIso(lv.optString("createdAt", ""), nowMs, RECENT_WINDOW_MS)) {
                                keysToSeed.add(key)
                                continue
                            }
                            val sName = lv.optString("studentName", "Student").ifBlank { "Student" }
                            val lType = lv.optString("leaveType", "Leave").ifBlank { "Leave" }
                            ZunaNotificationHelper.showNotification(
                                context = appCtx,
                                userId = userId,
                                uniqueKey = key,
                                title = "From Parent • $sName",
                                body = "Submitted a $lType request: ${lv.optString("reason", "Pending your review")}",
                                senderLabel = "Leave Request",
                                route = "Leaves",
                                module = "Leaves",
                                refId = id
                            )
                        }
                    }
                } else if (keepScheduling && role == "Student" && homeworkEnabled) {
                    val hwRes = fetchJson(baseUrl, "/api/v1/homework?limit=15", token)
                    if (hwRes.json != null) {
                        val hws = extractArray(hwRes.json)
                        for (i in 0 until hws.length()) {
                            val hw = hws.optJSONObject(i) ?: continue
                            val id = hw.optString("id", "")
                            if (id.isBlank()) continue
                            val key = "hw_$id"
                            if (!seeded && !isRecentIso(hw.optString("createdAt", ""), nowMs, RECENT_WINDOW_MS)) {
                                keysToSeed.add(key)
                                continue
                            }
                            val tName = hw.optString("teacherName", "Teacher").ifBlank { "Teacher" }
                            val subject = hw.optString("subject", "").trim()
                            val hTitle = hw.optString("title", "New Homework").ifBlank { "New Homework" }
                            ZunaNotificationHelper.showNotification(
                                context = appCtx,
                                userId = userId,
                                uniqueKey = key,
                                title = "From Teacher ($tName) • Homework",
                                body = if (subject.isNotEmpty()) "$subject: $hTitle" else hTitle,
                                senderLabel = "Homework",
                                route = "Homework",
                                module = "Homework",
                                refId = id
                            )
                        }
                    }
                } else if (keepScheduling && role == "Admin" && leavesEnabled) {
                    val admLvRes = fetchJson(baseUrl, "/api/v1/leaves?limit=25", token)
                    if (admLvRes.json != null) {
                        val leaves = extractArray(admLvRes.json)
                        for (i in 0 until leaves.length()) {
                            val lv = leaves.optJSONObject(i) ?: continue
                            val id = lv.optString("id", "")
                            val status = lv.optString("status", "pending").lowercase(Locale.US)
                            if (id.isBlank() || status != "pending") continue
                            val key = "adm_leave_${id}_$status"
                            if (!seeded && !isRecentIso(lv.optString("createdAt", ""), nowMs, RECENT_WINDOW_MS)) {
                                keysToSeed.add(key)
                                continue
                            }
                            val applicantType = lv.optString("applicantType", "").lowercase(Locale.US)
                            val fromRole = if (applicantType.contains("staff") || applicantType.contains("teacher") || lv.has("staffId")) "Teacher" else "Parent"
                            val appName = lv.optString("applicantName", lv.optString("studentName", fromRole))
                            ZunaNotificationHelper.showNotification(
                                context = appCtx,
                                userId = userId,
                                uniqueKey = key,
                                title = "From $fromRole • $appName",
                                body = "Pending ${lv.optString("leaveType", "Leave")}: ${lv.optString("reason", "Needs approval")}",
                                senderLabel = "Approval Needed",
                                route = "Leaves",
                                module = "Leave Management",
                                refId = id
                            )
                        }
                    }
                }

                if (keysToSeed.isNotEmpty()) {
                    ZunaNotificationHelper.markKeysSeen(appCtx, userId, keysToSeed)
                }
                if (!seeded && keepScheduling) {
                    ZunaNotificationHelper.setBaselineSeeded(appCtx, userId, true)
                }
            } catch (_: Exception) {
            } finally {
                if (keepScheduling) {
                    ZunaNotificationHelper.scheduleNextBackgroundPoll(appCtx, 90_000L)
                }
                pendingResult.finish()
            }
        }.start()
    }

    private data class HttpRes(val statusCode: Int, val json: JSONObject?)

    private fun fetchJson(baseUrl: String, path: String, token: String): HttpRes {
        var conn: HttpURLConnection? = null
        return try {
            val url = URL("${baseUrl.trimEnd('/')}$path")
            conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 9000
                readTimeout = 9000
                setRequestProperty("Accept", "application/json")
                setRequestProperty("Authorization", "Bearer $token")
            }
            val code = conn.responseCode
            if (code !in 200..299) {
                return HttpRes(code, null)
            }
            val sb = StringBuilder()
            BufferedReader(InputStreamReader(conn.inputStream)).use { reader ->
                var line: String? = reader.readLine()
                while (line != null) {
                    sb.append(line)
                    line = reader.readLine()
                }
            }
            val raw = sb.toString().trim()
            val obj = if (raw.startsWith("[")) {
                JSONObject().put("data", JSONArray(raw))
            } else {
                JSONObject(raw)
            }
            HttpRes(code, obj)
        } catch (_: Exception) {
            HttpRes(0, null)
        } finally {
            conn?.disconnect()
        }
    }

    private fun extractArray(obj: JSONObject): JSONArray {
        val data = obj.opt("data")
        if (data is JSONArray) return data
        if (data is JSONObject) {
            for (k in listOf("items", "records", "rows", "results", "list", "notifications")) {
                val arr = data.optJSONArray(k)
                if (arr != null) return arr
            }
        }
        for (k in listOf("items", "records", "rows", "results", "list")) {
            val arr = obj.optJSONArray(k)
            if (arr != null) return arr
        }
        return JSONArray()
    }

    private fun formatChatPreview(lastMsg: String, unread: Int): String {
        val base = when {
            lastMsg.isBlank() -> "Sent a new message"
            lastMsg.contains("[voice", ignoreCase = true) || lastMsg.contains("audio", ignoreCase = true) -> "Sent a voice message"
            else -> lastMsg
        }
        return if (unread > 1) "$base ($unread unread)" else base
    }

    private fun inferNotificationSender(type: String, msg: String, recipientRole: String): Pair<String, String> {
        val lowerType = type.lowercase(Locale.US)
        val lowerMsg = msg.lowercase(Locale.US)
        return when {
            lowerType.contains("homework") -> "From Teacher • Homework" to "Homework"
            lowerType.contains("attendance") -> "From Teacher • Attendance" to "Attendance"
            lowerType.contains("absentee") -> "From School • Attendance Alert" to "Attendance"
            lowerType.contains("fee") -> "From Admin • Fee Reminder" to "Fees"
            lowerType.contains("ptm") -> "From Teacher • PTM Meeting" to "PTM Meetings"
            lowerType.contains("payroll") || lowerType.contains("salary") -> "From Admin • Payroll" to "Salary"
            lowerType.contains("leave") -> {
                if (lowerType.contains("approved") || lowerType.contains("rejected") || lowerMsg.contains("approved") || lowerMsg.contains("rejected")) {
                    "From Admin • Leave Update" to "Leaves"
                } else if (recipientRole == "Teacher" || lowerMsg.contains("student") || lowerMsg.contains("parent")) {
                    "From Parent • Leave Request" to "Leaves"
                } else {
                    "From Teacher/Parent • Leave Request" to "Leaves"
                }
            }
            lowerType.contains("announcement") -> "From Admin • Announcement" to "Noticeboard"
            else -> "From Zuna • School Alert" to "Notifications"
        }
    }

    private fun isRecentIso(isoStr: String, nowMs: Long, windowMs: Long): Boolean {
        if (isoStr.isBlank()) return false
        val patterns = listOf(
            "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",
            "yyyy-MM-dd'T'HH:mm:ss'Z'",
            "yyyy-MM-dd'T'HH:mm:ss.SSSXXX",
            "yyyy-MM-dd'T'HH:mm:ssXXX"
        )
        for (p in patterns) {
            try {
                val sdf = SimpleDateFormat(p, Locale.US)
                sdf.timeZone = TimeZone.getTimeZone("UTC")
                val dt = sdf.parse(isoStr)
                if (dt != null) {
                    val diff = nowMs - dt.time
                    return diff in -60_000L..windowMs
                }
            } catch (_: Exception) { }
        }
        return false
    }
}
