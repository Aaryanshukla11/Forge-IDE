export class SecretRedactor {
  private readonly knownSecrets = new Set<string>();

  constructor(initialSecrets: string[] = []) {
    for (const secret of initialSecrets) {
      if (secret && secret.trim().length > 3) {
        this.knownSecrets.add(secret.trim());
      }
    }
  }

  addSecret(secret: string): void {
    if (secret && secret.trim().length > 3) {
      this.knownSecrets.add(secret.trim());
    }
  }

  removeSecret(secret: string): void {
    this.knownSecrets.delete(secret.trim());
  }

  /**
   * Redacts active known secrets, known API key formats, and auth headers from text.
   */
  redact(input: string): string {
    if (!input) return input;

    let output = input;

    // 1. Redact known exact secrets
    for (const secret of this.knownSecrets) {
      if (output.includes(secret)) {
        output = output.split(secret).join('[REDACTED:KNOWN_SECRET]');
      }
    }

    // 2. Redact Authorization headers: Bearer and Basic
    output = output.replace(
      /Authorization\s*:\s*Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
      'Authorization: Bearer [REDACTED:TOKEN]',
    );
    output = output.replace(
      /Authorization\s*:\s*Basic\s+[A-Za-z0-9+/]+=*/gi,
      'Authorization: Basic [REDACTED:CREDENTIAL]',
    );

    // 3. Redact common API key patterns:
    // Anthropic: sk-ant-...
    output = output.replace(/sk-ant-[a-zA-Z0-9_-]{20,}/g, '[REDACTED:ANTHROPIC_KEY]');

    // OpenAI: sk-proj-... or sk-...
    output = output.replace(/sk-proj-[a-zA-Z0-9_-]{20,}/g, '[REDACTED:OPENAI_KEY]');
    output = output.replace(/sk-[a-zA-Z0-9]{32,}/g, '[REDACTED:OPENAI_KEY]');

    // Google: AIza...
    output = output.replace(/AIza[0-9A-Za-z_-]{35}/g, '[REDACTED:GEMINI_KEY]');

    // GitHub: ghp_...
    output = output.replace(/ghp_[0-9a-zA-Z]{36}/g, '[REDACTED:GITHUB_TOKEN]');

    // Slack: xoxb-...
    output = output.replace(
      /xoxb-[0-9]{10,}-[0-9]{10,}-[a-zA-Z0-9]{24}/g,
      '[REDACTED:SLACK_TOKEN]',
    );

    return output;
  }
}
