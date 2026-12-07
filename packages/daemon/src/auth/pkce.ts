import { createHash } from 'node:crypto';
import { timingSafeEqualString } from './secret-auth.js';

/**
 * 计算 PKCE S256 挑战值：BASE64URL(SHA256(verifier))。
 */
export function computePkceS256(verifier: string): string {
  return createHash('sha256').update(verifier, 'utf8').digest('base64url');
}

/**
 * 以常量时间比对方式校验 PKCE S256 code_verifier 与 code_challenge 是否匹配。
 */
export function verifyPkceS256(verifier: string, challenge: string): boolean {
  if (verifier.length === 0 || challenge.length === 0) {
    return false;
  }
  const computed = computePkceS256(verifier);
  return timingSafeEqualString(computed, challenge);
}
