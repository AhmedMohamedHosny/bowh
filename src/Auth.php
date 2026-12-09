<?php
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
