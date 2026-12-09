const fs = require("fs");
const path = require("path");

function write(relPath, content) {
  const dir = path.dirname(relPath);
  if (dir && dir !== ".") fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(relPath, content, "utf8");
  console.log("✅ تم إنشاء:", relPath);
}

// 1) ملفات الإعداد والبيئة والنشر
write(".gitignore", `.env
storage/*.sqlite
storage/*.sqlite-wal
storage/*.sqlite-shm
`);

write(".env.example", `# قاعدة البيانات: sqlite للتشغيل الفوري بدون تسطيب (أو mysql / pgsql عند الرفع)
DB_DRIVER=sqlite
DB_PATH=

# بيانات MySQL أو PostgreSQL عند التبديل
DB_HOST=127.0.0.1
DB_PORT=3306
DB_NAME=bawh
DB_USER=root
DB_PASS=

# مفتاح سري لتوقيع توكن JWT (غيّره لنص عشوائي طويل قبل الرفع)
JWT_SECRET=bawh-super-secret-change-me-2026
JWT_TTL_SECONDS=604800

CORS_ORIGIN=*
`);

write("Dockerfile", `FROM php:8.3-apache

RUN apt-get update && apt-get install -y libsqlite3-dev libpq-dev \\
    && docker-php-ext-install pdo pdo_sqlite pdo_mysql pdo_pgsql \\
    && a2enmod rewrite \\
    && rm -rf /var/lib/apt/lists/*

ENV APACHE_DOCUMENT_ROOT=/var/www/html/public
RUN sed -ri -e 's!/var/www/html!\${APACHE_DOCUMENT_ROOT}!g' /etc/apache2/sites-available/*.conf \\
    && sed -ri -e 's!/var/www/!\${APACHE_DOCUMENT_ROOT}!g' /etc/apache2/apache2.conf /etc/apache2/conf-available/*.conf \\
    && sed -i 's/AllowOverride None/AllowOverride All/g' /etc/apache2/apache2.conf

WORKDIR /var/www/html
COPY . /var/www/html
RUN mkdir -p /var/www/html/storage && chown -R www-data:www-data /var/www/html/storage

EXPOSE 80
CMD ["apache2-foreground"]
`);

write("public/.htaccess", `<IfModule mod_rewrite.c>
  RewriteEngine On
  RewriteCond %{REQUEST_FILENAME} !-f
  RewriteCond %{REQUEST_FILENAME} !-d
  RewriteRule ^ index.php [QSA,L]
</IfModule>
`);

// 2) ملفات الباك إند الأساسية (src/)
write("src/Config.php", String.raw`<?php
declare(strict_types=1);

class Config
{
    private static array $env = [];
    private static bool $loaded = false;

    public static function get(string $key, string $default = ''): string
    {
        if (!self::$loaded) {
            self::$loaded = true;
            $file = dirname(__DIR__) . '/.env';
            if (is_file($file) && is_readable($file)) {
                foreach (file($file, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) ?: [] as $line) {
                    $line = trim($line);
                    if ($line === '' || str_starts_with($line, '#')) continue;
                    $pos = strpos($line, '=');
                    if ($pos === false) continue;
                    $k = trim(substr($line, 0, $pos));
                    $v = trim(trim(substr($line, $pos + 1)), "\"'");
                    self::$env[$k] = $v;
                }
            }
        }
        $sys = getenv($key);
        if ($sys !== false && $sys !== '') return (string)$sys;
        return (isset(self::$env[$key]) && self::$env[$key] !== '') ? self::$env[$key] : $default;
    }
}
`);

