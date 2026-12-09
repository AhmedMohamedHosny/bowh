(() => {
  "use strict";

  const TOKEN_KEY = "bawh_jwt_token";
  let authMode = "register";
  let currentUser = null;
  let allInboxMessages = [];
  let activeFilter = "all";
  let selectedCategory = "message";
  let knownMessageTotal = null;
  let pollTimer = null;
  let activeStoryMsg = null;
  let activeStoryTheme = "emerald";

  const CAT_LABELS = {
    message: "💌 رسالة صريحة",
    question: "❓ سؤال",
    advice: "💡 نصيحة",
    compliment: "🌟 كلمة حلوة"
  };

  const RANDOM_PROMPTS = [
    "إيه أكتر موقف غيّر نظرتك للحياة؟",
    "نصيحة واحدة تتمنى لو كنت سمعتها من 5 سنين؟",
    "إيه الحاجة اللي بتفرحك مهما كان يومك صعب؟",
    "أكتر صفة بتحبها في شخصيتك وأكتر صفة بتحاول تطوّرها؟",
    "كتاب أو بودكاست فرّق معاك وتنصحني أسمعه؟",
    "لو معاك رسالة تبعتها لنفسك بعد 10 سنين هتقول إيه؟",
    "إيه أكتر ذكرى حلوة لسه فاكرها لحد النهاردة؟",
    "حاجة نفسك تتعلمها أو تحققها السنة دي؟"
  ];

  const $ = (id) => document.getElementById(id);

  function showToast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(window._toastTimer);
    window._toastTimer = setTimeout(() => t.classList.add("hidden"), 3000);
  }

  function playNotifyTone() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(660, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.14);
      g.gain.setValueAtTime(0.07, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.32);
      setTimeout(() => { try { ctx.close(); } catch {} }, 450);
    } catch {}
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
        clearInterval(pollTimer);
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
      startInboxPolling();
      showToast("أهلاً بك يا " + currentUser.displayName + " ✨");
    } catch (err) {
      showToast(err.message);
    }
  });

  // --- 2. Inbox View & Live Polling ---
  function startInboxPolling() {
    clearInterval(pollTimer);
    pollTimer = setInterval(async () => {
      if (!currentUser || $("viewInbox").classList.contains("hidden")) return;
      try {
        const res = await api("/messages/unread-count", { auth: true });
        if (knownMessageTotal !== null && res.total > knownMessageTotal) {
          playNotifyTone();
          showToast("💌 وصلتك رسالة مجهولة جديدة الآن!");
          await loadInboxView(true);
        }
        knownMessageTotal = res.total;
      } catch {}
    }, 6000);
  }

  function renderInboxMessages() {
    const list = $("inboxList");
    const filtered = allInboxMessages.filter((m) => {
      if (activeFilter === "unread") return !m.isRead;
      if (activeFilter === "published") return m.isPublic;
      if (activeFilter === "unanswered") return !m.reply;
      return true;
    });

    if (!filtered.length) {
      list.innerHTML = '<div class="card muted" style="text-align:center;">لا توجد رسائل في هذا التصنيف حالياً.</div>';
      return;
    }

    list.innerHTML = filtered.map((m) =>
      '<article class="card msg-card ' + (!m.isRead ? "is-unread" : "") + (m.isPinned ? " is-pinned" : "") + '">' +
        '<div class="msg-meta">' +
          '<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">' +
            '<span class="cat-tag">' + (CAT_LABELS[m.category] || CAT_LABELS.message) + '</span>' +
            (!m.isRead ? '<span class="new-tag">جديد ✨</span>' : '') +
            (m.isPinned ? '<span class="pin-tag">📌 مثبّت</span>' : '') +
            '<span>' + (m.isPublic ? "🌍 منشور" : "🔒 خاص") + '</span>' +
            (m.likes > 0 ? '<span>❤️ ' + m.likes + '</span>' : '') +
          '</div>' +
          '<span>' + fmtDate(m.createdAt) + '</span>' +
        '</div>' +
        '<p class="msg-text">' + esc(m.content) + '</p>' +
        (m.reply ? '<div class="reply-box"><strong>ردّك:</strong> ' + esc(m.reply) + '</div>' : '') +
        '<div class="inline-reply-box hidden" id="replyEditor_' + m.id + '">' +
          '<textarea rows="3" maxlength="800" id="replyInput_' + m.id + '" placeholder="اكتب ردّك هنا...">' + esc(m.reply || "") + '</textarea>' +
          '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">' +
            '<label class="toggle-line"><input type="checkbox" id="replyPubChk_' + m.id + '" ' + (m.isPublic || !m.reply ? "checked" : "") + ' /><span>نشر الرد علناً على صفحتي</span></label>' +
            '<div style="display:flex;gap:6px;">' +
              '<button type="button" class="btn-ghost" data-cancel-reply="' + m.id + '">إلغاء</button>' +
              '<button type="button" class="btn-primary" data-save-reply="' + m.id + '">حفظ الرد ✓</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="msg-actions">' +
          '<button type="button" class="btn-primary" data-open-reply="' + m.id + '">' + (m.reply ? "✏️ تعديل الرد" : "💬 رد") + '</button>' +
          (m.reply ? '<button type="button" class="btn-gold" data-story-id="' + m.id + '">🖼️ بطاقة للستوري</button>' : '') +
          (m.reply ? '<button type="button" class="btn-ghost" data-pin-id="' + m.id + '">' + (m.isPinned ? "إلغاء التثبيت" : "📌 تثبيت") + '</button>' : '') +
          (m.isPublic ? '<button type="button" class="btn-ghost" data-hide-id="' + m.id + '">إخفاء</button>' : '') +
          '<button type="button" class="btn-danger" data-del-id="' + m.id + '">حذف</button>' +
        '</div>' +
      '</article>'
    ).join("");

    list.querySelectorAll("[data-open-reply]").forEach((btn) => {
      btn.onclick = () => {
        const box = $("replyEditor_" + btn.dataset.openReply);
        box.classList.toggle("hidden");
        if (!box.classList.contains("hidden")) $("replyInput_" + btn.dataset.openReply).focus();
      };
    });
    list.querySelectorAll("[data-cancel-reply]").forEach((btn) => {
      btn.onclick = () => $("replyEditor_" + btn.dataset.cancelReply).classList.add("hidden");
    });
    list.querySelectorAll("[data-save-reply]").forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.saveReply;
        const reply = $("replyInput_" + id).value.trim();
        const isPublic = $("replyPubChk_" + id).checked;
        try {
          await api("/messages/" + id + "/reply", { method: "PATCH", body: { reply, isPublic }, auth: true });
          showToast(isPublic ? "تم نشر ردّك على صفحتك ✓" : "تم حفظ الرد كخاص ✓");
          loadInboxView();
        } catch (err) { showToast(err.message); }
      };
    });
    list.querySelectorAll("[data-pin-id]").forEach((btn) => {
      btn.onclick = async () => {
        try {
          const res = await api("/messages/" + btn.dataset.pinId + "/pin", { method: "PATCH", auth: true });
          showToast(res.isPinned ? "📌 تم تثبيت الرد في أعلى صفحتك" : "تم إلغاء التثبيت");
          loadInboxView();
        } catch (err) { showToast(err.message); }
      };
    });
    list.querySelectorAll("[data-hide-id]").forEach((btn) => {
      btn.onclick = async () => {
        const msg = allInboxMessages.find((x) => x.id === Number(btn.dataset.hideId));
        await api("/messages/" + msg.id + "/reply", { method: "PATCH", body: { reply: msg.reply, isPublic: false }, auth: true });
        showToast("تم إخفاء الرد من الصفحة العامة");
        loadInboxView();
      };
    });
    list.querySelectorAll("[data-story-id]").forEach((btn) => {
      btn.onclick = () => {
        const msg = allInboxMessages.find((x) => x.id === Number(btn.dataset.storyId));
        if (msg) openStoryModal(msg);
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

  async function loadInboxView(fromPoll = false) {
    setActiveView("viewInbox");
    const shareUrl = location.origin + "/u/" + currentUser.username;
    $("meDisplayName").textContent = currentUser.displayName + " (@" + currentUser.username + ")";
    $("meBio").textContent = currentUser.bio || "بدون نبذة بعد";
    $("meShareUrl").textContent = shareUrl;
    $("btnOpenPublic").href = "/u/" + currentUser.username;
    $("btnWhatsappShare").href = "https://wa.me/?text=" + encodeURIComponent("ابعتلي رسالة مجهولة أو سؤال صريح على بَوح 💌:
" + shareUrl);
    $("chkAccepting").checked = Boolean(currentUser.acceptingMessages);

    const data = await api("/messages", { auth: true });
    allInboxMessages = data.messages || [];
    knownMessageTotal = data.stats?.total ?? allInboxMessages.length;

    $("statTotal").textContent = String(data.stats?.total ?? 0);
    $("statUnread").textContent = String(data.stats?.unread ?? 0);
    $("statPublished").textContent = String(data.stats?.published ?? 0);
    $("statViews").textContent = String(data.stats?.views ?? 0);

    renderInboxMessages();

    if ((data.stats?.unread ?? 0) > 0 && !fromPoll) {
      setTimeout(() => {
        api("/messages/mark-read", { method: "POST", auth: true }).catch(() => {});
      }, 2500);
    }
  }

  document.querySelectorAll("#inboxFilters [data-filter]").forEach((btn) => {
    btn.onclick = () => {
      activeFilter = btn.dataset.filter;
      document.querySelectorAll("#inboxFilters [data-filter]").forEach((b) => b.classList.toggle("active", b === btn));
      renderInboxMessages();
    };
  });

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
  $("btnTogglePassBox").onclick = () => $("changePassForm").classList.toggle("hidden");
  $("changePassForm").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const res = await api("/auth/password", {
        method: "POST",
        body: { currentPassword: $("inpOldPass").value, newPassword: $("inpNewPass").value },
        auth: true
      });
      $("changePassForm").reset();
      $("changePassForm").classList.add("hidden");
      showToast(res.message || "تم تحديث كلمة المرور ✓");
    } catch (err) { showToast(err.message); }
  };

  // --- 3. Story Card Generator (HTML5 Canvas PNG) ---
  function wrapCanvasLines(ctx, text, maxWidth) {
    const words = String(text || "").split(/s+/);
    const lines = [];
    let line = "";
    for (const w of words) {
      const test = line ? (line + " " + w) : w;
      if (ctx.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = w;
      } else {
        line = test;
      }
    }
    if (line) lines.push(line);
    return lines.slice(0, 7);
  }

  function drawStoryCardCanvas() {
    if (!activeStoryMsg || !currentUser) return;
    const canvas = $("storyCanvas");
    const ctx = canvas.getContext("2d");
    const palettes = {
      emerald: ["#0d3b2e", "#071712", "#10b981"],
      ocean: ["#0f2942", "#07111d", "#38bdf8"],
      plum: ["#2d1638", "#120918", "#f472b6"]
    };
    const [c1, c2, accent] = palettes[activeStoryTheme] || palettes.emerald;

    const grad = ctx.createLinearGradient(0, 0, 1080, 1350);
    grad.addColorStop(0, c1);
    grad.addColorStop(1, c2);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1080, 1350);

    ctx.textAlign = "center";
    ctx.direction = "rtl";

    // Top Header
    ctx.fillStyle = accent;
    ctx.font = "800 42px Cairo, sans-serif";
    ctx.fillText("💌 بَوح • " + currentUser.displayName, 540, 130);

    // Question Box
    ctx.fillStyle = "rgba(255,255,255,0.08)";
    ctx.beginPath();
    ctx.roundRect(90, 210, 900, 420, 36);
    ctx.fill();

    ctx.fillStyle = "#94a3b8";
    ctx.font = "700 30px Cairo, sans-serif";
    ctx.fillText("رسالة مجهولة 🔒", 540, 275);

    ctx.fillStyle = "#f8fafc";
    ctx.font = "700 42px Cairo, sans-serif";
    const qLines = wrapCanvasLines(ctx, activeStoryMsg.content, 800);
    let qY = 355;
    for (const ln of qLines) {
      ctx.fillText(ln, 540, qY);
      qY += 56;
    }

    // Reply Box
    ctx.fillStyle = "rgba(16, 185, 129, 0.16)";
    ctx.beginPath();
    ctx.roundRect(90, 680, 900, 460, 36);
    ctx.fill();

    ctx.fillStyle = accent;
    ctx.font = "800 32px Cairo, sans-serif";
    ctx.fillText("ردّ " + currentUser.displayName + " ✨", 540, 745);

    ctx.fillStyle = "#ffffff";
    ctx.font = "700 44px Cairo, sans-serif";
    const rLines = wrapCanvasLines(ctx, activeStoryMsg.reply, 800);
    let rY = 825;
    for (const ln of rLines) {
      ctx.fillText(ln, 540, rY);
      rY += 58;
    }

    // Footer Link
    ctx.fillStyle = "rgba(255,255,255,0.65)";
    ctx.font = "600 30px Cairo, sans-serif";
    ctx.fillText("أرسل لي رسالة مجهولة: " + location.host + "/u/" + currentUser.username, 540, 1255);
  }

  function openStoryModal(msg) {
    activeStoryMsg = msg;
    $("storyModal").classList.remove("hidden");
    drawStoryCardCanvas();
  }
  $("btnCloseStoryModal").onclick = () => $("storyModal").classList.add("hidden");
  document.querySelectorAll("#storyThemeDots [data-stheme]").forEach((btn) => {
    btn.onclick = () => {
      activeStoryTheme = btn.dataset.stheme;
      document.querySelectorAll("#storyThemeDots [data-stheme]").forEach((b) => b.classList.toggle("active", b === btn));
      drawStoryCardCanvas();
    };
  });
  $("btnDownloadStory").onclick = () => {
    const link = document.createElement("a");
    link.download = "bawh-reply-" + (activeStoryMsg?.id || "card") + ".png";
    link.href = $("storyCanvas").toDataURL("image/png");
    link.click();
    showToast("تم حفظ بطاقة الستوري ✓");
  };
  $("btnShareStory").onclick = () => {
    $("storyCanvas").toBlob(async (blob) => {
      if (!blob) return;
      const file = new File([blob], "bawh-story.png", { type: "image/png" });
      if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
        try { await navigator.share({ files: [file], title: "بَوح" }); return; } catch {}
      }
      $("btnDownloadStory").click();
    }, "image/png");
  };

  // --- 4. Public Profile View (/u/username) ---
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
            '<article class="card msg-card ' + (r.isPinned ? "is-pinned" : "") + '">' +
              '<div class="msg-meta">' +
                '<div style="display:flex;gap:6px;align-items:center;">' +
                  '<span class="cat-tag">' + (CAT_LABELS[r.category] || CAT_LABELS.message) + '</span>' +
                  (r.isPinned ? '<span class="pin-tag">📌 مثبّت</span>' : '') +
                '</div>' +
                '<button type="button" class="btn-ghost" data-like-reply="' + r.id + '">❤️ <b>' + (r.likes || 0) + '</b></button>' +
              '</div>' +
              '<p class="msg-text">« ' + esc(r.content) + ' »</p>' +
              '<div class="reply-box"><strong>رد ' + esc(profile.displayName) + ':</strong> ' + esc(r.reply) + '</div>' +
            '</article>'
          ).join("")
        : '<div class="card muted" style="text-align:center;">لا توجد ردود منشورة بعد — كن أول من يرسل رسالة!</div>';

      $("pubRepliesList").querySelectorAll("[data-like-reply]").forEach((btn) => {
        btn.onclick = async () => {
          btn.disabled = true;
          try {
            const res = await api("/public/messages/" + btn.dataset.likeReply + "/like", { method: "POST" });
            btn.querySelector("b").textContent = String(res.likes);
          } catch {}
        };
      });

      document.querySelectorAll("#msgCatRow [data-cat]").forEach((btn) => {
        btn.onclick = () => {
          selectedCategory = btn.dataset.cat;
          document.querySelectorAll("#msgCatRow [data-cat]").forEach((b) => b.classList.toggle("active", b === btn));
        };
      });

      $("btnRandomPrompt").onclick = () => {
        const pick = RANDOM_PROMPTS[Math.floor(Math.random() * RANDOM_PROMPTS.length)];
        $("inpAnonMsg").value = pick;
        $("charCount").textContent = pick.length + " / 600";
        selectedCategory = "question";
        document.querySelectorAll("#msgCatRow [data-cat]").forEach((b) => b.classList.toggle("active", b.dataset.cat === "question"));
      };

      $("inpAnonMsg").oninput = () => { $("charCount").textContent = $("inpAnonMsg").value.length + " / 600"; };
      $("sendMsgForm").onsubmit = async (e) => {
        e.preventDefault();
        const content = $("inpAnonMsg").value.trim();
        if (!content) return;
        const btn = $("btnSendAnon");
        btn.disabled = true;
        try {
          const res = await api("/u/" + encodeURIComponent(username) + "/messages", {
            method: "POST",
            body: { content, category: selectedCategory }
          });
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
      startInboxPolling();
    } else {
      setActiveView("viewAuth");
    }
  }
  boot();
})();
