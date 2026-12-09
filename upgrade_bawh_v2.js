const fs = require("fs");

function write(relPath, content) {
  fs.writeFileSync(relPath, content, "utf8");
  console.log("✅ تم تحديث:", relPath);
}

// ============================================================================
// 1. ترقية Database.php (إضافة الأعمدة الجديدة بأمان دون مسح البيانات القديمة)
// ============================================================================
write("src/Database.php", String.raw`<?php
declare(strict_types=1);

class Database
{
    private static ?PDO $pdo = null;

    public static function pdo(): PDO
    {
        if (self::$pdo !== null) return self::$pdo;

        $driver = strtolower(Config::get('DB_DRIVER', 'sqlite'));
        $opts = [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ];

        if ($driver === 'mysql') {
            $dsn = sprintf(
                'mysql:host=%s;port=%s;dbname=%s;charset=utf8mb4',
                Config::get('DB_HOST', '127.0.0.1'),
                Config::get('DB_PORT', '3306'),
                Config::get('DB_NAME', 'bawh')
            );
            self::$pdo = new PDO($dsn, Config::get('DB_USER', 'root'), Config::get('DB_PASS', ''), $opts);
        } elseif ($driver === 'pgsql') {
            $dsn = sprintf(
                'pgsql:host=%s;port=%s;dbname=%s;sslmode=%s',
                Config::get('DB_HOST', '127.0.0.1'),
                Config::get('DB_PORT', '5432'),
                Config::get('DB_NAME', 'bawh'),
                Config::get('DB_SSLMODE', 'prefer')
            );
            self::$pdo = new PDO($dsn, Config::get('DB_USER', 'postgres'), Config::get('DB_PASS', ''), $opts);
        } else {
            $dir = dirname(__DIR__) . '/storage';
            if (!is_dir($dir)) mkdir($dir, 0775, true);
            $path = Config::get('DB_PATH', $dir . '/bawh.sqlite');
            self::$pdo = new PDO('sqlite:' . $path, null, null, $opts);
            self::$pdo->exec('PRAGMA foreign_keys = ON;');
            self::$pdo->exec('PRAGMA journal_mode = WAL;');
        }

        self::migrate(self::$pdo, $driver);
        return self::$pdo;
    }

    private static function migrate(PDO $pdo, string $driver): void
    {
        $id = match ($driver) {
            'mysql' => 'INT UNSIGNED AUTO_INCREMENT PRIMARY KEY',
            'pgsql' => 'SERIAL PRIMARY KEY',
            default => 'INTEGER PRIMARY KEY AUTOINCREMENT',
        };
        $fk = $driver === 'mysql' ? 'INT UNSIGNED NOT NULL' : 'INTEGER NOT NULL';

        $pdo->exec("CREATE TABLE IF NOT EXISTS users (
            id $id,
            username VARCHAR(32) NOT NULL UNIQUE,
            display_name VARCHAR(80) NOT NULL,
            bio VARCHAR(240) DEFAULT '',
            password_hash VARCHAR(255) NOT NULL,
            accepting_messages SMALLINT NOT NULL DEFAULT 1,
            profile_views INT NOT NULL DEFAULT 0,
            created_at BIGINT NOT NULL
        )");

        $pdo->exec("CREATE TABLE IF NOT EXISTS messages (
            id $id,
            recipient_id $fk,
            category VARCHAR(24) NOT NULL DEFAULT 'message',
            content TEXT NOT NULL,
            reply TEXT DEFAULT '',
            is_public SMALLINT NOT NULL DEFAULT 0,
            is_pinned SMALLINT NOT NULL DEFAULT 0,
            is_read SMALLINT NOT NULL DEFAULT 0,
            likes INT NOT NULL DEFAULT 0,
            sender_ip_hash VARCHAR(64) DEFAULT '',
            created_at BIGINT NOT NULL,
            replied_at BIGINT DEFAULT NULL,
            FOREIGN KEY (recipient_id) REFERENCES users(id) ON DELETE CASCADE
        )");

        $pdo->exec("CREATE TABLE IF NOT EXISTS rate_limits (
            id $id,
            ip_hash VARCHAR(64) NOT NULL,
            action VARCHAR(32) NOT NULL,
            created_at BIGINT NOT NULL
        )");

        // ترقية آمنة للجداول الموجودة مسبقاً بدون فقد أي بيانات
        $alters = [
            "ALTER TABLE users ADD COLUMN profile_views INT NOT NULL DEFAULT 0",
            "ALTER TABLE messages ADD COLUMN category VARCHAR(24) NOT NULL DEFAULT 'message'",
            "ALTER TABLE messages ADD COLUMN is_pinned SMALLINT NOT NULL DEFAULT 0",
            "ALTER TABLE messages ADD COLUMN likes INT NOT NULL DEFAULT 0",
        ];
        foreach ($alters as $sql) {
            try { $pdo->exec($sql); } catch (Throwable) {}
        }
    }
}
`);

