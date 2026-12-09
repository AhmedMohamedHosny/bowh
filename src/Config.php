<?php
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
