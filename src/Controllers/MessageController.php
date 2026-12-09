<?php
declare(strict_types=1);

class MessageController
{
    private const ALLOWED_CATEGORIES = ['message', 'question', 'advice', 'compliment'];

    public static function publicProfile(string $username): void
    {
        $u = strtolower(trim($username));
        $pdo = Database::pdo();
        $stmt = $pdo->prepare('SELECT id, username, display_name, bio, accepting_messages, profile_views FROM users WHERE username = :u LIMIT 1');
        $stmt->execute([':u' => $u]);
        $user = $stmt->fetch();
        if (!$user) {
            Response::error('الصفحة غير موجودة — تأكد من اسم المستخدم.', 404);
        }

        // زيادة عداد زيارات الصفحة
        $pdo->prepare('UPDATE users SET profile_views = profile_views + 1 WHERE id = :id')
            ->execute([':id' => (int)$user['id']]);

        $pubStmt = $pdo->prepare(
            'SELECT id, category, content, reply, is_pinned, likes, created_at, replied_at
             FROM messages
             WHERE recipient_id = :rid AND is_public = 1 AND reply != ""
             ORDER BY is_pinned DESC, replied_at DESC, id DESC LIMIT 50'
        );
        $pubStmt->execute([':rid' => (int)$user['id']]);
        $publicQa = array_map(static fn(array $r): array => [
            'id' => (int)$r['id'],
            'category' => (string)($r['category'] ?? 'message'),
            'content' => (string)$r['content'],
            'reply' => (string)$r['reply'],
            'isPinned' => (bool)($r['is_pinned'] ?? 0),
            'likes' => (int)($r['likes'] ?? 0),
            'createdAt' => (int)$r['created_at'],
            'repliedAt' => (int)($r['replied_at'] ?? 0),
        ], $pubStmt->fetchAll());

        Response::json([
            'ok' => true,
            'profile' => [
                'username' => (string)$user['username'],
                'displayName' => (string)$user['display_name'],
                'bio' => (string)$user['bio'],
                'acceptingMessages' => (bool)$user['accepting_messages'],
                'profileViews' => (int)$user['profile_views'] + 1,
            ],
            'publicReplies' => $publicQa,
        ]);
    }

    public static function sendAnonymous(string $username): void
    {
        $u = strtolower(trim($username));
        $d = Response::body();
        $content = trim((string)($d['content'] ?? ''));
        $cat = trim((string)($d['category'] ?? 'message'));
        if (!in_array($cat, self::ALLOWED_CATEGORIES, true)) {
            $cat = 'message';
        }

        if (mb_strlen($content) < 2) {
            Response::error('اكتب رسالة واضحة (حرفين على الأقل).', 422);
        }
        if (mb_strlen($content) > 600) {
            Response::error('الرسالة طويلة جداً (الحد الأقصى 600 حرف).', 422);
        }

        $pdo = Database::pdo();
        $stmt = $pdo->prepare('SELECT id, accepting_messages FROM users WHERE username = :u LIMIT 1');
        $stmt->execute([':u' => $u]);
        $recipient = $stmt->fetch();
        if (!$recipient) {
            Response::error('المستخدم غير موجود.', 404);
        }
        if (!(bool)$recipient['accepting_messages']) {
            Response::error('صاحب الصفحة أوقف استقبال الرسائل مؤقتاً.', 403);
        }

        $ipHash = Auth::clientIpHash();
        $now = (int)(microtime(true) * 1000);
        $tenMinsAgo = $now - (10 * 60 * 1000);
        $pdo->prepare('DELETE FROM rate_limits WHERE created_at < :old')->execute([':old' => $tenMinsAgo]);

        $rl = $pdo->prepare('SELECT COUNT(*) FROM rate_limits WHERE ip_hash = :ip AND action = "send" AND created_at >= :since');
        $rl->execute([':ip' => $ipHash, ':since' => $tenMinsAgo]);
        if ((int)$rl->fetchColumn() >= 5) {
            Response::error('تم تجاوز الحد المسموح (5 رسائل كل 10 دقائق) — انتظر قليلاً.', 429);
        }

        $pdo->prepare('INSERT INTO rate_limits (ip_hash, action, created_at) VALUES (:ip, "send", :now)')
            ->execute([':ip' => $ipHash, ':now' => $now]);

        $ins = $pdo->prepare(
            'INSERT INTO messages (recipient_id, category, content, reply, is_public, is_pinned, is_read, likes, sender_ip_hash, created_at)
             VALUES (:rid, :cat, :c, "", 0, 0, 0, 0, :ip, :now)'
        );
        $ins->execute([
            ':rid' => (int)$recipient['id'],
            ':cat' => $cat,
            ':c' => $content,
            ':ip' => $ipHash,
            ':now' => $now,
        ]);

        Response::json(['ok' => true, 'message' => 'تم إرسال رسالتك بسرية تامة ✓'], 201);
    }