// ============================================================================
// 2. ترقية AuthController.php (إضافة عدد الزيارات + تغيير كلمة المرور)
// ============================================================================
write("src/Controllers/AuthController.php", String.raw`<?php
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
`);

// ============================================================================
// 3. ترقية MessageController.php (التصنيفات + التثبيت + الإعجاب + عداد غير المقروءة + الزيارات)
// ============================================================================
write("src/Controllers/MessageController.php", String.raw`<?php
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
`);

// ============================================================================
// 4. تحديث public/index.php لإضافة المسارات الجديدة
// ============================================================================
write("public/index.php", String.raw`<?php
declare(strict_types=1);

require_once dirname(__DIR__) . '/src/Config.php';
require_once dirname(__DIR__) . '/src/Response.php';
require_once dirname(__DIR__) . '/src/Database.php';
require_once dirname(__DIR__) . '/src/Jwt.php';
require_once dirname(__DIR__) . '/src/Auth.php';
require_once dirname(__DIR__) . '/src/Controllers/AuthController.php';
require_once dirname(__DIR__) . '/src/Controllers/MessageController.php';

$method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
$uriPath = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';

if ($uriPath !== '/' && is_file(__DIR__ . $uriPath)) {
    return false;
}

if (!str_starts_with($uriPath, '/api')) {
    header('Content-Type: text/html; charset=utf-8');
    readfile(__DIR__ . '/app.html');
    exit;
}

Response::cors();
$path = '/' . trim(substr($uriPath, 4), '/');

try {
    if ($path === '/' || $path === '/health') {
        Database::pdo();
        Response::json(['ok' => true, 'app' => 'بَوح API v2', 'driver' => Config::get('DB_DRIVER', 'sqlite')]);
    }

    // المصادقة والحساب
    if ($path === '/auth/register' && $method === 'POST') AuthController::register();
    if ($path === '/auth/login' && $method === 'POST') AuthController::login();
    if ($path === '/auth/me' && $method === 'GET') AuthController::me();
    if ($path === '/auth/profile' && ($method === 'PUT' || $method === 'PATCH')) AuthController::updateProfile();
    if ($path === '/auth/password' && $method === 'POST') AuthController::changePassword();

    // المسارات العامة
    if (preg_match('#^/u/([a-zA-Z0-9_]+)$#', $path, $m) && $method === 'GET') {
        MessageController::publicProfile($m[1]);
    }
    if (preg_match('#^/u/([a-zA-Z0-9_]+)/messages$#', $path, $m) && $method === 'POST') {
        MessageController::sendAnonymous($m[1]);
    }
    if (preg_match('#^/public/messages/(\d+)/like$#', $path, $m) && $method === 'POST') {
        MessageController::likePublicReply((int)$m[1]);
    }

    // المسارات المحمية لصندوق الوارد
    if ($path === '/messages' && $method === 'GET') MessageController::inbox();
    if ($path === '/messages/unread-count' && $method === 'GET') MessageController::unreadCount();
    if ($path === '/messages/mark-read' && $method === 'POST') MessageController::markAllRead();
    if (preg_match('#^/messages/(\d+)/reply$#', $path, $m) && ($method === 'PATCH' || $method === 'PUT')) {
        MessageController::reply((int)$m[1]);
    }
    if (preg_match('#^/messages/(\d+)/pin$#', $path, $m) && ($method === 'PATCH' || $method === 'POST')) {
        MessageController::togglePin((int)$m[1]);
    }
    if (preg_match('#^/messages/(\d+)$#', $path, $m) && $method === 'DELETE') {
        MessageController::destroy((int)$m[1]);
    }

    Response::error('المسار غير موجود: ' . $path, 404);
} catch (Throwable $e) {
    Response::error('خطأ في الخادم: ' . $e->getMessage(), 500);
}
`);