write("src/Response.php", String.raw`<?php
declare(strict_types=1);

class Response
{
    public static function cors(): void
    {
        header('Access-Control-Allow-Origin: ' . Config::get('CORS_ORIGIN', '*'));
        header('Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, OPTIONS');
        header('Access-Control-Allow-Headers: Content-Type, Authorization');
        header('Content-Type: application/json; charset=utf-8');
        if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'OPTIONS') {
            http_response_code(204);
            exit;
        }
    }

    public static function json(mixed $data, int $status = 200): never
    {
        http_response_code($status);
        echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        exit;
    }

    public static function error(string $message, int $status = 400): never
    {
        self::json(['ok' => false, 'error' => $message], $status);
    }

    public static function body(): array
    {
        $raw = file_get_contents('php://input');
        if (!is_string($raw) || trim($raw) === '') return [];
        $decoded = json_decode($raw, true);
        return is_array($decoded) ? $decoded : [];
    }
}
`);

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
            created_at BIGINT NOT NULL
        )");

        $pdo->exec("CREATE TABLE IF NOT EXISTS messages (
            id $id,
            recipient_id $fk,
            content TEXT NOT NULL,
            reply TEXT DEFAULT '',
            is_public SMALLINT NOT NULL DEFAULT 0,
            is_read SMALLINT NOT NULL DEFAULT 0,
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
    }
}
`);

write("src/Jwt.php", String.raw`<?php
declare(strict_types=1);

class Jwt
{
    private static function b64Encode(string $data): string
    {
        return rtrim(strtr(base64_encode($data), '+/', '-_'), '=');
    }

    private static function b64Decode(string $data): string
    {
        $pad = strlen($data) % 4;
        if ($pad > 0) $data .= str_repeat('=', 4 - $pad);
        return base64_decode(strtr($data, '-_', '+/')) ?: '';
    }

    public static function encode(array $payload): string
    {
        $secret = Config::get('JWT_SECRET', 'bawh-super-secret-change-me-2026');
        $ttl = (int)Config::get('JWT_TTL_SECONDS', '604800');
        $now = time();
        $payload['iat'] = $now;
        $payload['exp'] = $now + $ttl;

        $h = self::b64Encode(json_encode(['alg' => 'HS256', 'typ' => 'JWT']));
        $p = self::b64Encode(json_encode($payload, JSON_UNESCAPED_UNICODE));
        $sig = self::b64Encode(hash_hmac('sha256', "$h.$p", $secret, true));
        return "$h.$p.$sig";
    }

    public static function decode(string $token): ?array
    {
        $parts = explode('.', $token);
        if (count($parts) !== 3) return null;
        [$h, $p, $sig] = $parts;

        $secret = Config::get('JWT_SECRET', 'bawh-super-secret-change-me-2026');
        $expected = self::b64Encode(hash_hmac('sha256', "$h.$p", $secret, true));
        if (!hash_equals($expected, $sig)) return null;

        $payload = json_decode(self::b64Decode($p), true);
        if (!is_array($payload)) return null;
        if (isset($payload['exp']) && time() > (int)$payload['exp']) return null;
        return $payload;
    }
}
`);

write("src/Auth.php", String.raw`<?php
declare(strict_types=1);

class Auth
{
    public static function requireUser(): array
    {
        $header = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
        if (!is_string($header) || stripos($header, 'Bearer ') !== 0) {
            Response::error('يرجى تسجيل الدخول أولاً.', 401);
        }
        $token = trim(substr($header, 7));
        $payload = Jwt::decode($token);
        if (!$payload || empty($payload['uid'])) {
            Response::error('الجلسة منتهية أو غير صالحة — سجل الدخول مجدداً.', 401);
        }

        $pdo = Database::pdo();
        $stmt = $pdo->prepare('SELECT id, username, display_name, bio, accepting_messages, created_at FROM users WHERE id = :id LIMIT 1');
        $stmt->execute([':id' => (int)$payload['uid']]);
        $user = $stmt->fetch();
        if (!$user) {
            Response::error('الحساب غير موجود.', 401);
        }
        return $user;
    }

