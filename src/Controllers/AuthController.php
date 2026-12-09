<?php
declare(strict_types=1);

class AuthController
{
    private static function formatUser(array $u): array
    {
        return [
            'id' => (int)$u['id'],
            'username' => (string)$u['username'],
            'displayName' => (string)$u['display_name'],
            'bio' => (string)$u['bio'],
            'acceptingMessages' => (bool)$u['accepting_messages'],
            'profileViews' => (int)($u['profile_views'] ?? 0),
            'createdAt' => (int)$u['created_at'],
        ];
    }

    public static function register(): void
    {
        $d = Response::body();
        $username = strtolower(trim((string)($d['username'] ?? '')));
        $displayName = trim((string)($d['displayName'] ?? ''));
        $password = (string)($d['password'] ?? '');

        if (!preg_match('/^[a-z0-9_]{3,24}$/', $username)) {
            Response::error('اسم المستخدم يجب أن يكون بحروف إنجليزية وأرقام فقط (3 إلى 24 حرفاً).', 422);
        }
        if (mb_strlen($displayName) < 2 || mb_strlen($displayName) > 60) {
            Response::error('الاسم الظاهر يجب أن يكون بين حرفين و60 حرفاً.', 422);
        }
        if (strlen($password) < 6) {
            Response::error('كلمة المرور يجب ألا تقل عن 6 أحرف.', 422);
        }

        $pdo = Database::pdo();
        $check = $pdo->prepare('SELECT id FROM users WHERE username = :u LIMIT 1');
        $check->execute([':u' => $username]);
        if ($check->fetch()) {
            Response::error('اسم المستخدم محجوز بالفعل — جرّب اسماً آخر.', 409);
        }

        $now = (int)(microtime(true) * 1000);
        $hash = password_hash($password, PASSWORD_BCRYPT);
        $defaultBio = 'أرسل لي رسالة مجهولة أو سؤالاً صريحاً بكل احترام ✨';
        $stmt = $pdo->prepare(
            'INSERT INTO users (username, display_name, bio, password_hash, accepting_messages, profile_views, created_at)
             VALUES (:u, :dn, :bio, :ph, 1, 0, :ca)'
        );
        $stmt->execute([
            ':u' => $username,
            ':dn' => $displayName,
            ':bio' => $defaultBio,
            ':ph' => $hash,
            ':ca' => $now,
        ]);

        $uid = (int)$pdo->lastInsertId();
        $user = [
            'id' => $uid,
            'username' => $username,
            'display_name' => $displayName,
            'bio' => $defaultBio,
            'accepting_messages' => 1,
            'profile_views' => 0,
            'created_at' => $now,
        ];

        $token = Jwt::encode(['uid' => $uid, 'username' => $username]);
        Response::json(['ok' => true, 'token' => $token, 'user' => self::formatUser($user)], 201);
    }

    public static function login(): void
    {
        $d = Response::body();
        $username = strtolower(trim((string)($d['username'] ?? '')));
        $password = (string)($d['password'] ?? '');

        $pdo = Database::pdo();
        $stmt = $pdo->prepare('SELECT * FROM users WHERE username = :u LIMIT 1');
        $stmt->execute([':u' => $username]);
        $user = $stmt->fetch();

        if (!$user || !password_verify($password, (string)$user['password_hash'])) {
            Response::error('اسم المستخدم أو كلمة المرور غير صحيحة.', 401);
        }

        $token = Jwt::encode(['uid' => (int)$user['id'], 'username' => $user['username']]);
        Response::json(['ok' => true, 'token' => $token, 'user' => self::formatUser($user)]);
    }

    public static function me(): void
    {
        $user = Auth::requireUser();
        $pdo = Database::pdo();
        $stmt = $pdo->prepare('SELECT * FROM users WHERE id = :id LIMIT 1');
        $stmt->execute([':id' => (int)$user['id']]);
        $fresh = $stmt->fetch() ?: $user;
        Response::json(['ok' => true, 'user' => self::formatUser($fresh)]);
    }

    public static function updateProfile(): void
    {
        $user = Auth::requireUser();
        $d = Response::body();

        $displayName = array_key_exists('displayName', $d) ? trim((string)$d['displayName']) : (string)$user['display_name'];
        $bio = array_key_exists('bio', $d) ? trim((string)$d['bio']) : (string)$user['bio'];
        $accepting = array_key_exists('acceptingMessages', $d) ? ((bool)$d['acceptingMessages'] ? 1 : 0) : (int)$user['accepting_messages'];

        if (mb_strlen($displayName) < 2 || mb_strlen($displayName) > 60) {
            Response::error('الاسم الظاهر غير صالح.', 422);
        }
        if (mb_strlen($bio) > 220) {
            Response::error('النبذة التعريفية طويلة جداً (الحد الأقصى 220 حرفاً).', 422);
        }

        $pdo = Database::pdo();
        $stmt = $pdo->prepare('UPDATE users SET display_name = :dn, bio = :bio, accepting_messages = :acc WHERE id = :id');
        $stmt->execute([':dn' => $displayName, ':bio' => $bio, ':acc' => $accepting, ':id' => (int)$user['id']]);

        $user['display_name'] = $displayName;
        $user['bio'] = $bio;
        $user['accepting_messages'] = $accepting;
        Response::json(['ok' => true, 'user' => self::formatUser($user)]);
    }

    public static function changePassword(): void
    {
        $user = Auth::requireUser();
        $d = Response::body();
        $current = (string)($d['currentPassword'] ?? '');
        $next = (string)($d['newPassword'] ?? '');

        if (strlen($next) < 6) {
            Response::error('كلمة المرور الجديدة يجب ألا تقل عن 6 أحرف.', 422);
        }

        $pdo = Database::pdo();
        $stmt = $pdo->prepare('SELECT password_hash FROM users WHERE id = :id LIMIT 1');
        $stmt->execute([':id' => (int)$user['id']]);
        $row = $stmt->fetch();

        if (!$row || !password_verify($current, (string)$row['password_hash'])) {
            Response::error('كلمة المرور الحالية غير صحيحة.', 401);
        }

        $newHash = password_hash($next, PASSWORD_BCRYPT);
        $pdo->prepare('UPDATE users SET password_hash = :ph WHERE id = :id')
            ->execute([':ph' => $newHash, ':id' => (int)$user['id']]);

        Response::json(['ok' => true, 'message' => 'تم تغيير كلمة المرور بنجاح ✓']);
    }
}