// ============================================================================
// 5. ترقية الواجهة الأمامية (app.html + style.css + app.js)
// ============================================================================
write("public/app.html", `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>بَوح — رسائل مجهولة وأسئلة صريحة</title>
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/style.css" />
</head>
<body>
  <header class="topbar">
    <a href="/" class="brand">💌 <span>بَوح</span></a>
    <div class="top-actions" id="topActions"></div>
  </header>

  <main class="shell">
    <!-- 1. شاشة تسجيل الدخول وإنشاء الحساب -->
    <section id="viewAuth" class="card hidden">
      <div class="hero-copy">
        <h1>استقبل رسائل وأسئلة أصدقائك بسرية تامة</h1>
        <p>أنشئ رابطك الشخصي في ثوانٍ، شاركه، وردّ على الرسائل الجميلة علناً أو كبطاقة ستوري.</p>
      </div>
      <div class="tabs">
        <button type="button" class="tab active" data-auth-tab="register">حساب جديد</button>
        <button type="button" class="tab" data-auth-tab="login">تسجيل الدخول</button>
      </div>
      <form id="authForm" class="form-stack">
        <div id="displayNameWrap">
          <label>الاسم الظاهر للزوار</label>
          <input type="text" id="inpDisplayName" placeholder="مثال: أيمن" maxlength="60" />
        </div>
        <div>
          <label>اسم المستخدم (سيظهر في رابطك: /u/username)</label>
          <input type="text" id="inpUsername" placeholder="ayman" pattern="[a-zA-Z0-9_]{3,24}" required dir="ltr" />
        </div>
        <div>
          <label>كلمة المرور</label>
          <input type="password" id="inpPassword" placeholder="••••••••" minlength="6" required dir="ltr" />
        </div>
        <button type="submit" class="btn-primary" id="authSubmitBtn">إنشاء رابطي الآن</button>
      </form>
    </section>

    <!-- 2. شاشة صندوق الوارد -->
    <section id="viewInbox" class="stack hidden">
      <div class="card profile-banner">
        <div class="profile-top-row">
          <div>
            <h2 id="meDisplayName">—</h2>
            <p class="muted" id="meBio">—</p>
          </div>
          <span class="live-badge" title="يتحدّث تلقائياً كل 6 ثوانٍ">● متصل حي</span>
        </div>

        <div class="link-box">
          <code id="meShareUrl" dir="ltr">—</code>
          <button type="button" class="btn-primary" id="btnCopyLink">نسخ الرابط</button>
          <a class="btn-whatsapp" id="btnWhatsappShare" href="#" target="_blank" rel="noopener">واتساب ↗</a>
          <a class="btn-ghost" id="btnOpenPublic" href="#">صفحتي ↗</a>
        </div>

        <div class="stats-grid">
          <div class="stat-pill"><strong id="statTotal">0</strong><span>إجمالي الرسائل</span></div>
          <div class="stat-pill"><strong id="statUnread">0</strong><span>غير مقروءة</span></div>
          <div class="stat-pill"><strong id="statPublished">0</strong><span>ردود منشورة</span></div>
          <div class="stat-pill"><strong id="statViews">0</strong><span>زيارات الرابط</span></div>
        </div>

        <div class="profile-controls">
          <label class="toggle-line">
            <input type="checkbox" id="chkAccepting" checked />
            <span>استقبال رسائل جديدة</span>
          </label>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn-ghost" id="btnEditBio">تعديل النبذة</button>
            <button type="button" class="btn-ghost" id="btnTogglePassBox">🔑 كلمة المرور</button>
            <button type="button" class="btn-ghost" id="btnRefreshInbox">تحديث ↻</button>
          </div>
        </div>

        <!-- نموذج تغيير كلمة المرور -->
        <form id="changePassForm" class="sub-box hidden">
          <div class="pass-grid">
            <input type="password" id="inpOldPass" placeholder="كلمة المرور الحالية" required dir="ltr" />
            <input type="password" id="inpNewPass" placeholder="كلمة المرور الجديدة (6+)" minlength="6" required dir="ltr" />
            <button type="submit" class="btn-primary">حفظ</button>
          </div>
        </form>
      </div>

      <!-- فلاتر صندوق الوارد -->
      <div class="filter-bar" id="inboxFilters">
        <button type="button" class="filter-pill active" data-filter="all">الكل</button>
        <button type="button" class="filter-pill" data-filter="unread">جديد ✨</button>
        <button type="button" class="filter-pill" data-filter="published">منشور 🌍</button>
        <button type="button" class="filter-pill" data-filter="unanswered">بانتظار الرد ⏳</button>
      </div>

      <div id="inboxList" class="stack"></div>
    </section>

    <!-- 3. الصفحة العامة لإرسال رسالة مجهولة (/u/username) -->
    <section id="viewPublic" class="stack hidden">
      <div class="card public-card">
        <div class="avatar-circle" id="pubAvatar">؟</div>
        <h2 id="pubDisplayName">—</h2>
        <p class="muted" id="pubBio">—</p>

        <form id="sendMsgForm" class="form-stack" style="margin-top:16px;text-align:right;">
          <div class="cat-row" id="msgCatRow">
            <button type="button" class="cat-pill active" data-cat="message">💌 رسالة صريحة</button>
            <button type="button" class="cat-pill" data-cat="question">❓ سؤال</button>
            <button type="button" class="cat-pill" data-cat="advice">💡 نصيحة</button>
            <button type="button" class="cat-pill" data-cat="compliment">🌟 كلمة حلوة</button>
          </div>

          <textarea id="inpAnonMsg" rows="4" maxlength="600" placeholder="اكتب رسالتك الصريحة أو سؤالك هنا... هويتك مخفية تماماً 🔒" required></textarea>

          <div class="send-foot">
            <div style="display:flex;align-items:center;gap:8px;">
              <button type="button" class="btn-ghost" id="btnRandomPrompt" title="اقترح سؤالاً جاهزاً">🎲 اقترح سؤالاً</button>
              <span class="muted" id="charCount">0 / 600</span>
            </div>
            <button type="submit" class="btn-primary" id="btnSendAnon">إرسال بسرية 💌</button>
          </div>
        </form>
        <div id="pubClosedNotice" class="notice hidden">صاحب هذه الصفحة أوقف استقبال الرسائل مؤقتاً.</div>
      </div>

      <div class="section-head">
        <h3>✨ الردود المنشورة (<span id="pubRepliesCount">0</span>)</h3>
      </div>
      <div id="pubRepliesList" class="stack"></div>
    </section>
  </main>

  <!-- نافذة معاينة ومشاركة بطاقة الستوري (PNG) -->
  <div id="storyModal" class="modal-backdrop hidden">
    <div class="modal-card">
      <div class="modal-head">
        <strong>🖼️ بطاقة مشاركة للستوري</strong>
        <button type="button" class="btn-ghost" id="btnCloseStoryModal">✕</button>
      </div>
      <div class="theme-dots" id="storyThemeDots">
        <button type="button" class="theme-dot active" data-stheme="emerald" style="background:#0f3d2e;"></button>
        <button type="button" class="theme-dot" data-stheme="ocean" style="background:#0f2942;"></button>
        <button type="button" class="theme-dot" data-stheme="plum" style="background:#2d1638;"></button>
      </div>
      <canvas id="storyCanvas" width="1080" height="1350" class="story-preview-canvas"></canvas>
      <div class="modal-actions">
        <button type="button" class="btn-primary" id="btnDownloadStory">⬇️ حفظ الصورة</button>
        <button type="button" class="btn-ghost" id="btnShareStory">📤 مشاركة</button>
      </div>
    </div>
  </div>

  <div id="toast" class="toast hidden"></div>
  <script src="/app.js"></script>
</body>
</html>
`);

