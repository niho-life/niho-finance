<?php
$secret = getenv('NIHO_FINANCE_HANDOFF_SECRET');
$origin = rtrim(getenv('NIHO_FINANCE_APP_URL'), '/');
$email = getenv('SIGNED_IN_EMAIL');
if (!$secret || !$email || !str_starts_with($origin, 'https://')) {
    throw new RuntimeException('Check sign-in settings');
}

function encode64(string $bytes): string {
    return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
}

$iat = time();
$header = encode64(json_encode(['alg' => 'HS256', 'typ' => 'JWT'], JSON_THROW_ON_ERROR));
$payload = encode64(json_encode([
    'email' => $email, 'aud' => $origin, 'iat' => $iat, 'exp' => $iat + 60,
    'jti' => bin2hex(random_bytes(16)),
], JSON_THROW_ON_ERROR));
$input = $header . '.' . $payload;
$ticket = $input . '.' . encode64(hash_hmac('sha256', $input, $secret, true));

echo '<form method="post" target="finance" action="' . htmlspecialchars($origin, ENT_QUOTES) . '/sign-in/handoff">';
echo '<input type="hidden" name="ticket" value="' . $ticket . '">';
echo '<button type="submit">ログイン</button></form>';