    public static function clientIpHash(): string
    {
        $ip = $_SERVER['HTTP_X_FORWARDED_FOR'] ?? ($_SERVER['REMOTE_ADDR'] ?? '0.0.0.0');
        $ip = trim(explode(',', (string)$ip)[0]);
        return hash('sha256', $ip . '|' . Config::get('JWT_SECRET', 'bawh-salt'));
    }
}
`);

// 3) وحدات التحكم (Controllers)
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
        $stmt = $pdo->prepare(
            'INSERT INTO users (username, display_name, bio, password_hash, accepting_messages, created_at)
             VALUES (:u, :dn, :bio, :ph, 1, :ca)'
        );
        $stmt->execute([
            ':u' => $username,
            ':dn' => $displayName,
            ':bio' => 'أرسل لي رسالة مجهولة أو سؤالاً صريحاً بكل احترام ✨',
            ':ph' => $hash,
            ':ca' => $now,
        ]);

        $uid = (int)$pdo->lastInsertId();
        $user = [
            'id' => $uid,
            'username' => $username,
            'display_name' => $displayName,
            'bio' => 'أرسل لي رسالة مجهولة أو سؤالاً صريحاً بكل احترام ✨',
            'accepting_messages' => 1,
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
        Response::json(['ok' => true, 'user' => self::formatUser($user)]);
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
}
`);

write("src/Controllers/MessageController.php", String.raw`<?php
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
`);

// 4) نقطة الدخول والموجّه (Front Controller: public/index.php)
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

// إذا كان الملف الثابت موجوداً فعلياً (CSS / JS) اترك خادم PHP يقدمه مباشرة
if ($uriPath !== '/' && is_file(__DIR__ . $uriPath)) {
    return false;
}

