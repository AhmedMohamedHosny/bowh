<?php
declare(strict_types=1);

class MessageController
{
    public static function publicProfile(string $username): void
    {
        $u = strtolower(trim($username));
        $pdo = Database::pdo();
        $stmt = $pdo->prepare('SELECT id, username, display_name, bio, accepting_messages FROM users WHERE username = :u LIMIT 1');
        $stmt->execute([':u' => $u]);
        $user = $stmt->fetch();
        if (!$user) {
            Response::error('الصفحة غير موجودة — تأكد من اسم المستخدم.', 404);
        }

        $pubStmt = $pdo->prepare(
            'SELECT id, content, reply, created_at, replied_at
             FROM messages
             WHERE recipient_id = :rid AND is_public = 1 AND reply != ""
             ORDER BY replied_at DESC, id DESC LIMIT 40'
        );
        $pubStmt->execute([':rid' => (int)$user['id']]);
        $publicQa = array_map(static fn(array $r): array => [
            'id' => (int)$r['id'],
            'content' => (string)$r['content'],
            'reply' => (string)$r['reply'],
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
            ],
            'publicReplies' => $publicQa,
        ]);
    }

    public static function sendAnonymous(string $username): void
    {
        $u = strtolower(trim($username));
        $d = Response::body();
        $content = trim((string)($d['content'] ?? ''));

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

        // حماية من السبام: حد أقصى 5 رسائل كل 10 دقائق لنفس IP
        $ipHash = Auth::clientIpHash();
        $now = (int)(microtime(true) * 1000);
        $tenMinsAgo = $now - (10 * 60 * 1000);
        $pdo->prepare('DELETE FROM rate_limits WHERE created_at < :old')->execute([':old' => $tenMinsAgo]);

        $rl = $pdo->prepare('SELECT COUNT(*) FROM rate_limits WHERE ip_hash = :ip AND action = "send" AND created_at >= :since');
        $rl->execute([':ip' => $ipHash, ':since' => $tenMinsAgo]);
        if ((int)$rl->fetchColumn() >= 5) {
            Response::error('تم تجاوز الحد المسموح — انتظر قليلاً ثم أرسل مجدداً.', 429);
        }

        $pdo->prepare('INSERT INTO rate_limits (ip_hash, action, created_at) VALUES (:ip, "send", :now)')
            ->execute([':ip' => $ipHash, ':now' => $now]);

        $ins = $pdo->prepare(
            'INSERT INTO messages (recipient_id, content, reply, is_public, is_read, sender_ip_hash, created_at)
             VALUES (:rid, :c, "", 0, 0, :ip, :now)'
        );
        $ins->execute([':rid' => (int)$recipient['id'], ':c' => $content, ':ip' => $ipHash, ':now' => $now]);

        Response::json(['ok' => true, 'message' => 'تم إرسال رسالتك بسرية تامة ✓'], 201);
    }

    public static function inbox(): void
    {
        $user = Auth::requireUser();
        $pdo = Database::pdo();
        $stmt = $pdo->prepare(
            'SELECT id, content, reply, is_public, is_read, created_at, replied_at
             FROM messages WHERE recipient_id = :rid ORDER BY created_at DESC, id DESC LIMIT 100'
        );
        $stmt->execute([':rid' => (int)$user['id']]);
        $rows = $stmt->fetchAll();

        $messages = array_map(static fn(array $r): array => [
            'id' => (int)$r['id'],
            'content' => (string)$r['content'],
            'reply' => (string)$r['reply'],
            'isPublic' => (bool)$r['is_public'],
            'isRead' => (bool)$r['is_read'],
            'createdAt' => (int)$r['created_at'],
            'repliedAt' => $r['replied_at'] !== null ? (int)$r['replied_at'] : null,
        ], $rows);

        // تعليم الكل كمقروء بعد الفتح
        $pdo->prepare('UPDATE messages SET is_read = 1 WHERE recipient_id = :rid AND is_read = 0')
            ->execute([':rid' => (int)$user['id']]);

        Response::json(['ok' => true, 'messages' => $messages]);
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
            'UPDATE messages SET reply = :r, is_public = :p, is_read = 1, replied_at = :now
             WHERE id = :id AND recipient_id = :rid'
        );
        $stmt->execute([
            ':r' => $reply,
            ':p' => $isPublic,
            ':now' => $reply !== '' ? $now : null,
            ':id' => $id,
            ':rid' => (int)$user['id'],
        ]);

        if ($stmt->rowCount() === 0) {
            Response::error('الرسالة غير موجودة أو لا تملك صلاحية تعديلها.', 404);
        }
        Response::json(['ok' => true]);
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