    public static function inbox(): void
    {
        $user = Auth::requireUser();
        $pdo = Database::pdo();
        $uid = (int)$user['id'];

        $stmt = $pdo->prepare(
            'SELECT id, category, content, reply, is_public, is_pinned, is_read, likes, created_at, replied_at
             FROM messages WHERE recipient_id = :rid ORDER BY is_pinned DESC, created_at DESC, id DESC LIMIT 120'
        );
        $stmt->execute([':rid' => $uid]);
        $rows = $stmt->fetchAll();

        $unread = 0;
        $published = 0;
        $messages = array_map(static function (array $r) use (&$unread, &$published): array {
            if (!(bool)$r['is_read']) $unread++;
            if ((bool)$r['is_public']) $published++;
            return [
                'id' => (int)$r['id'],
                'category' => (string)($r['category'] ?? 'message'),
                'content' => (string)$r['content'],
                'reply' => (string)$r['reply'],
                'isPublic' => (bool)$r['is_public'],
                'isPinned' => (bool)($r['is_pinned'] ?? 0),
                'isRead' => (bool)$r['is_read'],
                'likes' => (int)($r['likes'] ?? 0),
                'createdAt' => (int)$r['created_at'],
                'repliedAt' => $r['replied_at'] !== null ? (int)$r['replied_at'] : null,
            ];
        }, $rows);

        $vStmt = $pdo->prepare('SELECT profile_views FROM users WHERE id = :id');
        $vStmt->execute([':id' => $uid]);
        $views = (int)$vStmt->fetchColumn();

        Response::json([
            'ok' => true,
            'stats' => [
                'total' => count($messages),
                'unread' => $unread,
                'published' => $published,
                'views' => $views,
            ],
            'messages' => $messages,
        ]);
    }

    public static function unreadCount(): void
    {
        $user = Auth::requireUser();
        $pdo = Database::pdo();
        $uid = (int)$user['id'];
        $stmt = $pdo->prepare('SELECT COUNT(*) FROM messages WHERE recipient_id = :rid AND is_read = 0');
        $stmt->execute([':rid' => $uid]);
        $unread = (int)$stmt->fetchColumn();

        $totStmt = $pdo->prepare('SELECT COUNT(*) FROM messages WHERE recipient_id = :rid');
        $totStmt->execute([':rid' => $uid]);
        $total = (int)$totStmt->fetchColumn();

        Response::json(['ok' => true, 'unread' => $unread, 'total' => $total]);
    }

    public static function markAllRead(): void
    {
        $user = Auth::requireUser();
        $pdo = Database::pdo();
        $pdo->prepare('UPDATE messages SET is_read = 1 WHERE recipient_id = :rid AND is_read = 0')
            ->execute([':rid' => (int)$user['id']]);
        Response::json(['ok' => true]);
    }

