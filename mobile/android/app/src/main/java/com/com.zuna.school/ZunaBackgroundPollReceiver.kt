package com.zuna.school

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.webkit.CookieManager
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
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
        val initialToken = session.optStr("token")
        val userId = session.optStr("userId")
        val baseUrl = session.optStr("baseUrl")
        val pushEnabled = session.optBoolean("pushEnabled", true)

        if (initialToken.isBlank() || userId.isBlank() || baseUrl.isBlank() || !pushEnabled) {
            return
        }

        if (action == Intent.ACTION_BOOT_COMPLETED) {
            ZunaNotificationHelper.scheduleNextBackgroundPoll(appCtx, 15_000L)
            return
        }

        val pendingResult = goAsync()
        Thread {
            var keepScheduling = true
            var activeToken = initialToken
            var refreshedThisCycle = false

            fun authorizedGet(path: String): HttpRes {
                var res = fetchJson(baseUrl, path, activeToken)
                if (res.statusCode == 401 && !refreshedThisCycle) {
                    refreshedThisCycle = true
                    val refreshOutcome = tryRefreshToken(appCtx, baseUrl)
                    if (refreshOutcome.newToken.isNotBlank()) {
                        activeToken = refreshOutcome.newToken
                        res = fetchJson(baseUrl, path, activeToken)
                    } else if (refreshOutcome.revoked) {
                        keepScheduling = false
                    }
                }
                return res
            }

            try {
                val role = session.optStr("role").ifBlank { "Student" }
                val studentId = session.optStr("studentId")
                val studentClassId = session.optStr("studentClassId")
                val studentSectionId = session.optStr("studentSectionId")
                val studentIdsJson = session.optStr("studentIdsJson")
                val studentIdSet = HashSet<String>().apply {
                    if (studentId.isNotBlank()) add(studentId)
                    if (studentIdsJson.isNotBlank()) {
                        try {
                            val arr = JSONArray(studentIdsJson)
                            for (idx in 0 until arr.length()) {
                                val s = arr.optString(idx, "").trim()
                                if (s.isNotBlank() && !s.equals("null", true)) add(s)
                            }
                        } catch (_: Exception) { }
                    }
                }
                val noticesEnabled = session.optBoolean("noticesEnabled", true)
                val messagesEnabled = session.optBoolean("messagesEnabled", true)
                val homeworkEnabled = session.optBoolean("homeworkEnabled", true)
                val leavesEnabled = session.optBoolean("leavesEnabled", true)
                val payrollEnabled = session.optBoolean("payrollEnabled", true)

                val seedIdentity = if (role == "Student") {
                    if (studentId.isNotBlank()) "${userId}__st_$studentId" else ""
                } else {
                    userId
                }
                val seeded = if (seedIdentity.isNotBlank()) {
                    ZunaNotificationHelper.isBaselineSeeded(appCtx, seedIdentity)
                } else {
                    false
                }
                val nowMs = System.currentTimeMillis()
                val keysToSeed = ArrayList<String>()

                // 1. Canonical backend notifications (/api/v1/notifications?unread=true)
                val notifRes = authorizedGet("/api/v1/notifications?unread=true&limit=20")
                if (notifRes.json != null) {
                    val items = extractArray(notifRes.json)
                    for (i in 0 until items.length()) {
                        val n = items.optJSONObject(i) ?: continue
                        val id = n.optStr("id")
                        if (id.isBlank()) continue
                        val type = n.optStr("type").ifBlank { "announcement" }
                        val lowerType = type.lowercase(Locale.US)
                        val msg = n.optStr("message")
                        // Academic resource alerts have a dedicated direct poller with Resources route
                        if (role == "Student" && studentId.isNotBlank() && lowerType.contains("resource")) {
                            continue
                        }
                        if (lowerType.contains("leave") && !leavesEnabled) {
                            continue
                        }
                        if (role == "Teacher" && leavesEnabled && lowerType == "leave" &&
                            (msg.contains("leave approved", ignoreCase = true) || msg.contains("leave rejected", ignoreCase = true) || msg.contains("was approved", ignoreCase = true) || msg.contains("was rejected", ignoreCase = true))) {
                            continue
                        }
                        if (role == "Teacher" && payrollEnabled && (lowerType == "payslip_released" || lowerType.contains("payslip"))) {
                            continue
                        }
                        val className = n.optStr("className")
                        val key = "notif_$id"

                        if (!seeded && !isRecentIso(n.optStr("createdAt"), nowMs, 24 * 60 * 60 * 1000L)) {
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

                // 2. Notices (/api/v1/notices) — stable notice_<id> dedup so views/updates do not spam duplicates
                if (keepScheduling && noticesEnabled) {
                    val noticesRes = authorizedGet("/api/v1/notices?limit=25")
                    if (noticesRes.json != null) {
                        val items = extractArray(noticesRes.json)
                        for (i in 0 until items.length()) {
                            val n = items.optJSONObject(i) ?: continue
                            val id = n.optStr("id")
                            if (id.isBlank()) continue
                            val authorId = n.optStr("authorId")
                            if (authorId == userId) continue
                            val audience = n.optStr("audience").ifBlank { "all" }.lowercase(Locale.US)
                            val noticeType = n.optStr("type").ifBlank { "global" }.lowercase(Locale.US)
                            if (role == "Teacher" && (audience == "parents" || audience == "specific_parents")) continue
                            if (role == "Student") {
                                if (audience == "teachers") continue
                                if (audience == "specific_parents") {
                                    val targets = n.optJSONArray("targetStudentIds")
                                        ?: n.optJSONObject("attachments")?.optJSONArray("targetStudentIds")
                                    var matched = false
                                    if (targets != null && studentIdSet.isNotEmpty()) {
                                        for (ti in 0 until targets.length()) {
                                            val tid = targets.optString(ti, "").trim()
                                            if (tid.isNotBlank() && studentIdSet.contains(tid)) {
                                                matched = true
                                                break
                                            }
                                        }
                                    }
                                    if (!matched) continue
                                }
                                if (noticeType == "class") {
                                    val nClassId = n.optStr("classId")
                                    val nSectionId = n.optStr("sectionId")
                                    if (studentClassId.isNotBlank() && nClassId.isNotBlank() && nClassId != studentClassId) continue
                                    if (studentSectionId.isNotBlank() && nSectionId.isNotBlank() && nSectionId != studentSectionId) continue
                                }
                            }

                            val createdAt = n.optStr("createdAt")
                            val key = "notice_$id"
                            if (!seeded && !isRecentIso(createdAt, nowMs, RECENT_WINDOW_MS)) {
                                keysToSeed.add(key)
                                continue
                            }

                            val authorName = n.optStr("authorName")
                            val senderRole = if (noticeType == "class") "Teacher" else "Admin"
                            val fromWho = if (authorName.isNotEmpty() && !authorName.equals("Administrator", true) && !authorName.equals("Admin User", true)) {
                                "From $senderRole ($authorName)"
                            } else {
                                "From $senderRole"
                            }
                            val urgentTag = if (n.optStr("priority") == "high") "[URGENT] " else ""
                            val title = "$fromWho • $urgentTag${n.optStr("title").ifBlank { "New Notice" }}"
                            val content = n.optStr("message").ifBlank { n.optStr("content").ifBlank { "Tap to view notice" } }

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
                    val roomsRes = authorizedGet("/api/v1/chats/rooms?limit=30")
                    if (roomsRes.json != null) {
                        val rooms = extractArray(roomsRes.json)
                        for (i in 0 until rooms.length()) {
                            val r = rooms.optJSONObject(i) ?: continue
                            val roomId = r.optStr("id")
                            if (roomId.isBlank()) continue
                            val unread = when (role) {
                                "Teacher" -> maxOf(r.optInt("unreadCountTeacher", 0), r.optInt("unreadCount_teacher", 0))
                                "Student" -> maxOf(r.optInt("unreadCountParent", 0), r.optInt("unreadCount_parent", 0))
                                else -> maxOf(r.optInt("unreadCountAdmin", 0), r.optInt("unreadCount_admin", 0), r.optInt("unreadCount", 0))
                            }
                            if (unread <= 0) continue

                            val lastMsg = r.optStr("lastMessage")
                            val lastTime = r.optStr("lastMessageTime")
                            val msgSig = r.optStr("lastMessageId").ifBlank { "${lastTime}_${lastMsg.take(48)}" }
                            val key = "dm_${role}_${roomId}_$msgSig"

                            val senderTitle = when (role) {
                                "Teacher" -> {
                                    val pName = r.optStr("parentName").ifBlank { "Parent" }
                                    val sName = r.optStr("studentName")
                                    if (sName.isNotEmpty()) "From Parent • $pName ($sName)" else "From Parent • $pName"
                                }
                                "Student" -> {
                                    val tName = r.optStr("teacherName").ifBlank { "Teacher" }
                                    "From Teacher • $tName"
                                }
                                else -> {
                                    val name = r.optStr("senderName")
                                        .ifBlank { r.optStr("parentName") }
                                        .ifBlank { r.optStr("teacherName") }
                                        .ifBlank { "School User" }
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
                    if (role == "Teacher" || role == "Student") {
                        val chRes = authorizedGet("/api/v1/chats/channels?limit=10")
                        if (chRes.json != null) {
                            val channels = extractArray(chRes.json)
                            val maxCh = minOf(channels.length(), 4)
                            for (i in 0 until maxCh) {
                                val ch = channels.optJSONObject(i) ?: continue
                                val chId = ch.optStr("id")
                                if (chId.isBlank()) continue
                                val postsRes = authorizedGet("/api/v1/chats/channels/$chId/posts?limit=3")
                                if (postsRes.json == null) continue
                                val posts = extractArray(postsRes.json)
                                if (posts.length() == 0) continue
                                val latest = posts.optJSONObject(posts.length() - 1) ?: posts.optJSONObject(0) ?: continue
                                val postId = latest.optStr("id")
                                if (postId.isBlank()) continue
                                val sId = latest.optStr("senderId")
                                val aId = latest.optStr("authorId")
                                if (sId == userId || aId == userId) continue

                                val chKey = "chpost_$postId"
                                val postCreatedAt = latest.optStr("createdAt")
                                if (!seeded && !isRecentIso(postCreatedAt, nowMs, RECENT_WINDOW_MS)) {
                                    keysToSeed.add(chKey)
                                    continue
                                }
                                val sName = latest.optStr("senderName").ifBlank { latest.optStr("authorName") }
                                val sRole = latest.optStr("senderRole").ifBlank { latest.optStr("authorRole") }.ifBlank { "Teacher" }
                                val chName = ch.optStr("name").ifBlank { "Channel" }
                                val msgText = latest.optStr("text").ifBlank { latest.optStr("message") }.ifBlank { latest.optStr("content") }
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
                }

                // 4. Role-specific alerts (Teacher, Parent/Student, Admin)
                if (keepScheduling && role == "Teacher") {
                    if (leavesEnabled) {
                        val lvRes = authorizedGet("/api/v1/staff/me/class-leaves?limit=20")
                        if (lvRes.json != null) {
                            val leaves = extractArray(lvRes.json)
                            for (i in 0 until leaves.length()) {
                                val lv = leaves.optJSONObject(i) ?: continue
                                val id = lv.optStr("id")
                                val status = lv.optStr("status").ifBlank { "pending" }.lowercase(Locale.US)
                                if (id.isBlank() || status != "pending") continue
                                val key = "t_st_leave_${id}_$status"
                                if (!seeded && !isRecentIso(lv.optStr("createdAt"), nowMs, RECENT_WINDOW_MS)) {
                                    keysToSeed.add(key)
                                    continue
                                }
                                val sName = lv.optStr("studentName").ifBlank { "Student" }
                                val lType = lv.optStr("leaveType").ifBlank { "Leave" }
                                ZunaNotificationHelper.showNotification(
                                    context = appCtx,
                                    userId = userId,
                                    uniqueKey = key,
                                    title = "From Parent • $sName",
                                    body = "Submitted a $lType request: ${lv.optStr("reason").ifBlank { "Pending your review" }}",
                                    senderLabel = "Leave Request",
                                    route = "Leaves",
                                    module = "Leaves",
                                    refId = id
                                )
                            }
                        }

                        val myLvRes = authorizedGet("/api/v1/staff/me/leaves?limit=30")
                        if (myLvRes.json != null) {
                            val myLeaves = extractArray(myLvRes.json)
                            for (i in 0 until myLeaves.length()) {
                                val lv = myLeaves.optJSONObject(i) ?: continue
                                val id = lv.optStr("id")
                                val status = lv.optStr("status").lowercase(Locale.US)
                                if (id.isBlank() || status.isBlank() || status == "pending") continue
                                val key = "t_mylv_${id}_$status"
                                val stamp = lv.optStr("updatedAt").ifBlank { lv.optStr("createdAt") }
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
                                    body = "Your ${lv.optStr("leaveType").ifBlank { "Leave" }} application was $status.",
                                    senderLabel = "Leave Decision",
                                    route = "Leaves",
                                    module = "Leaves",
                                    refId = id
                                )
                            }
                        }
                    }

                    // Published Substitution Classes (/api/v1/substitution/my-classes)
                    val subRes = authorizedGet("/api/v1/substitution/my-classes?limit=25")
                    if (subRes.json != null) {
                        val subs = extractArray(subRes.json)
                        for (i in 0 until subs.length()) {
                            val sub = subs.optJSONObject(i) ?: continue
                            val id = sub.optStr("id")
                            if (id.isBlank() || sub.optStr("seenAt").isNotBlank()) continue
                            val dateStr = sub.optStr("date").ifBlank { "Upcoming" }
                            val pNum = sub.optInt("periodNumber", 0)
                            val subj = sub.optStr("subjectName")
                            val cls = sub.optStr("className")
                            val sec = sub.optStr("sectionName")
                            val clsSec = listOf(cls, sec).filter { it.isNotBlank() }.joinToString(" - ")
                            val body = buildString {
                                append(dateStr)
                                if (pNum > 0) append(" · Period $pNum")
                                if (subj.isNotEmpty()) append(" · $subj")
                                if (clsSec.isNotEmpty()) append(" ($clsSec)")
                            }
                            ZunaNotificationHelper.showNotification(
                                context = appCtx,
                                userId = userId,
                                uniqueKey = "t_sub_$id",
                                title = "From Admin • Substitution Assigned",
                                body = body,
                                senderLabel = "My Substitutions",
                                route = "My Substitutions",
                                module = "My Substitutions",
                                refId = id
                            )
                        }
                    }

                    // Payslips Released (/api/v1/hr-payroll/my-salary)
                    if (payrollEnabled) {
                        val payRes = authorizedGet("/api/v1/hr-payroll/my-salary")
                        if (payRes.json != null) {
                            val slips = extractArray(payRes.json)
                            for (i in 0 until slips.length()) {
                                val slip = slips.optJSONObject(i) ?: continue
                                val id = slip.optStr("id")
                                if (id.isBlank()) continue
                                val stamp = slip.optStr("paidAt").ifBlank { slip.optStr("updatedAt") }.ifBlank { slip.optStr("createdAt") }
                                val status = slip.optStr("status").ifBlank { "released" }
                                val key = "t_payslip_$id"
                                if (!seeded && !isRecentIso(stamp, nowMs, RECENT_WINDOW_MS)) {
                                    keysToSeed.add(key)
                                    continue
                                }
                                val month = slip.optStr("month").ifBlank { "Salary" }
                                val year = slip.optStr("year")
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
                } else if (keepScheduling && role == "Student" && studentId.isNotBlank()) {
                    if (homeworkEnabled) {
                        var hwRes = authorizedGet("/api/v1/students/$studentId/homework?limit=25&sort=createdAt&order=desc")
                        if (hwRes.json == null) {
                            hwRes = authorizedGet("/api/v1/homework?limit=25")
                        }
                        if (hwRes.json != null) {
                            val hws = extractArray(hwRes.json)
                            for (i in 0 until hws.length()) {
                                val hw = hws.optJSONObject(i) ?: continue
                                val id = hw.optStr("id")
                                if (id.isBlank()) continue
                                val key = "hw_$id"
                                val hwStamp = hw.optStr("createdAt").ifBlank { hw.optStr("assignedDate") }
                                if (!seeded && !isRecentIso(hwStamp, nowMs, RECENT_WINDOW_MS)) {
                                    keysToSeed.add(key)
                                    continue
                                }
                                val tName = hw.optStr("teacherName")
                                val subject = hw.optStr("subjectName").ifBlank { hw.optStr("subject") }
                                val hTitle = hw.optStr("title").ifBlank { hw.optStr("description") }.ifBlank { "New Homework" }
                                val header = if (tName.isNotEmpty()) "From Teacher ($tName) • Homework" else "From Teacher • Homework"
                                ZunaNotificationHelper.showNotification(
                                    context = appCtx,
                                    userId = userId,
                                    uniqueKey = key,
                                    title = header,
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
                    val rcRes = authorizedGet("/api/v1/report-cards/student/$studentId?limit=15")
                    if (rcRes.json != null) {
                        val rcs = extractArray(rcRes.json)
                        for (i in 0 until rcs.length()) {
                            val rc = rcs.optJSONObject(i) ?: continue
                            val id = rc.optStr("id")
                            if (id.isBlank()) continue
                            val stamp = rc.optStr("publishedAt").ifBlank { rc.optStr("updatedAt") }.ifBlank { rc.optStr("createdAt") }
                            val key = "rc_$id"
                            if (!seeded && !isRecentIso(stamp, nowMs, RECENT_WINDOW_MS)) {
                                keysToSeed.add(key)
                                continue
                            }
                            val examName = rc.optStr("title")
                                .ifBlank { rc.optStr("examName") }
                                .ifBlank { rc.optJSONObject("examination")?.optStr("name") ?: "" }
                                .ifBlank { "Exam" }
                            val grade = rc.optStr("overallGrade").ifBlank { rc.optJSONObject("grades")?.optStr("overallGrade") ?: "" }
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
                    val resRes = authorizedGet("/api/v1/academic-resources/student/$studentId?page=1&limit=15")
                    if (resRes.json != null) {
                        val items = extractArray(resRes.json)
                        for (i in 0 until items.length()) {
                            val r = items.optJSONObject(i) ?: continue
                            val id = r.optStr("id")
                            if (id.isBlank()) continue
                            val key = "res_$id"
                            if (!seeded && !isRecentIso(r.optStr("createdAt"), nowMs, RECENT_WINDOW_MS)) {
                                keysToSeed.add(key)
                                continue
                            }
                            val subj = r.optStr("subjectName").ifBlank { r.optStr("subject") }
                            val tName = r.optStr("teacherName").ifBlank { r.optStr("createdByName") }
                            val rTitle = r.optStr("title").ifBlank { "New study material" }
                            ZunaNotificationHelper.showNotification(
                                context = appCtx,
                                userId = userId,
                                uniqueKey = key,
                                title = if (tName.isNotEmpty()) "From Teacher ($tName) • Study Resource" else "From Teacher • Study Resource",
                                body = if (subj.isNotEmpty()) "$subj: $rTitle" else rTitle,
                                senderLabel = "Resources",
                                route = "Resources",
                                module = "Resources",
                                refId = id
                            )
                        }
                    }

                    // Fee Invoices (/api/v1/students/:studentId/invoices)
                    val invRes = authorizedGet("/api/v1/students/$studentId/invoices?limit=15")
                    if (invRes.json != null) {
                        val invs = extractArray(invRes.json)
                        for (i in 0 until invs.length()) {
                            val inv = invs.optJSONObject(i) ?: continue
                            val id = inv.optStr("id")
                            if (id.isBlank()) continue
                            val status = inv.optStr("status").ifBlank { "pending" }.lowercase(Locale.US)
                            if (status == "cancelled") continue
                            val key = "fee_inv_${id}_$status"
                            val stamp = inv.optStr("updatedAt").ifBlank { inv.optStr("createdAt") }
                            if (!seeded && !isRecentIso(stamp, nowMs, RECENT_WINDOW_MS)) {
                                keysToSeed.add(key)
                                continue
                            }
                            val fTitle = inv.optStr("title").ifBlank { inv.optStr("feeType") }.ifBlank { "Fee Invoice" }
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
                        val stLvRes = authorizedGet("/api/v1/students/$studentId/leaves")
                        if (stLvRes.json != null) {
                            val leaves = extractArray(stLvRes.json)
                            for (i in 0 until leaves.length()) {
                                val lv = leaves.optJSONObject(i) ?: continue
                                val id = lv.optStr("id")
                                val status = lv.optStr("status").lowercase(Locale.US)
                                if (id.isBlank() || status.isBlank() || status == "pending") continue
                                val key = "st_leave_${id}_$status"
                                val stamp = lv.optStr("updatedAt").ifBlank { lv.optStr("createdAt") }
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
                                    body = "Leave request (${lv.optStr("leaveType").ifBlank { "Leave" }}) has been $status.",
                                    senderLabel = "Leave Status",
                                    route = "Leave Requests",
                                    module = "Leave Requests",
                                    refId = id
                                )
                            }
                        }
                    }

                    // PTM Meetings
                    val ptmRes = authorizedGet("/api/v1/ptm/student/$studentId")
                    if (ptmRes.json != null) {
                        val ptms = extractArray(ptmRes.json)
                        for (i in 0 until ptms.length()) {
                            val ptm = ptms.optJSONObject(i) ?: continue
                            val id = ptm.optStr("id")
                            if (id.isBlank()) continue
                            val ptmStatus = ptm.optStr("status").lowercase(Locale.US)
                            if (ptmStatus.contains("reschedule")) continue
                            val key = "st_ptm_$id"
                            if (!seeded && !isRecentIso(ptm.optStr("createdAt"), nowMs, RECENT_WINDOW_MS)) {
                                keysToSeed.add(key)
                                continue
                            }
                            ZunaNotificationHelper.showNotification(
                                context = appCtx,
                                userId = userId,
                                uniqueKey = key,
                                title = "From Teacher • ${ptm.optStr("title").ifBlank { "PTM Scheduled" }}",
                                body = "Meeting on ${ptm.optStr("date").ifBlank { "Upcoming" }} ${ptm.optStr("time").ifBlank { ptm.optStr("timeSlot") }}".trim(),
                                senderLabel = "PTM Meeting",
                                route = "PTM Meetings",
                                module = "PTM Meetings",
                                refId = id
                            )
                        }
                    }

                    // Assessments / Grades (/api/v1/assessments)
                    val assessPath = if (studentClassId.isNotBlank()) "/api/v1/assessments?limit=15&classId=$studentClassId" else "/api/v1/assessments?limit=15"
                    val assRes = authorizedGet(assessPath)
                    if (assRes.json != null) {
                        val assesses = extractArray(assRes.json)
                        for (i in 0 until assesses.length()) {
                            val a = assesses.optJSONObject(i) ?: continue
                            val id = a.optStr("id")
                            if (id.isBlank()) continue
                            val status = a.optStr("status").ifBlank { "open" }.lowercase(Locale.US)
                            val key = "assess_${id}_$status"
                            val stamp = a.optStr("updatedAt").ifBlank { a.optStr("createdAt") }
                            if (!seeded && !isRecentIso(stamp, nowMs, RECENT_WINDOW_MS)) {
                                keysToSeed.add(key)
                                continue
                            }
                            val aName = a.optStr("name").ifBlank { a.optStr("title") }.ifBlank { "Assessment" }
                            val subj = a.optStr("subject").ifBlank { a.optStr("subjectName") }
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
                    val chldRes = authorizedGet("/api/v1/parents/me/children")
                    if (chldRes.json != null) {
                        val kids = extractArray(chldRes.json)
                        for (i in 0 until kids.length()) {
                            val st = kids.optJSONObject(i) ?: continue
                            val sid = st.optStr("id").ifBlank { st.optStr("studentId") }
                            if (sid != studentId) continue
                            val perfStatus = st.optStr("performanceStatus").ifBlank { st.optJSONObject("customData")?.optStr("performanceStatus") ?: "" }
                            if (perfStatus.isBlank()) continue
                            val key = "st_perf_${sid}_${perfStatus.lowercase(Locale.US)}"
                            if (!seeded) {
                                keysToSeed.add(key)
                                continue
                            }
                            val sName = st.optStr("firstName").ifBlank { st.optStr("name") }.ifBlank { "Your child" }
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
                } else if (keepScheduling && role == "Admin") {
                    if (leavesEnabled) {
                        val admLvRes = authorizedGet("/api/v1/leaves?limit=25")
                        if (admLvRes.json != null) {
                            val leaves = extractArray(admLvRes.json)
                            for (i in 0 until leaves.length()) {
                                val lv = leaves.optJSONObject(i) ?: continue
                                val id = lv.optStr("id")
                                val status = lv.optStr("status").ifBlank { "pending" }.lowercase(Locale.US)
                                if (id.isBlank() || status != "pending") continue
                                val key = "adm_leave_${id}_$status"
                                if (!seeded && !isRecentIso(lv.optStr("createdAt"), nowMs, RECENT_WINDOW_MS)) {
                                    keysToSeed.add(key)
                                    continue
                                }
                                val applicantType = lv.optStr("applicantType").lowercase(Locale.US)
                                val fromRole = if (applicantType.contains("staff") || applicantType.contains("teacher") || lv.optStr("staffId").isNotBlank()) "Teacher" else "Parent"
                                val appName = lv.optStr("applicantName").ifBlank { lv.optStr("studentName") }.ifBlank { fromRole }
                                ZunaNotificationHelper.showNotification(
                                    context = appCtx,
                                    userId = userId,
                                    uniqueKey = key,
                                    title = "From $fromRole • $appName",
                                    body = "Pending ${lv.optStr("leaveType").ifBlank { "Leave" }}: ${lv.optStr("reason").ifBlank { "Needs approval" }}",
                                    senderLabel = "Approval Needed",
                                    route = "Leaves",
                                    module = "Leave Management",
                                    refId = id
                                )
                            }
                        }
                    }

                    val cmpRes = authorizedGet("/api/v1/complaints?limit=15")
                    if (cmpRes.json != null) {
                        val cmps = extractArray(cmpRes.json)
                        for (i in 0 until cmps.length()) {
                            val c = cmps.optJSONObject(i) ?: continue
                            val id = c.optStr("id")
                            val status = c.optStr("status").ifBlank { "open" }.lowercase(Locale.US)
                            if (id.isBlank() || status == "resolved" || status == "closed") continue
                            val key = "adm_cmp_$id"
                            if (!seeded && !isRecentIso(c.optStr("createdAt"), nowMs, RECENT_WINDOW_MS)) {
                                keysToSeed.add(key)
                                continue
                            }
                            ZunaNotificationHelper.showNotification(
                                context = appCtx,
                                userId = userId,
                                uniqueKey = key,
                                title = "From School User • Complaint",
                                body = c.optStr("title").ifBlank { c.optStr("subject") }.ifBlank { c.optStr("description") }.ifBlank { "New complaint submitted" },
                                senderLabel = "Complaints Desk",
                                route = "Complaints",
                                module = "Complaints",
                                refId = id
                            )
                        }
                    }

                    val tkRes = authorizedGet("/api/v1/support-tickets?limit=15")
                    if (tkRes.json != null) {
                        val tks = extractArray(tkRes.json)
                        for (i in 0 until tks.length()) {
                            val tk = tks.optJSONObject(i) ?: continue
                            val id = tk.optStr("id")
                            if (id.isBlank()) continue
                            val key = "adm_tk_$id"
                            if (!seeded && !isRecentIso(tk.optStr("createdAt"), nowMs, RECENT_WINDOW_MS)) {
                                keysToSeed.add(key)
                                continue
                            }
                            ZunaNotificationHelper.showNotification(
                                context = appCtx,
                                userId = userId,
                                uniqueKey = key,
                                title = "From School User • Support Ticket",
                                body = tk.optStr("subject").ifBlank { tk.optStr("title") }.ifBlank { tk.optStr("description") }.ifBlank { "New support ticket" },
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
                if (!seeded && keepScheduling && seedIdentity.isNotBlank()) {
                    ZunaNotificationHelper.setBaselineSeeded(appCtx, seedIdentity, true)
                }
            } catch (_: Exception) {
            } finally {
                if (keepScheduling) {
                    ZunaNotificationHelper.scheduleNextBackgroundPoll(appCtx, 20_000L)
                }
                pendingResult.finish()
            }
        }.start()
    }

    private data class HttpRes(val statusCode: Int, val json: JSONObject?)
    private data class RefreshOutcome(val newToken: String, val revoked: Boolean)

    private fun JSONObject.optStr(key: String): String {
        if (!has(key) || isNull(key)) return ""
        val s = optString(key, "").trim()
        return if (s.equals("null", ignoreCase = true) || s.equals("undefined", ignoreCase = true)) "" else s
    }

    private fun tryRefreshToken(context: Context, baseUrl: String): RefreshOutcome {
        var conn: HttpURLConnection? = null
        return try {
            val cleanBase = baseUrl.trimEnd('/')
            val cookieHeader = try {
                CookieManager.getInstance().getCookie(cleanBase) ?: ""
            } catch (_: Exception) {
                ""
            }
            if (cookieHeader.isBlank()) {
                return RefreshOutcome("", false)
            }
            val url = URL("$cleanBase/api/v1/auth/refresh")
            conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 9000
                readTimeout = 9000
                doOutput = true
                setRequestProperty("Accept", "application/json")
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Cookie", cookieHeader)
            }
            OutputStreamWriter(conn.outputStream).use { it.write("{}") }
            val code = conn.responseCode
            if (code == 401 || code == 403) {
                return RefreshOutcome("", true)
            }
            if (code !in 200..299) {
                return RefreshOutcome("", false)
            }
            // Persist rotated Set-Cookie headers back into Android CookieManager
            try {
                val cm = CookieManager.getInstance()
                val setCookies = conn.headerFields["Set-Cookie"] ?: conn.headerFields["set-cookie"]
                setCookies?.forEach { c ->
                    if (!c.isNullOrBlank()) cm.setCookie(cleanBase, c)
                }
                cm.flush()
            } catch (_: Exception) { }

            val sb = StringBuilder()
            BufferedReader(InputStreamReader(conn.inputStream)).use { reader ->
                var line: String? = reader.readLine()
                while (line != null) {
                    sb.append(line)
                    line = reader.readLine()
                }
            }
            val obj = JSONObject(sb.toString().trim())
            val nextToken = obj.optJSONObject("data")?.optStr("accessToken").orEmpty()
                .ifBlank { obj.optStr("accessToken") }
            if (nextToken.isNotBlank()) {
                ZunaNotificationHelper.updateToken(context, nextToken)
            }
            RefreshOutcome(nextToken, false)
        } catch (_: Exception) {
            RefreshOutcome("", false)
        } finally {
            conn?.disconnect()
        }
    }

    private fun fetchJson(baseUrl: String, path: String, token: String): HttpRes {
        var conn: HttpURLConnection? = null
        return try {
            val url = URL("${baseUrl.trimEnd('/')}$path")
            conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 8000
                readTimeout = 8000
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
            for (k in listOf("items", "records", "rows", "results", "list", "notifications", "homeworks", "homework", "reportCards", "resources", "invoices", "leaves", "assessments", "payrolls", "slips", "children", "students", "meetings", "rooms", "channels", "posts", "tickets", "complaints", "notices")) {
                val arr = data.optJSONArray(k)
                if (arr != null) return arr
            }
        }
        for (k in listOf("items", "records", "rows", "results", "list", "homeworks", "homework", "reportCards", "resources", "invoices", "leaves", "assessments", "payrolls", "slips", "children", "students", "meetings", "rooms", "channels", "posts", "notices")) {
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
            lowerType.contains("exam") -> "From Admin • Exam Published" to "Grades & Exams"
            lowerType.contains("grade") || lowerType.contains("assess") || lowerType.contains("performance") -> "From Teacher • Exam & Performance" to "Performance"
            lowerType.contains("attendance") -> "From Teacher • Attendance" to "Attendance"
            lowerType.contains("absentee") -> "From School • Attendance Alert" to "Attendance"
            lowerType.contains("fee") -> "From Admin • Fee Reminder" to "Fees & Payments"
            lowerType.contains("ptm") || lowerMsg.contains("ptm") -> {
                when {
                    recipientRole == "Teacher" || lowerMsg.contains("parent requested") || lowerMsg.contains("reschedule request") ->
                        "From Parent • PTM Reschedule Request" to "PTM Scheduler"
                    lowerMsg.contains("cancelled") ->
                        "From Teacher • PTM Cancelled" to "PTM Meetings"
                    lowerMsg.contains("confirmed") || lowerMsg.contains("rescheduled") ->
                        "From Teacher • PTM Update" to "PTM Meetings"
                    else -> "From Teacher • PTM Meeting" to "PTM Meetings"
                }
            }
            lowerType.contains("substitution") || lowerMsg.contains("substitution") -> {
                if (recipientRole == "Admin") "From System • Substitution Alert" to "Substitution"
                else "From Admin • Substitution Assigned" to "My Substitutions"
            }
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
            "yyyy-MM-dd'T'HH:mm:ssXXX",
            "yyyy-MM-dd"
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
