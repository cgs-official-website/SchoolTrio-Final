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
                val studentClassId = session.optString("studentClassId", "")
                val studentSectionId = session.optString("studentSectionId", "")
                val studentIdsJson = session.optString("studentIdsJson", "")
                val studentIdSet = HashSet<String>().apply {
                    if (studentId.isNotBlank()) add(studentId)
                    if (studentIdsJson.isNotBlank()) {
                        try {
                            val arr = JSONArray(studentIdsJson)
                            for (idx in 0 until arr.length()) {
                                val s = arr.optString(idx, "").trim()
                                if (s.isNotBlank()) add(s)
                            }
                        } catch (_: Exception) { }
                    }
                }
                val noticesEnabled = session.optBoolean("noticesEnabled", true)
                val messagesEnabled = session.optBoolean("messagesEnabled", true)
                val homeworkEnabled = session.optBoolean("homeworkEnabled", true)
                val leavesEnabled = session.optBoolean("leavesEnabled", true)
                val payrollEnabled = session.optBoolean("payrollEnabled", true)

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

                // 2. Notices (/api/v1/notices) — Admin global/targeted & Teacher class notices
                if (keepScheduling && noticesEnabled) {
                    val noticesRes = fetchJson(baseUrl, "/api/v1/notices?limit=20", token)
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
                            val noticeType = n.optString("type", "global").lowercase(Locale.US)
                            if (role == "Teacher" && (audience == "parents" || audience == "specific_parents")) continue
                            if (role == "Student") {
                                if (audience == "teachers") continue
                                if (audience == "specific_parents") {
                                    val targets = n.optJSONArray("targetStudentIds")
                                        ?: n.optJSONObject("attachments")?.optJSONArray("targetStudentIds")
                                    var matched = false
                                    if (targets != null && studentIdSet.isNotEmpty()) {
                                        for (ti in 0 until targets.length()) {
                                            if (studentIdSet.contains(targets.optString(ti, "").trim())) {
                                                matched = true
                                                break
                                            }
                                        }
                                    }
                                    if (!matched) continue
                                }
                                if (noticeType == "class") {
                                    val nClassId = n.optString("classId", "")
                                    val nSectionId = n.optString("sectionId", "")
                                    if (studentClassId.isNotBlank() && nClassId.isNotBlank() && nClassId != studentClassId) continue
                                    if (studentSectionId.isNotBlank() && nSectionId.isNotBlank() && nSectionId != studentSectionId) continue
                                }
                            }

                            val createdAt = n.optString("createdAt", "")
                            val updatedAt = n.optString("updatedAt", "")
                            val stamp = updatedAt.ifBlank { createdAt }
                            val key = "notice_${id}_$stamp"
                            if (!seeded && !isRecentIso(stamp, nowMs, RECENT_WINDOW_MS)) {
                                keysToSeed.add(key)
                                continue
                            }

                            val authorName = n.optString("authorName", "").trim()
                            val senderRole = if (noticeType == "class") "Teacher" else "Admin"
                            val fromWho = if (authorName.isNotEmpty() && !authorName.equals("Administrator", true) && !authorName.equals("Admin User", true)) {
                                "From $senderRole ($authorName)"
                            } else {
                                "From $senderRole"
                            }
                            val urgentTag = if (n.optString("priority", "") == "high") "[URGENT] " else ""
                            val isEdited = updatedAt.isNotBlank() && createdAt.isNotBlank() && updatedAt != createdAt
                            val title = "$fromWho • $urgentTag${if (isEdited) "(Updated) " else ""}${n.optString("title", "New Notice").ifBlank { "New Notice" }}"
                            val content = n.optString("message", "").ifBlank { n.optString("content", "Tap to view notice") }

                            ZunaNotificationHelper.showNotification(
                                context = appCtx,
                                userId = userId,
                                uniqueKey = key,
                                title = title,
                                body = content,
                                senderLabel = if (noticeType == "class") "Class Notice" else "School Notice",
                                route = "Noticeboard",
                                module = "Noticeboard",
                                noticeId = id
                            )
                        }
                    }
                }

                // 3. Direct Messages (/api/v1/chats/rooms) for Teacher, Student & Admin
                if (keepScheduling && messagesEnabled) {
                    val roomsRes = fetchJson(baseUrl, "/api/v1/chats/rooms?limit=30", token)
                    if (roomsRes.statusCode == 401) {
                        keepScheduling = false
                    } else if (roomsRes.json != null) {
                        val rooms = extractArray(roomsRes.json)
                        for (i in 0 until rooms.length()) {
                            val r = rooms.optJSONObject(i) ?: continue
                            val roomId = r.optString("id", "")
                            if (roomId.isBlank()) continue
                            val unread = when (role) {
                                "Teacher" -> maxOf(r.optInt("unreadCountTeacher", 0), r.optInt("unreadCount_teacher", 0))
                                "Student" -> maxOf(r.optInt("unreadCountParent", 0), r.optInt("unreadCount_parent", 0))
                                else -> maxOf(r.optInt("unreadCountAdmin", 0), r.optInt("unreadCount_admin", 0), r.optInt("unreadCount", 0))
                            }
                            if (unread <= 0) continue

                            val lastMsg = r.optString("lastMessage", "").trim()
                            val lastTime = r.optString("lastMessageTime", r.optString("updatedAt", ""))
                            val key = "dm_${role}_${roomId}_${lastTime}_${unread}"

                            val senderTitle = when (role) {
                                "Teacher" -> {
                                    val pName = r.optString("parentName", "Parent").ifBlank { "Parent" }
                                    val sName = r.optString("studentName", "").trim()
                                    if (sName.isNotEmpty()) "From Parent • $pName ($sName)" else "From Parent • $pName"
                                }
                                "Student" -> {
                                    val tName = r.optString("teacherName", "Teacher").ifBlank { "Teacher" }
                                    "From Teacher • $tName"
                                }
                                else -> {
                                    val name = r.optString("senderName", r.optString("parentName", r.optString("teacherName", "School User"))).ifBlank { "School User" }
                                    "New Message • $name"
                                }
                            }

                            ZunaNotificationHelper.showNotification(
                                context = appCtx,
                                userId = userId,
                                uniqueKey = key,
                                title = senderTitle,
                                body = formatChatPreview(lastMsg, unread),
                                senderLabel = if (role == "Teacher") "Parent Message" else if (role == "Student") "Teacher Message" else "Direct Message",
                                route = "Messages",
                                module = "Messages",
                                roomId = roomId
                            )
                        }
                    }

                    // 3b. Broadcast Channels (/api/v1/chats/channels)
                    val chRes = fetchJson(baseUrl, "/api/v1/chats/channels?limit=10", token)
                    if (chRes.json != null) {
                        val channels = extractArray(chRes.json)
                        val maxCh = minOf(channels.length(), 5)
                        for (i in 0 until maxCh) {
                            val ch = channels.optJSONObject(i) ?: continue
                            val chId = ch.optString("id", "")
                            if (chId.isBlank()) continue
                            val postsRes = fetchJson(baseUrl, "/api/v1/chats/channels/$chId/posts?limit=3", token)
                            if (postsRes.json == null) continue
                            val posts = extractArray(postsRes.json)
                            if (posts.length() == 0) continue
                            val latest = posts.optJSONObject(posts.length() - 1) ?: posts.optJSONObject(0) ?: continue
                            val postId = latest.optString("id", "")
                            if (postId.isBlank()) continue
                            val sId = latest.optString("senderId", "")
                            val aId = latest.optString("authorId", "")
                            if (sId == userId || aId == userId) continue

                            val chKey = "chpost_$postId"
                            val postCreatedAt = latest.optString("createdAt", "")
                            if (!seeded && !isRecentIso(postCreatedAt, nowMs, RECENT_WINDOW_MS)) {
                                keysToSeed.add(chKey)
                                continue
                            }
                            val sName = latest.optString("senderName", latest.optString("authorName", "")).trim()
                            val sRole = latest.optString("senderRole", latest.optString("authorRole", "Teacher")).trim().ifBlank { "Teacher" }
                            val chName = ch.optString("name", "Channel").ifBlank { "Channel" }
                            val msgText = latest.optString("text", latest.optString("message", latest.optString("content", ""))).trim()
                            ZunaNotificationHelper.showNotification(
                                context = appCtx,
                                userId = userId,
                                uniqueKey = chKey,
                                title = "From $sRole${if (sName.isNotEmpty()) " ($sName)" else ""} • #$chName",
                                body = formatChatPreview(msgText, 1),
                                senderLabel = "Broadcast Channel",
                                route = "Messages",
                                module = "Messages",
                                refId = chId
                            )
                        }
                    }
                }

                // 4. Role-specific alerts (Teacher, Parent/Student, Admin)
                if (keepScheduling && role == "Teacher") {
                    if (leavesEnabled) {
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

                        val myLvRes = fetchJson(baseUrl, "/api/v1/leaves/my-leaves", token)
                        if (myLvRes.json != null) {
                            val myLeaves = extractArray(myLvRes.json)
                            for (i in 0 until myLeaves.length()) {
                                val lv = myLeaves.optJSONObject(i) ?: continue
                                val id = lv.optString("id", "")
                                val status = lv.optString("status", "").lowercase(Locale.US)
                                if (id.isBlank() || status.isBlank() || status == "pending") continue
                                val key = "t_mylv_${id}_$status"
                                val stamp = lv.optString("updatedAt", lv.optString("createdAt", ""))
                                if (!seeded && !isRecentIso(stamp, nowMs, RECENT_WINDOW_MS)) {
                                    keysToSeed.add(key)
                                    continue
                                }
                                val pretty = status.replaceFirstChar { it.uppercaseChar() }
                                ZunaNotificationHelper.showNotification(
                                    context = appCtx,
                                    userId = userId,
                                    uniqueKey = key,
                                    title = "From Admin • Leave $pretty",
                                    body = "Your ${lv.optString("leaveType", "Leave")} application was $status.",
                                    senderLabel = "Leave Decision",
                                    route = "Leaves",
                                    module = "Leaves",
                                    refId = id
                                )
                            }
                        }
                    }

                    // Payslips Released (/api/v1/hr-payroll/my-salary)
                    if (payrollEnabled) {
                        val payRes = fetchJson(baseUrl, "/api/v1/hr-payroll/my-salary", token)
                        if (payRes.json != null) {
                            val slips = extractArray(payRes.json)
                            for (i in 0 until slips.length()) {
                                val slip = slips.optJSONObject(i) ?: continue
                                val id = slip.optString("id", "")
                                if (id.isBlank()) continue
                                val stamp = slip.optString("updatedAt", slip.optString("paidAt", slip.optString("createdAt", "")))
                                val status = slip.optString("status", "released")
                                val key = "t_payslip_${id}_$stamp"
                                if (!seeded && !isRecentIso(stamp, nowMs, RECENT_WINDOW_MS)) {
                                    keysToSeed.add(key)
                                    continue
                                }
                                val month = slip.optString("month", "Salary").ifBlank { "Salary" }
                                val year = slip.optString("year", "").trim()
                                val netVal = slip.optDouble("netPay", slip.optDouble("netSalary", -1.0))
                                val netTxt = if (netVal > 0) " (Net Rs.${netVal.toLong()})" else ""
                                ZunaNotificationHelper.showNotification(
                                    context = appCtx,
                                    userId = userId,
                                    uniqueKey = key,
                                    title = "From Admin • Payslip Released",
                                    body = "$month${if (year.isNotEmpty()) " $year" else ""} payslip is available ($status)$netTxt.",
                                    senderLabel = "My Salary",
                                    route = "My Salary",
                                    module = "My Salary",
                                    refId = id
                                )
                            }
                        }
                    }
                } else if (keepScheduling && role == "Student") {
                    if (homeworkEnabled) {
                        val hwPath = if (studentId.isNotBlank()) "/api/v1/students/$studentId/homework?limit=15" else "/api/v1/homework?limit=15"
                        var hwRes = fetchJson(baseUrl, hwPath, token)
                        if (hwRes.json == null && studentId.isNotBlank()) {
                            hwRes = fetchJson(baseUrl, "/api/v1/homework?limit=15", token)
                        }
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
                    }

                    // Report Cards Published (/api/v1/report-cards/student/:studentId)
                    if (studentId.isNotBlank()) {
                        val rcRes = fetchJson(baseUrl, "/api/v1/report-cards/student/$studentId?limit=15", token)
                        if (rcRes.json != null) {
                            val rcs = extractArray(rcRes.json)
                            for (i in 0 until rcs.length()) {
                                val rc = rcs.optJSONObject(i) ?: continue
                                val id = rc.optString("id", "")
                                if (id.isBlank()) continue
                                val stamp = rc.optString("publishedAt", rc.optString("updatedAt", rc.optString("createdAt", "")))
                                val key = "rc_${id}_$stamp"
                                if (!seeded && !isRecentIso(stamp, nowMs, RECENT_WINDOW_MS)) {
                                    keysToSeed.add(key)
                                    continue
                                }
                                val examName = rc.optString("title", rc.optString("examName", "")).ifBlank {
                                    rc.optJSONObject("examination")?.optString("name", "Exam") ?: "Exam"
                                }
                                val grade = rc.optString("overallGrade", rc.optJSONObject("grades")?.optString("overallGrade", "") ?: "")
                                val gradeTxt = if (grade.isNotBlank()) " — Grade $grade" else ""
                                ZunaNotificationHelper.showNotification(
                                    context = appCtx,
                                    userId = userId,
                                    uniqueKey = key,
                                    title = "From Admin • Report Card Published",
                                    body = "$examName report card is ready to view & download$gradeTxt.",
                                    senderLabel = "Report Card",
                                    route = "Report Card",
                                    module = "Report Card",
                                    refId = id
                                )
                            }
                        }

                        // Academic Resources (/api/v1/academic-resources/student/:studentId)
                        val resRes = fetchJson(baseUrl, "/api/v1/academic-resources/student/$studentId?page=1&limit=15", token)
                        if (resRes.json != null) {
                            val items = extractArray(resRes.json)
                            for (i in 0 until items.length()) {
                                val r = items.optJSONObject(i) ?: continue
                                val id = r.optString("id", "")
                                if (id.isBlank()) continue
                                val key = "res_$id"
                                if (!seeded && !isRecentIso(r.optString("createdAt", ""), nowMs, RECENT_WINDOW_MS)) {
                                    keysToSeed.add(key)
                                    continue
                                }
                                val subj = r.optString("subjectName", r.optString("subject", "")).trim()
                                val rTitle = r.optString("title", "New study material").ifBlank { "New study material" }
                                ZunaNotificationHelper.showNotification(
                                    context = appCtx,
                                    userId = userId,
                                    uniqueKey = key,
                                    title = "From Teacher • Study Resource",
                                    body = if (subj.isNotEmpty()) "$subj: $rTitle" else rTitle,
                                    senderLabel = "Resources",
                                    route = "Resources",
                                    module = "Resources",
                                    refId = id
                                )
                            }
                        }

                        // Fee Invoices (/api/v1/students/:studentId/invoices)
                        val invRes = fetchJson(baseUrl, "/api/v1/students/$studentId/invoices?limit=15", token)
                        if (invRes.json != null) {
                            val invs = extractArray(invRes.json)
                            for (i in 0 until invs.length()) {
                                val inv = invs.optJSONObject(i) ?: continue
                                val id = inv.optString("id", "")
                                if (id.isBlank()) continue
                                val status = inv.optString("status", "pending").lowercase(Locale.US)
                                if (status == "cancelled") continue
                                val key = "fee_inv_${id}_$status"
                                val stamp = inv.optString("updatedAt", inv.optString("createdAt", ""))
                                if (!seeded && !isRecentIso(stamp, nowMs, RECENT_WINDOW_MS)) {
                                    keysToSeed.add(key)
                                    continue
                                }
                                val fTitle = inv.optString("title", inv.optString("feeType", "Fee Invoice")).ifBlank { "Fee Invoice" }
                                ZunaNotificationHelper.showNotification(
                                    context = appCtx,
                                    userId = userId,
                                    uniqueKey = key,
                                    title = if (status == "paid") "From Admin • Fee Paid" else "From Admin • Fee Invoice ($status)",
                                    body = "$fTitle — status: ${status.replaceFirstChar { it.uppercaseChar() }}",
                                    senderLabel = "Fees & Payments",
                                    route = "Fees & Payments",
                                    module = "Fees & Payments",
                                    refId = id
                                )
                            }
                        }

                        // Student Leave Decisions
                        if (leavesEnabled) {
                            val stLvRes = fetchJson(baseUrl, "/api/v1/students/$studentId/leaves", token)
                            if (stLvRes.json != null) {
                                val leaves = extractArray(stLvRes.json)
                                for (i in 0 until leaves.length()) {
                                    val lv = leaves.optJSONObject(i) ?: continue
                                    val id = lv.optString("id", "")
                                    val status = lv.optString("status", "").lowercase(Locale.US)
                                    if (id.isBlank() || status.isBlank() || status == "pending") continue
                                    val key = "st_leave_${id}_$status"
                                    val stamp = lv.optString("updatedAt", lv.optString("createdAt", ""))
                                    if (!seeded && !isRecentIso(stamp, nowMs, RECENT_WINDOW_MS)) {
                                        keysToSeed.add(key)
                                        continue
                                    }
                                    val pretty = status.replaceFirstChar { it.uppercaseChar() }
                                    ZunaNotificationHelper.showNotification(
                                        context = appCtx,
                                        userId = userId,
                                        uniqueKey = key,
                                        title = "From Teacher / Admin • Leave $pretty",
                                        body = "Leave request (${lv.optString("leaveType", "Leave")}) has been $status.",
                                        senderLabel = "Leave Status",
                                        route = "Leave Requests",
                                        module = "Leave Requests",
                                        refId = id
                                    )
                                }
                            }
                        }

                        // PTM Meetings
                        val ptmRes = fetchJson(baseUrl, "/api/v1/ptm/student/$studentId", token)
                        if (ptmRes.json != null) {
                            val ptms = extractArray(ptmRes.json)
                            for (i in 0 until ptms.length()) {
                                val ptm = ptms.optJSONObject(i) ?: continue
                                val id = ptm.optString("id", "")
                                if (id.isBlank()) continue
                                val key = "st_ptm_$id"
                                if (!seeded && !isRecentIso(ptm.optString("createdAt", ""), nowMs, RECENT_WINDOW_MS)) {
                                    keysToSeed.add(key)
                                    continue
                                }
                                ZunaNotificationHelper.showNotification(
                                    context = appCtx,
                                    userId = userId,
                                    uniqueKey = key,
                                    title = "From Teacher • ${ptm.optString("title", "PTM Scheduled").ifBlank { "PTM Scheduled" }}",
                                    body = "Meeting on ${ptm.optString("date", "Upcoming")} ${ptm.optString("time", ptm.optString("timeSlot", ""))}".trim(),
                                    senderLabel = "PTM Meeting",
                                    route = "PTM Meetings",
                                    module = "PTM Meetings",
                                    refId = id
                                )
                            }
                        }
                    }

                    // Assessments / Grades (/api/v1/assessments)
                    val assessPath = if (studentClassId.isNotBlank()) "/api/v1/assessments?limit=15&classId=$studentClassId" else "/api/v1/assessments?limit=15"
                    val assRes = fetchJson(baseUrl, assessPath, token)
                    if (assRes.json != null) {
                        val assesses = extractArray(assRes.json)
                        for (i in 0 until assesses.length()) {
                            val a = assesses.optJSONObject(i) ?: continue
                            val id = a.optString("id", "")
                            if (id.isBlank()) continue
                            val status = a.optString("status", "")
                            val key = "assess_${id}_$status"
                            val stamp = a.optString("updatedAt", a.optString("createdAt", ""))
                            if (!seeded && !isRecentIso(stamp, nowMs, RECENT_WINDOW_MS)) {
                                keysToSeed.add(key)
                                continue
                            }
                            val aName = a.optString("name", a.optString("title", "Assessment")).ifBlank { "Assessment" }
                            val subj = a.optString("subject", a.optString("subjectName", "")).trim()
                            ZunaNotificationHelper.showNotification(
                                context = appCtx,
                                userId = userId,
                                uniqueKey = key,
                                title = "From Teacher • Grade / Assessment Update",
                                body = if (subj.isNotEmpty()) "$subj: $aName" else aName,
                                senderLabel = "Performance",
                                route = "Performance",
                                module = "Performance",
                                refId = id
                            )
                        }
                    }

                    // Performance Trend Status (/api/v1/parents/me/children)
                    if (studentId.isNotBlank()) {
                        val chldRes = fetchJson(baseUrl, "/api/v1/parents/me/children", token)
                        if (chldRes.json != null) {
                            val kids = extractArray(chldRes.json)
                            for (i in 0 until kids.length()) {
                                val st = kids.optJSONObject(i) ?: continue
                                val sid = st.optString("id", st.optString("studentId", ""))
                                if (sid != studentId) continue
                                val perfStatus = st.optString("performanceStatus", st.optJSONObject("customData")?.optString("performanceStatus", "") ?: "").trim()
                                if (perfStatus.isBlank()) continue
                                val key = "st_perf_${sid}_${perfStatus.lowercase(Locale.US)}"
                                if (!seeded) {
                                    keysToSeed.add(key)
                                    continue
                                }
                                val sName = st.optString("firstName", st.optString("name", "Your child")).ifBlank { "Your child" }
                                val prettyPerf = perfStatus.replaceFirstChar { it.uppercaseChar() }
                                ZunaNotificationHelper.showNotification(
                                    context = appCtx,
                                    userId = userId,
                                    uniqueKey = key,
                                    title = "From Teacher • Performance Trend Updated",
                                    body = "$sName's performance trend status is now $prettyPerf.",
                                    senderLabel = "Performance",
                                    route = "Performance",
                                    module = "Performance",
                                    refId = sid
                                )
                            }
                        }
                    }
                } else if (keepScheduling && role == "Admin") {
                    if (leavesEnabled) {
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

                    val cmpRes = fetchJson(baseUrl, "/api/v1/complaints?limit=15", token)
                    if (cmpRes.json != null) {
                        val cmps = extractArray(cmpRes.json)
                        for (i in 0 until cmps.length()) {
                            val c = cmps.optJSONObject(i) ?: continue
                            val id = c.optString("id", "")
                            val status = c.optString("status", "open").lowercase(Locale.US)
                            if (id.isBlank() || status == "resolved" || status == "closed") continue
                            val key = "adm_cmp_$id"
                            if (!seeded && !isRecentIso(c.optString("createdAt", ""), nowMs, RECENT_WINDOW_MS)) {
                                keysToSeed.add(key)
                                continue
                            }
                            ZunaNotificationHelper.showNotification(
                                context = appCtx,
                                userId = userId,
                                uniqueKey = key,
                                title = "From School User • Complaint",
                                body = c.optString("title", c.optString("subject", c.optString("description", "New complaint submitted"))),
                                senderLabel = "Complaints Desk",
                                route = "Complaints",
                                module = "Complaints",
                                refId = id
                            )
                        }
                    }

                    val tkRes = fetchJson(baseUrl, "/api/v1/support-tickets?limit=15", token)
                    if (tkRes.json != null) {
                        val tks = extractArray(tkRes.json)
                        for (i in 0 until tks.length()) {
                            val tk = tks.optJSONObject(i) ?: continue
                            val id = tk.optString("id", "")
                            if (id.isBlank()) continue
                            val key = "adm_tk_$id"
                            if (!seeded && !isRecentIso(tk.optString("createdAt", ""), nowMs, RECENT_WINDOW_MS)) {
                                keysToSeed.add(key)
                                continue
                            }
                            ZunaNotificationHelper.showNotification(
                                context = appCtx,
                                userId = userId,
                                uniqueKey = key,
                                title = "From School User • Support Ticket",
                                body = tk.optString("subject", tk.optString("title", tk.optString("description", "New support ticket"))),
                                senderLabel = "Support Desk",
                                route = "Support",
                                module = "Support Tickets",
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
                    ZunaNotificationHelper.scheduleNextBackgroundPoll(appCtx, 45_000L)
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
            for (k in listOf("items", "records", "rows", "results", "list", "notifications", "reportCards", "resources", "invoices", "homework", "leaves", "assessments", "payrolls", "slips", "children", "students", "meetings", "rooms", "channels", "posts", "tickets", "complaints")) {
                val arr = data.optJSONArray(k)
                if (arr != null) return arr
            }
        }
        for (k in listOf("items", "records", "rows", "results", "list", "reportCards", "resources", "invoices", "homework", "leaves", "assessments", "payrolls", "children", "students", "meetings", "rooms", "channels", "posts")) {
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
            lowerType.contains("resource") -> "From Teacher • Study Resource" to "Resources"
            lowerType.contains("report") -> "From Admin • Report Card Published" to "Report Card"
            lowerType.contains("grade") || lowerType.contains("assess") || lowerType.contains("performance") -> "From Teacher • Exam & Performance" to "Performance"
            lowerType.contains("attendance") -> "From Teacher • Attendance" to "Attendance"
            lowerType.contains("absentee") -> "From School • Attendance Alert" to "Attendance"
            lowerType.contains("fee") -> "From Admin • Fee Reminder" to "Fees & Payments"
            lowerType.contains("ptm") -> "From Teacher • PTM Meeting" to "PTM Meetings"
            lowerType.contains("payroll") || lowerType.contains("salary") || lowerType.contains("payslip") -> "From Admin • Payslip Released" to "My Salary"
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
