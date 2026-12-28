const SECRET_PATTERNS = [
  // Key-value assignments with values (e.g., api_key = "...", token: '...', password is secretvalue)
  /(?:password|secret|token|api[_-]?key|credential|private[_-]?key)\s*(?:[:=]|\bis\b)\s*["']?[^"'\s\n]{3,}["']?/i,
  // Common service tokens and secret prefixes
  /sk_live_[a-zA-Z0-9]{16,}/,
  /sk_test_[a-zA-Z0-9]{16,}/,
  /ghp_[a-zA-Z0-9]{36}/,
  /gho_[a-zA-Z0-9]{36}/,
  /github_pat_[a-zA-Z0-9_]{20,}/,
  // OpenAI and Anthropic. A digit is required so ordinary hyphenated words do not match.
  /\bsk-(?=[a-zA-Z_-]*[0-9])[a-zA-Z0-9_-]{20,}/,
  /\bgsk_[a-zA-Z0-9]{20,}/,
  /\bnvapi-[a-zA-Z0-9_-]{20,}/,
  /\bhf_[a-zA-Z0-9]{30,}/,
  /\bAIza[a-zA-Z0-9_-]{35}/,
  /\bGOCSPX-[a-zA-Z0-9_-]{20,}/,
  /\bnpm_[a-zA-Z0-9]{36}/,
  // Database address with a real password (not ***, <password> or ${VAR})
  /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|sqlserver|clickhouse|cockroachdb):\/\/[^\s:/@]*:(?!\*+@|<|\$)[^\s@/]+@/i,
  /xoxb-[0-9]{11,}/,
  /xoxp-[0-9]{11,}/,
  /AKIA[0-9A-Z]{16}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/
];

export function containsSecret(content: string): boolean {
  return SECRET_PATTERNS.some(pattern => pattern.test(content));
}

/** For notes that end up in git. The text itself is never repeated. */
export function refuseSecrets(...texts: (string | undefined)[]): void {
  if (texts.some(t => t !== undefined && containsSecret(t))) {
    throw new Error('This text looks like it contains a key or password, so nothing was saved. Take it out, or reword it.');
  }
}
