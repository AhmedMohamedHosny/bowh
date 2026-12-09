(() => {
  "use strict";

  const TOKEN_KEY = "bawh_jwt_token";
  let authMode = "register";
  let currentUser = null;

  const $ = (id) => document.getElementById(id);

  function showToast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(window._toastTimer);
    window._toastTimer = setTimeout(() => t.classList.add("hidden"), 2800);
  }

  function esc(str) {
    return String(str || "").replace(/[&<>"']/g, (m) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[m]));
  }

  function fmtDate(ms) {
    if (!ms) return "";
    return new Date(ms).toLocaleString("ar-EG", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }

  async function api(path, { method = "GET", body = null, auth = false } = {}) {
    const headers = { "Content-Type": "application/json" };
    if (auth) {
      const tok = localStorage.getItem(TOKEN_KEY);
      if (tok) headers["Authorization"] = "Bearer " + tok;
    }
    const res = await fetch("/api" + path, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "حدث خطأ غير متوقع");
    return data;
  }

  function setActiveView(viewId) {
    ["viewAuth", "viewInbox", "viewPublic"].forEach((id) => {
      $(id).classList.toggle("hidden", id !== viewId);
    });
  }

  function renderTopActions() {
    const box = $("topActions");
    if (currentUser) {
      box.innerHTML =
        '<a href="/" class="btn-ghost">صندوق الوارد</a>' +
        '<button type="button" class="btn-danger" id="btnLogout">خروج</button>';
      $("btnLogout").onclick = () => {
        localStorage.removeItem(TOKEN_KEY);
        currentUser = null;
        location.href = "/";
      };
    } else {
      box.innerHTML = '<a href="/" class="btn-primary">اصنع رابطك</a>';
    }
  }

  // --- 1. Auth Tabs & Submit ---
  document.querySelectorAll("[data-auth-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      authMode = btn.dataset.authTab;
      document.querySelectorAll("[data-auth-tab]").forEach((b) => b.classList.toggle("active", b === btn));
      $("displayNameWrap").classList.toggle("hidden", authMode === "login");
      $("authSubmitBtn").textContent = authMode === "login" ? "دخول لصندوق الوارد" : "إنشاء رابطي الآن";
    });
  });

  $("authForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const username = $("inpUsername").value.trim();
    const password = $("inpPassword").value;
    const displayName = $("inpDisplayName").value.trim();
    try {
      const endpoint = authMode === "login" ? "/auth/login" : "/auth/register";
      const payload = authMode === "login" ? { username, password } : { username, password, displayName };
      const res = await api(endpoint, { method: "POST", body: payload });
      localStorage.setItem(TOKEN_KEY, res.token);
      currentUser = res.user;
      renderTopActions();
      await loadInboxView();
      showToast("أهلاً بك يا " + currentUser.displayName + " ✨");
    } catch (err) {
      showToast(err.message);
    }
  });

  // --- 2. Inbox View ---
  async function loadInboxView() {
    setActiveView("viewInbox");
    const shareUrl = location.origin + "/u/" + currentUser.username;
    $("meDisplayName").textContent = currentUser.displayName + " (@" + currentUser.username + ")";
    $("meBio").textContent = currentUser.bio || "بدون نبذة بعد";
    $("meShareUrl").textContent = shareUrl;
    $("btnOpenPublic").href = "/u/" + currentUser.username;
    $("chkAccepting").checked = Boolean(currentUser.acceptingMessages);

    const { messages } = await api("/messages", { auth: true });
    $("inboxCount").textContent = String(messages.length);
    const list = $("inboxList");

    if (!messages.length) {
      list.innerHTML = '<div class="card muted" style="text-align:center;">لا توجد رسائل بعد — انسخ رابطك وشاركه مع أصدقائك!</div>';
      return;
    }

    list.innerHTML = messages.map((m) =>
      '<article class="card msg-card">' +
        '<div class="msg-meta">' +
          '<span>' + (m.isPublic ? "🌍 منشور على صفحتك" : "🔒 خاص بك فقط") + '</span>' +
          '<span>' + fmtDate(m.createdAt) + '</span>' +
        '</div>' +
        '<p class="msg-text">' + esc(m.content) + '</p>' +
        (m.reply ? '<div class="reply-box"><strong>ردّك:</strong> ' + esc(m.reply) + '</div>' : '') +
        '<div class="msg-actions">' +
          '<button type="button" class="btn-primary" data-reply-id="' + m.id + '">' + (m.reply ? "تعديل الرد" : "رد ونشر علناً") + '</button>' +
          (m.isPublic ? '<button type="button" class="btn-ghost" data-hide-id="' + m.id + '">إخفاء من الصفحة</button>' : '') +
          '<button type="button" class="btn-danger" data-del-id="' + m.id + '">حذف</button>' +
        '</div>' +
      '</article>'
    ).join("");

    list.querySelectorAll("[data-reply-id]").forEach((btn) => {
      btn.onclick = async () => {
        const msg = messages.find((x) => x.id === Number(btn.dataset.replyId));
        const replyText = prompt("اكتب ردّك (سيظهر على صفحتك العامة مع الرسالة):", msg?.reply || "");
        if (replyText === null || !replyText.trim()) return;
        try {
          await api("/messages/" + msg.id + "/reply", { method: "PATCH", body: { reply: replyText.trim(), isPublic: true }, auth: true });
          showToast("تم نشر ردّك على صفحتك ✓");
          loadInboxView();
        } catch (err) { showToast(err.message); }
      };
    });

    list.querySelectorAll("[data-hide-id]").forEach((btn) => {
      btn.onclick = async () => {
        const msg = messages.find((x) => x.id === Number(btn.dataset.hideId));
        await api("/messages/" + msg.id + "/reply", { method: "PATCH", body: { reply: msg.reply, isPublic: false }, auth: true });
        showToast("تم إخفاء الرد من الصفحة العامة");
        loadInboxView();
      };
    });

    list.querySelectorAll("[data-del-id]").forEach((btn) => {
      btn.onclick = async () => {
        if (!confirm("هل تريد حذف هذه الرسالة نهائياً؟")) return;
        await api("/messages/" + btn.dataset.delId, { method: "DELETE", auth: true });
        showToast("تم حذف الرسالة");
        loadInboxView();
      };
    });
  }

  $("btnCopyLink").onclick = async () => {
    await navigator.clipboard.writeText($("meShareUrl").textContent);
    showToast("تم نسخ رابطك ✓");
  };
  $("btnRefreshInbox").onclick = () => loadInboxView();
  $("chkAccepting").onchange = async (e) => {
    const res = await api("/auth/profile", { method: "PATCH", body: { acceptingMessages: e.target.checked }, auth: true });
    currentUser = res.user;
    showToast(e.target.checked ? "تم فتح استقبال الرسائل ✓" : "تم إيقاف استقبال الرسائل مؤقتاً");
  };
  $("btnEditBio").onclick = async () => {
    const bio = prompt("اكتب النبذة التي تظهر لزوار صفحتك:", currentUser.bio || "");
    if (bio === null) return;
    const res = await api("/auth/profile", { method: "PATCH", body: { bio: bio.trim() }, auth: true });
    currentUser = res.user;
    $("meBio").textContent = currentUser.bio;
    showToast("تم تحديث النبذة ✓");
  };

  // --- 3. Public Profile View (/u/username) ---
  async function loadPublicView(username) {
    setActiveView("viewPublic");
    try {
      const { profile, publicReplies } = await api("/u/" + encodeURIComponent(username));
      $("pubAvatar").textContent = (profile.displayName || "؟").trim().charAt(0);
      $("pubDisplayName").textContent = profile.displayName;
      $("pubBio").textContent = profile.bio || "";
      $("sendMsgForm").classList.toggle("hidden", !profile.acceptingMessages);
      $("pubClosedNotice").classList.toggle("hidden", profile.acceptingMessages);

      $("pubRepliesCount").textContent = String(publicReplies.length);
      $("pubRepliesList").innerHTML = publicReplies.length
        ? publicReplies.map((r) =>
            '<article class="card msg-card">' +
              '<p class="msg-text">« ' + esc(r.content) + ' »</p>' +
              '<div class="reply-box"><strong>رد ' + esc(profile.displayName) + ':</strong> ' + esc(r.reply) + '</div>' +
            '</article>'
          ).join("")
        : '<div class="card muted" style="text-align:center;">لا توجد ردود منشورة بعد — كن أول من يرسل رسالة!</div>';

      $("inpAnonMsg").oninput = () => { $("charCount").textContent = $("inpAnonMsg").value.length + " / 600"; };
      $("sendMsgForm").onsubmit = async (e) => {
        e.preventDefault();
        const content = $("inpAnonMsg").value.trim();
        if (!content) return;
        const btn = $("btnSendAnon");
        btn.disabled = true;
        try {
          const res = await api("/u/" + encodeURIComponent(username) + "/messages", { method: "POST", body: { content } });
          $("inpAnonMsg").value = "";
          $("charCount").textContent = "0 / 600";
          showToast(res.message || "تم الإرسال بنجاح ✓");
        } catch (err) {
          showToast(err.message);
        } finally {
          btn.disabled = false;
        }
      };
    } catch (err) {
      $("pubDisplayName").textContent = "الصفحة غير موجودة";
      $("pubBio").textContent = err.message;
      $("sendMsgForm").classList.add("hidden");
    }
  }

  // --- Boot ---
  async function boot() {
    if (localStorage.getItem(TOKEN_KEY)) {
      try {
        const res = await api("/auth/me", { auth: true });
        currentUser = res.user;
      } catch {
        localStorage.removeItem(TOKEN_KEY);
      }
    }
    renderTopActions();

    const m = location.pathname.match(new RegExp("^/u/([a-zA-Z0-9_]+)/?$"));
    if (m) {
      await loadPublicView(m[1]);
    } else if (currentUser) {
      await loadInboxView();
    } else {
      setActiveView("viewAuth");
    }
  }
  boot();
})();
