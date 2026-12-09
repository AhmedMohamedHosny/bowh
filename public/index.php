<?php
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