// أي رابط لا يبدأ بـ /api يعرض واجهة التطبيق (يدعم / و /u/username)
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
        Response::json(['ok' => true, 'app' => 'بَوح API', 'driver' => Config::get('DB_DRIVER', 'sqlite')]);
    }

    // مسارات المصادقة والحساب
    if ($path === '/auth/register' && $method === 'POST') AuthController::register();
    if ($path === '/auth/login' && $method === 'POST') AuthController::login();
    if ($path === '/auth/me' && $method === 'GET') AuthController::me();
    if ($path === '/auth/profile' && ($method === 'PUT' || $method === 'PATCH')) AuthController::updateProfile();

    // المسارات العامة للزوار (عرض صفحة مستخدم + إرسال رسالة مجهولة)
    if (preg_match('#^/u/([a-zA-Z0-9_]+)$#', $path, $m) && $method === 'GET') {
        MessageController::publicProfile($m[1]);
    }
    if (preg_match('#^/u/([a-zA-Z0-9_]+)/messages$#', $path, $m) && $method === 'POST') {
        MessageController::sendAnonymous($m[1]);
    }

    // المسارات المحمية لصندوق الوارد
    if ($path === '/messages' && $method === 'GET') MessageController::inbox();
    if (preg_match('#^/messages/(\d+)/reply$#', $path, $m) && ($method === 'PATCH' || $method === 'PUT')) {
        MessageController::reply((int)$m[1]);
    }
    if (preg_match('#^/messages/(\d+)$#', $path, $m) && $method === 'DELETE') {
        MessageController::destroy((int)$m[1]);
    }

    Response::error('المسار غير موجود: ' . $path, 404);
} catch (Throwable $e) {
    Response::error('خطأ في الخادم: ' . $e->getMessage(), 500);
}
`);

// 5) الواجهة الأمامية النظيفة (public/app.html + style.css + app.js)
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
        <p>أنشئ رابطك الشخصي في ثوانٍ، شاركه، وردّ على الرسائل الجميلة علناً على صفحتك.</p>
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

    <!-- 2. شاشة صندوق الوارد (بعد تسجيل الدخول) -->
    <section id="viewInbox" class="stack hidden">
      <div class="card profile-banner">
        <div>
          <h2 id="meDisplayName">—</h2>
          <p class="muted" id="meBio">—</p>
        </div>
        <div class="link-box">
          <code id="meShareUrl" dir="ltr">—</code>
          <button type="button" class="btn-primary" id="btnCopyLink">نسخ الرابط</button>
          <a class="btn-ghost" id="btnOpenPublic" href="#">معاينة صفحتي ↗</a>
        </div>
        <div class="profile-controls">
          <label class="toggle-line">
            <input type="checkbox" id="chkAccepting" checked />
            <span>استقبال رسائل جديدة</span>
          </label>
          <button type="button" class="btn-ghost" id="btnEditBio">تعديل النبذة</button>
          <button type="button" class="btn-ghost" id="btnRefreshInbox">تحديث ↻</button>
        </div>
      </div>

      <div class="section-head">
        <h3>📥 صندوق الرسائل (<span id="inboxCount">0</span>)</h3>
      </div>
      <div id="inboxList" class="stack"></div>
    </section>

    <!-- 3. الصفحة العامة لإرسال رسالة مجهولة (/u/username) -->
    <section id="viewPublic" class="stack hidden">
      <div class="card public-card">
        <div class="avatar-circle" id="pubAvatar">؟</div>
        <h2 id="pubDisplayName">—</h2>
        <p class="muted" id="pubBio">—</p>

        <form id="sendMsgForm" class="form-stack" style="margin-top:16px;">
          <textarea id="inpAnonMsg" rows="4" maxlength="600" placeholder="اكتب رسالتك الصريحة أو سؤالك هنا... هويتك مخفية تماماً 🔒" required></textarea>
          <div class="send-foot">
            <span class="muted" id="charCount">0 / 600</span>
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
  max-width: 720px;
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
.shell {
  max-width: 720px;
  margin: 0 auto;
  padding: 6px 16px 60px;
}
.stack { display: flex; flex-direction: column; gap: 14px; }
.card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 18px;
  padding: 20px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.32);
}
.hero-copy { text-align: center; margin-bottom: 18px; }
.hero-copy h1 { font-size: 1.45rem; margin-bottom: 6px; }
.muted { color: var(--muted); font-size: 0.9rem; line-height: 1.6; }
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
label { display: block; font-size: 0.85rem; color: var(--muted); margin-bottom: 5px; }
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
.btn-primary, .btn-ghost, .btn-danger {
  border-radius: 11px;
  padding: 9px 15px;
  font-family: inherit;
  font-weight: 700;
  font-size: 0.88rem;
  cursor: pointer;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: 1px solid transparent;
}
.btn-primary { background: linear-gradient(135deg, var(--accent), var(--accent-2)); color: #052e16; }
.btn-ghost { background: rgba(255, 255, 255, 0.06); border-color: var(--border); color: var(--text); }
.btn-danger { background: rgba(239, 68, 68, 0.14); border-color: rgba(239, 68, 68, 0.35); color: #fca5a5; }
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
.link-box code { flex: 1; font-size: 0.86rem; color: #6ee7b7; word-break: break-all; }
.profile-controls {
  margin-top: 12px;
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
}
.toggle-line { display: inline-flex; align-items: center; gap: 8px; margin: 0; cursor: pointer; color: var(--text); }
.toggle-line input { width: 18px; height: 18px; accent-color: var(--accent); }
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
.send-foot { display: flex; justify-content: space-between; align-items: center; }
.msg-card { display: flex; flex-direction: column; gap: 10px; }
.msg-text { font-size: 1.04rem; line-height: 1.75; white-space: pre-wrap; }
.msg-meta { display: flex; justify-content: space-between; align-items: center; font-size: 0.78rem; color: var(--muted); }
.reply-box {
  background: rgba(16, 185, 129, 0.1);
  border-right: 3px solid var(--accent);
  padding: 10px 12px;
  border-radius: 10px;
  font-size: 0.94rem;
  line-height: 1.65;
}
.msg-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.notice {
  margin-top: 14px;
  padding: 12px;
  border-radius: 12px;
  background: rgba(245, 158, 11, 0.14);
  color: #fde68a;
}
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
  z-index: 99;
}
`);

write("public/app.js", `(() => {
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

    const m = location.pathname.match(/^\/u\/([a-zA-Z0-9_]+)\/?$/);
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
`);

write("README.md", `# 💌 بَوح (Bawh) — منصة رسائل مجهولة بـ PHP 8

مشروع تعليمي وعملي لبناء REST API كامل بـ **PHP 8 + PDO + JWT + Rate Limiting**.

## التشغيل المحلي في ثانية
\`\`\`bash
cp .env.example .env
php -S 0.0.0.0:8080 -t public
\`\`\`
افتح المتصفح على: \`http://localhost:8080\`
`);

console.log("\n🎉 تم بناء مشروع «بَوح» (PHP 8 Backend + Frontend) بالكامل!");