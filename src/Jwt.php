<?php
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
