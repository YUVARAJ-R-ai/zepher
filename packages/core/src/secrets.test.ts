import { describe, it, expect } from 'vitest';
import { containsSecret } from './secrets.js';

describe('Secret Detection', () => {
  it('should detect API keys', () => {
    expect(containsSecret('my api_key is xyz')).toBe(true);
    expect(containsSecret('export const apiKey = "abc"')).toBe(true);
  });

  it('should detect tokens', () => {
    expect(containsSecret('github_token=123')).toBe(true);
  });

  it('should allow normal text and engineering notes discussing security', () => {
    expect(containsSecret('this is a normal architecture decision')).toBe(false);
    expect(containsSecret('We should use PostgreSQL')).toBe(false);
    expect(containsSecret('We should hash user passwords with bcrypt before saving to PostgreSQL')).toBe(false);
    expect(containsSecret('Always retrieve the API token from environment variables rather than hardcoding')).toBe(false);
    expect(containsSecret('The secret sauce of our engine is caching')).toBe(false);
  });

  it('should detect known token formats and credentials', () => {
    expect(containsSecret('sk_live_1234567890abcdef123456')).toBe(true);
    expect(containsSecret('ghp_abcdefghijklmnopqrstuvwxyz1234567890')).toBe(true);
    expect(containsSecret('AKIAIOSFODNN7EXAMPLE')).toBe(true);
    expect(containsSecret('api_key = "abc12345678"')).toBe(true);
    expect(containsSecret('password: "supersecretpass"')).toBe(true);
  });

  it.each([
    'sk-' + 'aB3'.repeat(16), 'sk-proj-' + 'aB3_'.repeat(12), 'sk-ant-api03-' + 'aB3-'.repeat(20),
    'github_pat_' + 'aB3'.repeat(27), 'gsk_' + 'aB3'.repeat(17), 'nvapi-' + 'aB3'.repeat(21), 'hf_' + 'aBc'.repeat(11) + 'd',
    'AIza' + 'aB3-_'.repeat(7), 'GOCSPX-' + 'aB3'.repeat(9) + 'x', 'npm_' + 'aB3'.repeat(12),
    'postgres://bob:hunter22@db.example.com/app', 'mongodb+srv://bob:hunter22@c.example.net', 'redis://:hunter22@localhost:6379'
  ])('should detect %s', (value) => {
    expect(containsSecret(`note: ${value} end`)).toBe(true);
  });

  it('should allow look-alikes', () => {
    for (const text of ['postgres://localhost:5432/db', 'postgres://user:***@localhost/db', 'postgres://user:<password>@host/db',
      'mysql://user:${DB_PASS}@host/db', 'the task-list-for-the-next-release-2026', 'npm_config_registry', 'sk-learn-pipelines-are-very-nice']) {
      expect(containsSecret(text)).toBe(false);
    }
  });
});