    public static function reply(int $id): void
    {
        $user = Auth::requireUser();
        $d = Response::body();
        $reply = trim((string)($d['reply'] ?? ''));
        $isPublic = !empty($d['isPublic']) ? 1 : 0;

        if ($isPublic === 1 && $reply === '') {
            Response::error('اكتب رداً أولاً لنشر الرسالة علناً على صفحتك.', 422);
        }
        if (mb_strlen($reply) > 800) {
            Response::error('الرد طويل جداً (الحد الأقصى 800 حرف).', 422);
        }

        $pdo = Database::pdo();
        $now = (int)(microtime(true) * 1000);
        $stmt = $pdo->prepare(
            'UPDATE messages SET reply = :r, is_public = :p, is_pinned = CASE WHEN :p2 = 0 THEN 0 ELSE is_pinned END, is_read = 1, replied_at = :now
             WHERE id = :id AND recipient_id = :rid'
        );
        $stmt->execute([
            ':r' => $reply,
            ':p' => $isPublic,
            ':p2' => $isPublic,
            ':now' => $reply !== '' ? $now : null,
            ':id' => $id,
            ':rid' => (int)$user['id'],
        ]);

        if ($stmt->rowCount() === 0) {
            Response::error('الرسالة غير موجودة أو لا تملك صلاحية تعديلها.', 404);
        }
        Response::json(['ok' => true]);
    }

    public static function togglePin(int $id): void
    {
        $user = Auth::requireUser();
        $pdo = Database::pdo();
        $uid = (int)$user['id'];

        $stmt = $pdo->prepare('SELECT is_pinned, reply FROM messages WHERE id = :id AND recipient_id = :rid LIMIT 1');
        $stmt->execute([':id' => $id, ':rid' => $uid]);
        $row = $stmt->fetch();
        if (!$row) {
            Response::error('الرسالة غير موجودة.', 404);
        }
        if (trim((string)$row['reply']) === '') {
            Response::error('اكتب رداً على الرسالة أولاً قبل تثبيتها.', 422);
        }

        $nextPin = (int)$row['is_pinned'] === 1 ? 0 : 1;
        if ($nextPin === 1) {
            // إلغاء تثبيت أي رسالة أخرى ليظل التثبيت مميزاً لرسالة واحدة في الأعلى
            $pdo->prepare('UPDATE messages SET is_pinned = 0 WHERE recipient_id = :rid')->execute([':rid' => $uid]);
        }
        $pdo->prepare('UPDATE messages SET is_pinned = :pin, is_public = CASE WHEN :pin2 = 1 THEN 1 ELSE is_public END WHERE id = :id AND recipient_id = :rid')
            ->execute([':pin' => $nextPin, ':pin2' => $nextPin, ':id' => $id, ':rid' => $uid]);

        Response::json(['ok' => true, 'isPinned' => (bool)$nextPin]);
    }

    public static function likePublicReply(int $id): void
    {
        $pdo = Database::pdo();
        $stmt = $pdo->prepare('UPDATE messages SET likes = likes + 1 WHERE id = :id AND is_public = 1');
        $stmt->execute([':id' => $id]);
        if ($stmt->rowCount() === 0) {
            Response::error('الرد غير متاح.', 404);
        }
        $get = $pdo->prepare('SELECT likes FROM messages WHERE id = :id');
        $get->execute([':id' => $id]);
        Response::json(['ok' => true, 'likes' => (int)$get->fetchColumn()]);
    }

    public static function destroy(int $id): void
    {
        $user = Auth::requireUser();
        $pdo = Database::pdo();
        $stmt = $pdo->prepare('DELETE FROM messages WHERE id = :id AND recipient_id = :rid');
        $stmt->execute([':id' => $id, ':rid' => (int)$user['id']]);
        if ($stmt->rowCount() === 0) {
            Response::error('الرسالة غير موجودة.', 404);
        }
        Response::json(['ok' => true]);
    }
}
