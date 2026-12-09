<?php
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