write("public/style.css", `:root {
  --bg: #0b1117;
  --card: #131c26;
  --border: rgba(255, 255, 255, 0.09);
  --text: #f1f5f9;
  --muted: #94a3b8;
  --accent: #10b981;
  --accent-2: #059669;
  --gold: #f59e0b;
  --danger: #ef4444;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
body {
  font-family: "Cairo", system-ui, sans-serif;
  background: radial-gradient(circle at top right, #112a24, var(--bg) 52%);
  color: var(--text);
  min-height: 100vh;
}
.hidden { display: none !important; }
.topbar {
  max-width: 740px;
  margin: 0 auto;
  padding: 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.brand {
  text-decoration: none;
  color: var(--text);
  font-size: 1.35rem;
  font-weight: 800;
  display: flex;
  align-items: center;
  gap: 8px;
}
.top-actions { display: flex; gap: 8px; }
.shell { max-width: 740px; margin: 0 auto; padding: 6px 16px 65px; }
.stack { display: flex; flex-direction: column; gap: 14px; }
.card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 18px;
  padding: 20px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.32);
}
.hero-copy { text-align: center; margin-bottom: 18px; }
.hero-copy h1 { font-size: 1.4rem; margin-bottom: 6px; }
.muted { color: var(--muted); font-size: 0.88rem; line-height: 1.6; }
.tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  background: rgba(0, 0, 0, 0.25);
  padding: 5px;
  border-radius: 12px;
  margin-bottom: 16px;
}
.tab {
  border: none;
  background: transparent;
  color: var(--muted);
  padding: 9px;
  border-radius: 9px;
  font-family: inherit;
  font-weight: 700;
  cursor: pointer;
}
.tab.active { background: var(--accent); color: #052e16; }
.form-stack { display: flex; flex-direction: column; gap: 12px; }
label { display: block; font-size: 0.84rem; color: var(--muted); margin-bottom: 5px; }
input, textarea {
  width: 100%;
  padding: 11px 13px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(0, 0, 0, 0.26);
  color: var(--text);
  font-family: inherit;
  font-size: 0.95rem;
  outline: none;
}
input:focus, textarea:focus { border-color: var(--accent); }
.btn-primary, .btn-ghost, .btn-danger, .btn-whatsapp, .btn-gold {
  border-radius: 11px;
  padding: 8px 14px;
  font-family: inherit;
  font-weight: 700;
  font-size: 0.84rem;
  cursor: pointer;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: 1px solid transparent;
}
.btn-primary { background: linear-gradient(135deg, var(--accent), var(--accent-2)); color: #052e16; }
.btn-whatsapp { background: rgba(37, 211, 102, 0.16); border-color: rgba(37, 211, 102, 0.4); color: #6ee7b7; }
.btn-gold { background: rgba(245, 158, 11, 0.16); border-color: rgba(245, 158, 11, 0.45); color: #fcd34d; }
.btn-ghost { background: rgba(255, 255, 255, 0.06); border-color: var(--border); color: var(--text); }
.btn-danger { background: rgba(239, 68, 68, 0.14); border-color: rgba(239, 68, 68, 0.35); color: #fca5a5; }
.profile-top-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; }
.live-badge {
  font-size: 0.75rem;
  font-weight: 700;
  color: #34d399;
  background: rgba(16, 185, 129, 0.14);
  padding: 3px 10px;
  border-radius: 999px;
  white-space: nowrap;
}
.link-box {
  margin-top: 12px;
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
  background: rgba(0, 0, 0, 0.28);
  padding: 10px 12px;
  border-radius: 12px;
}
.link-box code { flex: 1; min-width: 180px; font-size: 0.84rem; color: #6ee7b7; word-break: break-all; }
.stats-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
  margin-top: 12px;
}
@media (max-width: 540px) { .stats-grid { grid-template-columns: repeat(2, 1fr); } }
.stat-pill {
  background: rgba(0, 0, 0, 0.22);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 9px;
  text-align: center;
}
.stat-pill strong { display: block; font-size: 1.2rem; color: var(--accent); }
.stat-pill span { font-size: 0.75rem; color: var(--muted); }
.profile-controls {
  margin-top: 12px;
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
}
.toggle-line { display: inline-flex; align-items: center; gap: 8px; margin: 0; cursor: pointer; color: var(--text); font-size: 0.88rem; }
.toggle-line input { width: 17px; height: 17px; accent-color: var(--accent); }
.sub-box { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border); }
.pass-grid { display: grid; grid-template-columns: 1fr 1fr auto; gap: 8px; }
@media (max-width: 560px) { .pass-grid { grid-template-columns: 1fr; } }

.filter-bar, .cat-row { display: flex; gap: 7px; flex-wrap: wrap; }
.filter-pill, .cat-pill {
  border-radius: 999px;
  padding: 6px 13px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.05);
  color: var(--muted);
  font-family: inherit;
  font-size: 0.8rem;
  font-weight: 700;
  cursor: pointer;
}
.filter-pill.active, .cat-pill.active {
  background: var(--accent);
  color: #052e16;
  border-color: transparent;
}
.public-card { text-align: center; }
.avatar-circle {
  width: 64px;
  height: 64px;
  border-radius: 50%;
  margin: 0 auto 10px;
  background: linear-gradient(135deg, var(--accent), #0ea5e9);
  color: #052e16;
  font-size: 1.7rem;
  font-weight: 800;
  display: grid;
  place-items: center;
}
.send-foot { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; }
.msg-card { display: flex; flex-direction: column; gap: 10px; position: relative; }
.msg-card.is-unread { border-color: rgba(16, 185, 129, 0.55); box-shadow: 0 0 0 1px rgba(16, 185, 129, 0.25); }
.msg-card.is-pinned { border-color: rgba(245, 158, 11, 0.55); }
.msg-text { font-size: 1.04rem; line-height: 1.75; white-space: pre-wrap; }
.msg-meta { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 0.78rem; color: var(--muted); }
.cat-tag {
  padding: 2px 9px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.07);
  color: var(--text);
  font-weight: 700;
}
.new-tag {
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--accent);
  color: #052e16;
  font-weight: 800;
}
.pin-tag {
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(245, 158, 11, 0.2);
  color: #fcd34d;
  font-weight: 800;
}
.reply-box {
  background: rgba(16, 185, 129, 0.1);
  border-right: 3px solid var(--accent);
  padding: 10px 12px;
  border-radius: 10px;
  font-size: 0.94rem;
  line-height: 1.65;
}
.inline-reply-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border-radius: 12px;
  background: rgba(0, 0, 0, 0.24);
  border: 1px solid var(--border);
}
.msg-actions { display: flex; gap: 7px; flex-wrap: wrap; align-items: center; }
.notice {
  margin-top: 14px;
  padding: 12px;
  border-radius: 12px;
  background: rgba(245, 158, 11, 0.14);
  color: #fde68a;
}

/* Modal & Story Card */
.modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.78);
  z-index: 120;
  display: grid;
  place-items: center;
  padding: 16px;
}
.modal-card {
  width: min(410px, 100%);
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 20px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.modal-head { display: flex; justify-content: space-between; align-items: center; }
.theme-dots { display: flex; gap: 8px; justify-content: center; }
.theme-dot { width: 28px; height: 28px; border-radius: 50%; border: 2px solid rgba(255,255,255,0.25); cursor: pointer; }
.theme-dot.active { border-color: #fff; transform: scale(1.12); }
.story-preview-canvas {
  width: 100%;
  max-height: 55vh;
  object-fit: contain;
  border-radius: 14px;
  border: 1px solid var(--border);
}
.modal-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }

.toast {
  position: fixed;
  bottom: 20px;
  left: 50%;
  transform: translateX(-50%);
  background: #10b981;
  color: #052e16;
  padding: 10px 18px;
  border-radius: 999px;
  font-weight: 800;
  font-size: 0.88rem;
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.45);
  z-index: 150;
}
`);

write("public/app.js", `(() => {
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
    $("btnWhatsappShare").href = "https://wa.me/?text=" + encodeURIComponent("ابعتلي رسالة مجهولة أو سؤال صريح على بَوح 💌:\n" + shareUrl);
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
    const words = String(text || "").split(/\s+/);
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
`);

console.log("🎉 تم تحديث مشروع «بَوح» إلى الإصدار v2 بنجاح 100%!");